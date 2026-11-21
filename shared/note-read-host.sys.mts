/** Composes write consent around an unchanged schema5 read authority. Write
 * approvals are separate, versioned, durable and never inferred from old reads. */
import { createLibraryReadHost } from './library-read-host.sys.mjs';
import { NoteMutations, type NoteAdapter, type NoteStore } from './note-mutation.sys.mjs';
import { BridgeError } from './gateway-error.sys.mjs';
import { exact, type LibraryBinding } from './library-read-contract.sys.mjs';
import { wireErrorCode } from './bridge-protocol.sys.mjs';
export function createNoteReadHost(
  ports: Parameters<typeof createLibraryReadHost>[0] & { noteStore: NoteStore; noteAdapter: NoteAdapter },
) {
  const read = createLibraryReadHost(ports),
    backend = read.backend;
  const notes = new NoteMutations({
    instanceId: ports.instanceId,
    id: ports.pairingRuntime.id,
    now: ports.runtime.now,
    store: ports.noteStore,
    adapter: ports.noteAdapter,
    access: (client, item) => {
      const view = backend.view(),
        approved = read.authority
          .approvedBindings(client)
          .find((binding) => binding.providerId === 'zotero-library');
      if (
        !view.running ||
        !view.enabled ||
        !view.sources.includes('zotero-library') ||
        !view.clients.some((row) => row.clientId === client && row.state === 'active') ||
        !approved
      )
        throw new BridgeError('FORBIDDEN');
      return read.gateway.libraryRead.mutationBinding(client, item);
    },
  });
  let frozen: { sessionId: string; clientId: string; write: boolean; binding?: LibraryBinding } | undefined;
  const wrapped = {
    ...backend,
    libraryWriteEnabled: () => notes.enabled,
    view() {
      const view = backend.view();
      return {
        ...view,
        clients: view.clients.map((client) => ({ ...client, libraryWrite: notes.granted(client.clientId) })),
      };
    },
    async setLibraryWriteEnabled(value: boolean) {
      await notes.setEnabled(value);
    },
    async setSources(sources: Parameters<typeof backend.setSources>[0]) {
      const disabled = !sources.includes('zotero-library') ? notes.setEnabled(false) : Promise.resolve();
      disabled.catch(() => {});
      const policy = backend.setSources(sources);
      try {
        await policy;
        await disabled;
      } catch (error) {
        await disabled.catch(() => {});
        throw error;
      }
    },
    confirmation() {
      const result = backend.confirmation(),
        pending = read.authority.pendingConfirmation();
      if (!result || !pending) return undefined;
      const write =
        notes.enabled && result.sources.includes('zotero-library') && !!result.libraryScope?.notes;
      frozen = {
        sessionId: result.sessionId,
        clientId: pending.clientId,
        write,
        binding: read.gateway.libraryRead.getBinding(),
      };
      return { ...result, libraryWrite: write };
    },
    async approve(id: string) {
      const snapshot = frozen,
        pending = read.authority.pendingConfirmation();
      if (
        !snapshot ||
        snapshot.sessionId !== id ||
        snapshot.clientId !== pending?.clientId ||
        snapshot.write !==
          (notes.enabled &&
            !!backend.confirmation()?.libraryScope?.notes &&
            !!pending?.sources.includes('zotero-library')) ||
        JSON.stringify(snapshot.binding) !== JSON.stringify(read.gateway.libraryRead.getBinding())
      )
        throw new BridgeError('STATE_CHANGED');
      await backend.approve(id);
      if (snapshot.write) {
        if (!snapshot.binding) throw new BridgeError('FORBIDDEN');
        await notes.grant(snapshot.clientId, snapshot.binding);
      }
      frozen = undefined;
    },
    noteOperations: () => notes.pending(),
    confirmNote: (id: string, client: string, accept: boolean) => notes.confirm(id, client, accept),
  };
  return {
    ...read,
    backend: wrapped,
    notes,
    router: {
      async handle(input: unknown, signal: AbortSignal): Promise<object> {
        try {
          const raw = input as Record<string, unknown>;
          if (raw?.operation === 'bridge.hello') {
            const result = await read.router.handle(input, signal);
            if ('capabilities' in result)
              return {
                ...result,
                capabilities: [
                  ...(result as { capabilities: string[] }).capabilities,
                  'library.notes.mutate.v1',
                ],
              };
            return result;
          }
          if (
            raw?.operation !== 'bridge.call' ||
            !(raw.request as { operation?: string })?.operation?.startsWith('note.')
          )
            return read.router.handle(input, signal);
          exact(raw, 'operation,instanceId,bridgeVersion,request');
          if (raw.instanceId !== ports.instanceId) throw new BridgeError('INSTANCE_MISMATCH');
          if (raw.bridgeVersion !== 4) throw new BridgeError('INCOMPATIBLE_PROTOCOL');
          const request = raw.request as Record<string, unknown>,
            operation = request.operation;
          exact(
            request,
            operation === 'note.prepare' ? 'operation,token,change' : 'operation,token,operationId',
          );
          if (typeof request.token !== 'string') throw new BridgeError('INVALID_INPUT');
          const principal = read.authority.authorize(request.token);
          if (!principal.sources.includes('zotero-library')) throw new BridgeError('FORBIDDEN');
          if (operation === 'note.prepare')
            return await notes.prepare(principal.clientId, request.change, signal);
          if (operation === 'note.execute')
            return await notes.execute(principal.clientId, request.operationId, signal);
          if (operation === 'note.status') return await notes.status(principal.clientId, request.operationId);
          throw new BridgeError('INVALID_OPERATION');
        } catch (error) {
          return { error: wireErrorCode(error instanceof BridgeError ? error.code : undefined, true) };
        }
      },
    },
    async initialize() {
      await notes.initialize();
      try {
        await read.initialize();
      } catch (error) {
        await notes.close();
        throw error;
      }
    },
    async close() {
      const stopped = read.close();
      await notes.close();
      await stopped;
    },
  };
}
