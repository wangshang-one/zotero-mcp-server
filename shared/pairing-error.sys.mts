/** Portable pairing error identity shared by host authorities and clients.
 * Importing an error must not initialize a host or synthetic adapter. */
export class PairingError extends Error {
  constructor(public readonly code: string) {
    super(code);
  }
}
