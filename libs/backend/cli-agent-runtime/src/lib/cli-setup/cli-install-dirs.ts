/**
 * The absolute folders the native CLI installers write their binary into
 * (TASK_2026_2421), resolved from `CLI_SETUP_CATALOG`.
 *
 * Pure: the caller passes the platform, environment and home folder, so the
 * same function serves the Electron boot (every provider) and the install
 * runner (one provider) and is testable on any host.
 */
import * as path from 'node:path';
import {
  CLI_SETUP_PROVIDER_IDS,
  cliSetupEntry,
  type CliInstallDir,
  type CliSetupProviderId,
} from '@ptah-extension/shared';

type Env = Readonly<Record<string, string | undefined>>;

function resolveInstallDir(
  dir: CliInstallDir,
  platform: NodeJS.Platform,
  env: Env,
  homeDir: string,
): string | null {
  const paths = platform === 'win32' ? path.win32 : path.posix;
  if (dir.base === 'home') return paths.join(homeDir, ...dir.segments);
  // `localAppData` is a Windows folder; no POSIX installer writes there.
  if (platform !== 'win32') return null;
  const localAppData =
    env['LOCALAPPDATA'] ?? path.win32.join(homeDir, 'AppData', 'Local');
  return path.win32.join(localAppData, ...dir.segments);
}

/** The install folders of the given providers, de-duplicated, in catalog order. */
export function cliInstallDirectories(
  platform: NodeJS.Platform,
  env: Env,
  homeDir: string,
  providerIds: readonly CliSetupProviderId[] = CLI_SETUP_PROVIDER_IDS,
): string[] {
  const result: string[] = [];
  const seen = new Set<string>();
  for (const id of providerIds) {
    for (const dir of cliSetupEntry(id).installDirs) {
      const resolved = resolveInstallDir(dir, platform, env, homeDir);
      if (!resolved) continue;
      const key = platform === 'win32' ? resolved.toLowerCase() : resolved;
      if (seen.has(key)) continue;
      seen.add(key);
      result.push(resolved);
    }
  }
  return result;
}
