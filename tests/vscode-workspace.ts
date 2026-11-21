/** Isolated VS Code launch settings for the live editor probe (scripts/probe-live-vscode.mjs). */
import { join } from 'node:path';

export const editorEnvironmentRemovals = [
  'ELECTRON_RUN_AS_NODE',
  'GITHUB_TOKEN',
  'GH_TOKEN',
  'COPILOT_GITHUB_TOKEN',
  'GITHUB_COPILOT_TOKEN',
];
export function editorEnvironment(
  directory: string,
  source: NodeJS.ProcessEnv = process.env,
): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...source, COPILOT_HOME: join(directory, 'copilot-home') };
  for (const key of Object.keys(env))
    if (key.startsWith('VSCODE_') || editorEnvironmentRemovals.includes(key)) delete env[key];
  return env;
}
export function editorArguments(directory: string) {
  return [
    join(directory, 'workspace'),
    '--new-window',
    '--user-data-dir',
    join(directory, 'user-data'),
    '--extensions-dir',
    join(directory, 'extensions'),
    '--skip-welcome',
    '--skip-release-notes',
  ];
}
