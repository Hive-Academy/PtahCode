/**
 * The extra workspace roots the bench host must mint MCP caller credentials
 * for. The runner sets {@link MCP_ROOTS_ENV} through `HostLaunchOptions.env`;
 * the host reads it with {@link readExtraMcpRoots} and issues one
 * `workspace`-kind token per root, next to the token for its own root.
 *
 * Why this exists: the HTTP MCP server binds every caller credential to one
 * identity, and `bindingMatchesUrl` compares the URL's `/workspace/{root}`
 * segment to `binding.workspaceRoot` exactly. A scenario that calls a tool on
 * a second root therefore needs a second token, or the gate answers HTTP 403.
 * Since TASK_2026_2498 an untokened call answers HTTP 401, so a bench client
 * cannot reach any root without a token of its own.
 *
 * A root does not have to exist when the host starts. The gate compares
 * strings and never reads the directory, so the runner can declare a root it
 * creates later in the run (`<scratch>/scenario9/task-repo`).
 *
 * Kept free of engine imports on purpose: the runner bundle imports it, and
 * must not pull in the CLI engine the host script bundles.
 */

import { isAbsolute } from 'node:path';

/**
 * Child environment variable: a JSON array of absolute paths. Unset, empty or
 * `[]` means the host mints a token for its own root only.
 */
export const MCP_ROOTS_ENV = 'PTAH_BENCH_MCP_ROOTS';

/** {@link MCP_ROOTS_ENV} is set but malformed. */
export class McpRootsEnvError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'McpRootsEnvError';
  }
}

/**
 * {@link MCP_ROOTS_ENV} parsed, or an empty array when it is unset. Throws
 * {@link McpRootsEnvError} when it is not a JSON array of absolute paths, so a
 * malformed request fails the boot instead of running with missing tokens.
 *
 * The paths are returned as they were written. They are not resolved: the
 * token the host mints must carry the same string the runner puts in the URL,
 * and resolving here could change it.
 */
export function readExtraMcpRoots(
  env: NodeJS.ProcessEnv = process.env,
): readonly string[] {
  const raw = env[MCP_ROOTS_ENV];
  if (raw === undefined || raw === '') return [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new McpRootsEnvError(`${MCP_ROOTS_ENV} is not JSON`);
  }
  if (!Array.isArray(parsed)) {
    throw new McpRootsEnvError(`${MCP_ROOTS_ENV} must be a JSON array`);
  }
  for (const value of parsed) {
    if (typeof value !== 'string' || !isAbsolute(value)) {
      throw new McpRootsEnvError(
        `${MCP_ROOTS_ENV} entries must be absolute paths`,
      );
    }
  }
  return [...new Set(parsed as string[])];
}
