/** Adds per-client note grants and native confirmation to the read host. */
import { createLibraryReadHost } from './library-read-host.sys.mjs';
import { NoteMutations, type NoteAdapter, type NoteStore } from './note-mutation.sys.mjs';
import { BridgeError } from './gateway-error.sys.mjs';
import { exact, type LibraryBinding } from './library-read-contract.sys.mjs';
import { wireErrorCode } from './bridge-protocol.sys.mjs';
export { NOTE_LEDGER_BYTES } from './note-mutation.sys.mjs';
export function createNoteReadHost(
  ports: Parameters<typeof createLibraryReadHost>[0] & { noteStore: NoteStore; noteAdapter: NoteAdapter },
) {
  const read = createLibraryReadHost({
      ...ports,
      canWriteNotes: (client) => {
        const binding = effectiveWriteBinding(client);
        return binding !== undefined && notes.canWrite(client, binding);
      },
    }),
    backend = read.backend;
  function effectiveWriteBinding(client: string): LibraryBinding | undefined {
    try {
      return read.gateway.libraryRead.mutationBinding(client);
    } catch {
      return undefined;
    }
  }
  const notes = new NoteMutations({
    instanceId: ports.instanceId,
    id: ports.pairingRuntime.id,
    now: ports.runtime.now,
    schedule: ports.runtime.schedule,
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
  const pendingListeners = new Set<() => void>();
  const wrapped = {
    ...backend,
    view() {
      const view = backend.view();
      return {
        ...view,
        clients: view.clients.map((client) => {
          const libraryWrite = notes.granted(client.clientId);
          const binding = libraryWrite ? effectiveWriteBinding(client.clientId) : undefined;
          const libraryWriteStatus: 'stale' | 'unavailable' | undefined = !libraryWrite
            ? undefined
            : !binding
              ? 'unavailable'
              : !notes.canWrite(client.clientId, binding)
                ? 'stale'
                : undefined;
          return { ...client, libraryWrite, libraryWriteStatus };
        }),
      };
    },
    async setClientWrite(client: string, enabled: boolean) {
      if (!backend.view().clients.some((row) => row.clientId === client && row.state === 'active'))
        throw new BridgeError('FORBIDDEN');
      const binding = enabled ? read.gateway.libraryRead.mutationBinding(client) : undefined;
      await notes.setClientWrite(client, enabled, binding);
    },
    async revoke(client: string) {
      await backend.revoke(client);
      await notes.revokeClient(client);
    },
    noteOperations: () => notes.pending(),
    onNotePending(listener: () => void) {
      pendingListeners.add(listener);
      return () => {
        pendingListeners.delete(listener);
      };
    },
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
          const name = (raw?.request as { operation?: unknown })?.operation;
          if (raw?.operation !== 'bridge.call' || typeof name !== 'string' || !name.startsWith('note.'))
            return read.router.handle(input, signal);
          exact(raw, 'operation,instanceId,bridgeVersion,request');
          if (raw.instanceId !== ports.instanceId) throw new BridgeError('INSTANCE_MISMATCH');
          if (raw.bridgeVersion !== 1) throw new BridgeError('INCOMPATIBLE_PROTOCOL');
          const request = raw.request as Record<string, unknown>,
            operation = request.operation;
          exact(
            request,
            operation === 'note.prepare' ? 'operation,token,change' : 'operation,token,operationId',
          );
          if (typeof request.token !== 'string') throw new BridgeError('INVALID_INPUT');
          const principal = read.authority.authorize(request.token);
          if (!principal.sources.includes('zotero-library')) throw new BridgeError('FORBIDDEN');
          let result;
          if (operation === 'note.prepare') {
            result = await notes.prepare(principal.clientId, request.change, signal);
            if (result.state === 'pending') {
              for (const listener of pendingListeners) {
                try {
                  listener();
                } catch {
                  // The durable pending operation is still available in settings.
                }
              }
            }
          } else if (operation === 'note.status')
            result = await notes.status(principal.clientId, request.operationId);
          else throw new BridgeError('INVALID_OPERATION');
          read.recordUse(principal.clientId);
          return result;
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
      pendingListeners.clear();
      const stopped = read.close();
      await notes.close();
      await stopped;
    },
  };
}
