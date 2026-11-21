/** Persistent service consent is separate from session pause
 * and source/client grants. These controls are never exposed over the bridge. */
export type ServiceConfig = { schemaVersion: 1; instanceId: string; enabled: boolean };
export interface ServiceConfigStore {
  load(): Promise<unknown>;
  save(value: ServiceConfig): Promise<void>;
}
export interface ServicePorts {
  pause(): Promise<void>;
  resume(): Promise<void>;
  startListening(): void;
  stopListening(): void;
}
export class ServiceControlError extends Error {
  constructor(code: 'SERVICE_CONTROL_UNAVAILABLE' | 'RE_PAIR_REQUIRED' = 'SERVICE_CONTROL_UNAVAILABLE') {
    super(code);
  }
}
export function validateServiceConfig(value: unknown, instanceId: string): ServiceConfig {
  if (
    value &&
    typeof value === 'object' &&
    !Array.isArray(value) &&
    (!('schemaVersion' in value) || value.schemaVersion !== 1)
  )
    throw new ServiceControlError('RE_PAIR_REQUIRED');
  if (
    !/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(instanceId) ||
    !value ||
    typeof value !== 'object' ||
    Array.isArray(value) ||
    Object.keys(value).sort().join(',') !== 'enabled,instanceId,schemaVersion'
  )
    throw new ServiceControlError();
  const config = value as Record<string, unknown>;
  if (config.schemaVersion !== 1 || config.instanceId !== instanceId || typeof config.enabled !== 'boolean')
    throw new ServiceControlError();
  return { schemaVersion: 1, instanceId, enabled: config.enabled };
}

export class ServiceControl {
  private initialized = false;
  private closed = false;
  private enabled = false;
  private faulted = false;
  private epoch = 0;
  private tail: Promise<void> = Promise.resolve();
  constructor(
    private readonly instanceId: string,
    private readonly store: ServiceConfigStore,
    private readonly ports: ServicePorts,
  ) {
    validateServiceConfig({ schemaVersion: 1, instanceId, enabled: false }, instanceId);
  }
  private queue(action: () => Promise<void>) {
    const result = this.tail.then(action);
    this.tail = result.catch(() => {});
    return result;
  }
  private async persist(enabled: boolean) {
    const next: ServiceConfig = { schemaVersion: 1, instanceId: this.instanceId, enabled };
    await this.store.save(next);
    const actual = validateServiceConfig(await this.store.load(), this.instanceId);
    if (actual.enabled !== enabled) throw new ServiceControlError();
    this.enabled = enabled;
  }
  private async fail(error = new ServiceControlError()) {
    this.faulted = true;
    this.ports.stopListening();
    await this.ports.pause().catch(() => {});
    throw error;
  }
  private async start(epoch: number) {
    if (this.closed || epoch !== this.epoch) return;
    await this.ports.resume();
    if (this.closed || epoch !== this.epoch) {
      await this.ports.pause();
      return;
    }
    this.ports.startListening();
  }
  initialize(): Promise<void> {
    return this.queue(async () => {
      if (this.initialized || this.closed) throw new ServiceControlError();
      this.initialized = true;
      try {
        await this.ports.pause();
        const loaded = await this.store.load();
        if (loaded === undefined) await this.persist(false);
        else this.enabled = validateServiceConfig(loaded, this.instanceId).enabled;
        if (this.enabled) await this.start(this.epoch);
      } catch (error) {
        await this.fail(error instanceof ServiceControlError ? error : undefined);
      }
    });
  }
  view() {
    return { enabled: this.enabled, serviceFaulted: this.faulted };
  }
  setEnabled(enabled: boolean): Promise<void> {
    if (typeof enabled !== 'boolean' || !this.initialized || this.closed || this.faulted)
      return Promise.reject(new ServiceControlError());
    const epoch = ++this.epoch;
    // Restrict before any persistence wait: pending approvals and reads cannot
    // finish while a disable operation waits behind another action.
    let paused: Promise<void> | undefined;
    if (!enabled) {
      this.ports.stopListening();
      paused = this.ports.pause();
      paused.catch(() => {});
    }
    return this.queue(async () => {
      if (this.closed || this.faulted) throw new ServiceControlError();
      try {
        await paused;
        await this.persist(enabled);
        if (enabled) await this.start(epoch);
      } catch {
        await this.fail();
      }
    });
  }
  resume(): Promise<void> {
    const epoch = this.epoch;
    return this.queue(async () => {
      if (!this.initialized || this.closed || this.faulted || !this.enabled) throw new ServiceControlError();
      try {
        await this.start(epoch);
      } catch {
        await this.fail();
      }
    });
  }
  close(): Promise<void> {
    this.closed = true;
    ++this.epoch;
    this.ports.stopListening();
    // Shutdown must still release host resources after a failed invalidation
    // write. A future load independently invalidates every pending grant.
    const paused = this.ports.pause().catch(() => {});
    return Promise.all([this.tail, paused]).then(() => {});
  }
}
