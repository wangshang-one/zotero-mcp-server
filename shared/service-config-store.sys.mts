import { ServiceControlError, validateServiceConfig, type ServiceConfigStore } from './service-control.sys.mjs';

/** Host supplies one fixed, profile-owned path and atomic flushed replacement.
 * This guards cooperative writers; the profile lock is not an attacker boundary. */
export function serviceConfigStore(instanceId: string, files: {
  read(): Promise<Uint8Array | undefined>;
  replace(bytes: Uint8Array): Promise<void>;
}): ServiceConfigStore {
  let expected: string | undefined, loaded = false;
  const read = async () => {
    const bytes = await files.read();
    if (bytes === undefined) return undefined;
    if (bytes.length > 2048) throw new ServiceControlError();
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  };
  return {
    async load() {
      try {
        const body = await read();
        const value = body === undefined ? undefined : validateServiceConfig(JSON.parse(body), instanceId);
        expected = body; loaded = true; return value;
      } catch { throw new ServiceControlError(); }
    },
    async save(value) {
      try {
        if (!loaded || await read() !== expected) throw new ServiceControlError();
        const body = JSON.stringify(validateServiceConfig(value, instanceId));
        await files.replace(new TextEncoder().encode(body));
        if (await read() !== body) throw new ServiceControlError();
        expected = body;
      } catch { throw new ServiceControlError(); }
    }
  };
}
