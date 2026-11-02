/** Portable synthetic subset, shared by Node and the Zotero bootstrap. */
declare namespace SyntheticBridge {
  type RecordData = { id: string; title: string };
  type ReadCapability = { id: 'synthetic.read'; version: 1; kind: 'read'; content: 'synthetic-records';
    network: 'none'; pagination: 'revision-bound'; inputSchema: 'synthetic.query.v1'; outputSchema: 'synthetic.page.v2' };
  type ProviderDescriptor = {
    readonly id: string;
    readonly owner: string;
    readonly displayName: string;
    readonly pluginVersion: string;
    readonly contractVersion: 2;
    readonly capabilities: readonly ReadCapability[];
  };
  type ProviderStatus = 'ready' | 'initializing' | 'unavailable' | 'degraded';
  type ProviderBinding = { readonly providerId: string; readonly owner: string; readonly contractVersion: 2;
    readonly capabilities: readonly ReadCapability[] };
  type ReadContext = { readonly requestId: string; readonly clientId: string; readonly providerId: string;
    readonly capabilityId: 'synthetic.read'; readonly generation: string; readonly grantRevision: number;
    readonly dataRevision: number; readonly deadlineAt: number; readonly maxResultBytes: number; readonly synthetic: true };
  interface Provider extends ProviderDescriptor {
    readonly revision: number;
    getStatus(): ProviderStatus;
    read(offset: number, limit: number, signal: AbortSignal, context: ReadContext): Promise<RecordData[]>;
  }
  type Page = { requestId: string; providerId: string; capabilityId: 'synthetic.read'; revision: number; synthetic: true;
    coverage: { basis: 'synthetic-fixture'; returned: number; hasMore: boolean }; warnings: ('PROVIDER_DEGRADED')[];
    data: RecordData[]; nextCursor?: string };
  type Runtime = { now(): number; createId(): string; schedule(callback: () => void, milliseconds: number): () => void };
  type Limits = { timeoutMs?: number; maxActive?: number; maxClient?: number; maxProvider?: number; maxResultBytes?: number };
  interface Gateway {
    register(provider: Provider, trustedOwner: string): () => void;
    describe(client: string, source: string): ProviderDescriptor;
    getBinding(source: string): ProviderBinding | undefined;
    grant(client: string, sources: string[], bindings?: readonly ProviderBinding[]): void;
    query(client: string, source: string, limit?: number, cursor?: string, signal?: AbortSignal): Promise<Page>;
    close(): void;
  }
}
