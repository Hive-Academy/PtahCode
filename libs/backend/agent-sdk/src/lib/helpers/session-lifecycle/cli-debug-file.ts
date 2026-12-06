import { mkdirSync } from 'node:fs';
import { join } from 'node:path';

/**
 * Opt-in directory for per-session Claude Code debug logs (`--debug-file`).
 * Off by default: a debug log is large and can hold prompt and tool text.
 */
export const CLI_DEBUG_DIR_ENV = 'PTAH_CLAUDE_CLI_DEBUG_DIR';

/**
 * The debug log path for one Claude Code process, or `undefined` when the
 * option is off or its directory cannot be created.
 */
export function resolveCliDebugFile(
  env: Readonly<Record<string, string | undefined>>,
  tabId: string,
  now: number,
  mkdir: (path: string, options: { recursive: true; mode: number }) => unknown = mkdirSync,
): string | undefined {
  const dir = env[CLI_DEBUG_DIR_ENV]?.trim();
  if (!dir) return undefined;
  try {
    // Owner-only when this call creates it: the logs can hold prompt text.
    mkdir(dir, { recursive: true, mode: 0o700 });
  } catch {
    // degradation-audit: optional-capability - the debug log is diagnostic
    // only; a session without it runs exactly as before.
    return undefined;
  }
  const name = tabId.replace(/[^\w.-]/g, '_').slice(0, 80) || 'session';
  return join(dir, `claude-cli-${name}-${now}.log`);
}
