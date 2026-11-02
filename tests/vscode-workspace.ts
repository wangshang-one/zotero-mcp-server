import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';
import { readSyntheticStateRoot } from '../src/synthetic-state.js';
import { recheckCandidateContext, type CandidateContext } from './candidate-context.js';

export const editorEnvironmentRemovals = ['ELECTRON_RUN_AS_NODE','GITHUB_TOKEN','GH_TOKEN','COPILOT_GITHUB_TOKEN','GITHUB_COPILOT_TOKEN'];
export function editorEnvironment(directory: string, source: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...source, COPILOT_HOME: join(directory, 'copilot-home') };
  for (const key of Object.keys(env)) if (key.startsWith('VSCODE_') || editorEnvironmentRemovals.includes(key)) delete env[key];
  return env;
}
export function editorArguments(directory: string) {
  return [join(directory, 'workspace'), '--new-window', '--user-data-dir', join(directory, 'user-data'),
    '--extensions-dir', join(directory, 'extensions'), '--skip-welcome', '--skip-release-notes'];
}
export async function prepareEditorWorkspace(directory: string, configuration: unknown, candidate?: CandidateContext) {
  if (candidate) await recheckCandidateContext(candidate);
  const id = z.string().regex(/^[a-f0-9]{32}$/);
  const cli = candidate?.cliPath ?? fileURLToPath(new URL('../src/cli.js', import.meta.url));
  const argsSchema = candidate
    ? z.tuple([z.literal(cli), z.literal('serve'), z.literal('--synthetic-profile'), id, z.literal('--synthetic-state-root'), z.literal(candidate.state.root)])
    : z.union([
      z.tuple([z.literal(cli), z.literal('serve'), z.literal('--synthetic-profile'), id]),
      z.tuple([z.literal(cli), z.literal('serve'), z.literal('--synthetic-profile'), id, z.literal('--synthetic-state-root'), z.string()])
    ]);
  const parsed = z.object({ servers: z.record(z.string().regex(/^zotero-mcp-synthetic-[a-f0-9]{8}$/), z.object({
    type: z.literal('stdio'), command: z.literal(process.execPath),
    args: argsSchema
  }).strict()) }).strict().parse(configuration);
  const entries = Object.entries(parsed.servers); assert.equal(entries.length, 1);
  assert.equal(entries[0]![0], `zotero-mcp-synthetic-${entries[0]![1].args[3].slice(0,8)}`);
  const args = entries[0]![1].args; if (args.length === 6) await readSyntheticStateRoot(args[5]);
  for (const name of ['workspace/.vscode','user-data/User','extensions','copilot-home']) await mkdir(join(directory, name), { recursive: true });
  await writeFile(join(directory, 'workspace/.vscode/mcp.json'), JSON.stringify(parsed, null, 2));
  await writeFile(join(directory, 'user-data/User/settings.json'), JSON.stringify({
    'telemetry.telemetryLevel': 'off', 'update.mode': 'none', 'extensions.autoUpdate': false, 'extensions.autoCheckUpdates': false,
    'extensions.ignoreRecommendations': true, 'git.enabled': false, 'workbench.startupEditor': 'none', 'workbench.enableExperiments': false,
    'chat.mcp.discovery.enabled': { 'claude-desktop': false, copilot: false, windsurf: false, 'cursor-global': false, 'cursor-workspace': false },
    'chat.mcp.autostart': 'never'
  }));
  return { args: editorArguments(directory), environment: { COPILOT_HOME: join(directory, 'copilot-home') }, removeEnvironment: editorEnvironmentRemovals };
}
