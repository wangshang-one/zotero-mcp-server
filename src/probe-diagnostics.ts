import { writeSync } from 'node:fs';

/** Explicit test-only fd, kept separate from MCP stdout/stderr and credentials. */
export function installProbeDiagnostics(): void {
  const record = (event: string, code?: number) => {
    try {
      writeSync(4, JSON.stringify({ event, ...(code === undefined ? {} : { code }),
        stdinEnded: process.stdin.readableEnded, stdinDestroyed: process.stdin.destroyed,
        stdinFlowing: process.stdin.readableFlowing, stdinPaused: process.stdin.isPaused(),
        stdoutDestroyed: process.stdout.destroyed, stdoutFinished: process.stdout.writableFinished,
        activeResources: process.getActiveResourcesInfo().slice(0, 16) }) + '\n');
    } catch { /* Diagnostic pipe may already be closed during teardown. */ }
  };
  process.once('beforeExit', code => record('before-exit', code));
  process.once('exit', code => record('exit', code));
  process.stdin.once('end', () => record('stdin-end'));
  process.stdin.once('close', () => record('stdin-close'));
  process.stdout.once('finish', () => record('stdout-finish'));
  process.stdout.once('close', () => record('stdout-close'));
  process.once('uncaughtExceptionMonitor', () => record('uncaught-exception'));
}
