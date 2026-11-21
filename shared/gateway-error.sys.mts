/** Shared local error identity. No exception text crosses a transport boundary. */
export class BridgeError extends Error {
  constructor(public readonly code: string) {
    super(code);
  }
}
