/** Adds Library operations, grants and native confirmation to the read host. */
import { createLibraryReadHost } from './library-read-host.sys.mjs';
import { LibraryOperations, type OperationAdapter } from './note-mutation.sys.mjs';
import {
  OPERATIONS_CAPABILITY,
  NATIVE_NOTEBOOK_CLIENT,
  OPERATION_LOG_BYTES,
  operationFields,
  type OperationRoute,
  type OperationStore,
} from './operation-log.sys.mjs';
import { BridgeError } from './gateway-error.sys.mjs';
import { PairingError } from './pairing-error.sys.mjs';
import { exact, type LibraryBinding } from './library-read-contract.sys.mjs';
import { wireErrorCode } from './bridge-protocol.sys.mjs';
import { IDENTIFIER_SOCKET_MS, identifierAddCount } from './item-identifier.sys.mjs';
export { OPERATION_LOG_BYTES };

export function createNoteReadHost(
  ports: Parameters<typeof createLibraryReadHost>[0] & {
    operationStore: OperationStore;
    noteAdapter: OperationAdapter;
  },
) {
  const read = createLibraryReadHost({
      ...ports,
      canWriteNotes: (client) => {
        const binding = effectiveWriteBinding(client);
        return binding !== undefined && operations.canWrite(client, binding);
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
  const operations = new LibraryOperations({
    instanceId: ports.instanceId,
    id: ports.pairingRuntime.id,
    now: ports.runtime.now,
    schedule: ports.runtime.schedule,
    store: ports.operationStore,
    adapter: ports.noteAdapter,
    libraryIdentity: (libraryID) => ports.source.identity(libraryID),
    access: (client) => {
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
      return read.gateway.libraryRead.mutationBinding(client);
    },
  });
  const listeners = new Set<() => void>();
  function active(client: string) {
    if (!backend.view().clients.some((row) => row.clientId === client && row.state === 'active'))
      throw new BridgeError('FORBIDDEN');
  }
  async function notifyPending(result: ReturnType<LibraryOperations['prepare']>) {
    const batch = await result;
    if (batch.state === 'pending') {
      for (const listener of listeners) {
        try {
          listener();
        } catch {
          // The durable pending batch is still available in settings.
        }
      }
    }
    return batch;
  }
  const wrapped = {
    ...backend,
    view() {
      const view = backend.view();
      return {
        ...view,
        clients: view.clients.map((client) => {
          const {
            enabled: libraryWrite,
            automaticCapabilities,
            tier2Allowed,
          } = operations.settings(client.clientId);
          const binding = libraryWrite ? effectiveWriteBinding(client.clientId) : undefined;
          const libraryWriteStatus: 'stale' | 'unavailable' | undefined = !libraryWrite
            ? undefined
            : !binding
              ? 'unavailable'
              : !operations.canWrite(client.clientId, binding)
                ? 'stale'
                : undefined;
          return { ...client, libraryWrite, libraryWriteStatus, automaticCapabilities, tier2Allowed };
        }),
      };
    },
    async setClientWrite(client: string, enabled: boolean) {
      active(client);
      await operations.setClientWrite(
        client,
        enabled,
        enabled ? read.gateway.libraryRead.mutationBinding(client) : undefined,
      );
    },
    async setClientAutomatic(client: string, capabilityId: string, enabled: boolean) {
      active(client);
      await operations.setClientAutomatic(client, capabilityId, enabled);
    },
    async setClientTier2(client: string, enabled: boolean) {
      active(client);
      await operations.setClientTier2(client, enabled);
    },
    async revoke(client: string) {
      await backend.revoke(client);
      await operations.revokeClient(client);
    },
    operationActor: (id: string) =>
      id === NATIVE_NOTEBOOK_CLIENT
        ? 'Zotero'
        : (backend.view().clients.find(({ clientId }) => clientId === id)?.name ?? id),
    noteOperations: () => operations.pending(),
    operationHistory: (client: string) => operations.history(client),
    operationDescriptions: (client: string, batchId: string) => operations.describeBatch(client, batchId),
    undoOperation: (client: string, selection: unknown) =>
      notifyPending(operations.undoFromSettings(client, selection)),
    onNotePending(listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    confirmNote: (id: string, client: string, itemIds: string[]) => operations.confirm(id, client, itemIds),
  };
  return {
    ...read,
    backend: wrapped,
    operations,
    router: {
      async handle(
        input: unknown,
        signal: AbortSignal,
        startIdentifierPrepare?: () => void,
      ): Promise<object> {
        try {
          const raw = input as Record<string, unknown>;
          if (raw?.operation === 'bridge.hello') {
            const result = await read.router.handle(input, signal);
            if ('capabilities' in result)
              return {
                ...result,
                capabilities: [...(result as { capabilities: string[] }).capabilities, OPERATIONS_CAPABILITY],
              };
            return result;
          }
          const name = (raw?.request as { operation?: unknown })?.operation;
          if (raw?.operation !== 'bridge.call' || typeof name !== 'string' || !name.startsWith('operation.'))
            return read.router.handle(input, signal);
          exact(raw, 'operation,instanceId,bridgeVersion,request');
          if (raw.instanceId !== ports.instanceId) throw new BridgeError('INSTANCE_MISMATCH');
          if (raw.bridgeVersion !== 1) throw new BridgeError('INCOMPATIBLE_PROTOCOL');
          if (!Object.hasOwn(operationFields, name)) throw new BridgeError('INVALID_OPERATION');
          const operation = name as OperationRoute;
          const request = exact(
            raw.request,
            'operation,token,' + operationFields[operation],
            operation === 'operation.prepare' ? 'deadline' : '',
          );
          if (typeof request.token !== 'string') throw new BridgeError('INVALID_INPUT');
          const principal = read.authority.authorize(request.token);
          if (!principal.sources.includes('zotero-library')) throw new BridgeError('FORBIDDEN');
          const client = principal.clientId;
          let result;
          switch (operation) {
            case 'operation.prepare': {
              const identifierPrepare = identifierAddCount(request.items) > 0;
              const { deadline } = request;
              if (
                identifierPrepare
                  ? typeof deadline !== 'number' ||
                    !Number.isSafeInteger(deadline) ||
                    deadline <= 0 ||
                    deadline > ports.runtime.now() + IDENTIFIER_SOCKET_MS
                  : deadline !== undefined
              )
                throw new BridgeError('INVALID_INPUT');
              const timing =
                typeof deadline === 'number'
                  ? { deadline, start: () => startIdentifierPrepare?.() }
                  : undefined;
              result = await notifyPending(operations.prepare(client, request.items, signal, timing));
              break;
            }
            case 'operation.result':
              result = await operations.status(client, request.batchId);
              break;
            case 'operation.undo':
              result = await notifyPending(operations.undo(client, request.selection, signal));
              break;
            case 'operation.list':
              result = await operations.list(client, request.limit);
              break;
          }
          read.authority.authorize(request.token);
          read.recordUse(client);
          return result;
        } catch (error) {
          return {
            error: wireErrorCode(
              error instanceof BridgeError || error instanceof PairingError ? error.code : undefined,
              true,
            ),
          };
        }
      },
    },
    async initialize() {
      await operations.initialize();
      try {
        await read.initialize();
      } catch (error) {
        await operations.close();
        throw error;
      }
    },
    async close() {
      listeners.clear();
      const stopped = read.close();
      await operations.close();
      await stopped;
    },
  };
}
