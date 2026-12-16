/**
 * Bench-only caller credentials for the code-execution MCP server.
 *
 * Why this exists: since TASK_2026_2498 an HTTP MCP request without a token is
 * refused, and a credential is bound to one workspace root. The `cli-headless`
 * bench host mints its own tokens, because it owns the DI container in its own
 * process (`bench-host-boot.ts`). The Electron bench host cannot: the benchmark
 * launches the built app as a separate process and reads its log, so the app
 * itself has to issue the tokens and print them.
 *
 * This module lives in the Electron app, not in `vscode-core`, on purpose. Only
 * `wire-runtime.ts` calls it. A shared `startCodeExecutionMcp` would also run
 * it inside the `cli-headless` bench host and the VS Code extension, which need
 * no token line, and would print one credential more than any client reads.
 *
 * Safety, in layers, because this writes a credential to a log:
 *
 * 1. {@link BENCH_MCP_ROOTS_ENV} must be set. The benchmark sets it only for a
 *    host it launches itself. A normal desktop app has it unset, returns at the
 *    first guard, and logs nothing.
 * 2. {@link BENCH_ISOLATED_HOME_ENV} must be set, and `os.homedir()` must
 *    resolve to it. The bench launcher redirects `HOME`, `USERPROFILE` and the
 *    XDG paths into one throwaway temp home (`isolatedEnv` in
 *    `host-launcher.ts`), so this holds only inside a launched bench app. In a
 *    user's app the home is the real home and the guard refuses, even if both
 *    variables were set by mistake. The app derives its log directory from the
 *    same home, so the token can only land in the throwaway home that the
 *    benchmark deletes when it stops the host.
 * 3. Every root must be an absolute path. A relative or malformed entry makes
 *    the whole request fail, so the app never mints a credential for a root the
 *    benchmark did not spell out in full.
 * 4. The token is minted in memory and dies with the process.
 *
 * `electron-host.ts` in `tools/mcp-bench` parses the line, and redacts it from
 * every diagnostic it prints. Keep {@link BENCH_CREDENTIALS_LINE_PREFIX} and
 * that parser in step.
 */

import { homedir } from 'node:os';

import type { DependencyContainer } from 'tsyringe';

import {
  PLATFORM_TOKENS,
  type IMcpCallerCredentials,
} from '@ptah-extension/platform-core';
import type { Logger } from '@ptah-extension/vscode-core';

/** Set by the benchmark for every isolated host it launches. */
export const BENCH_ISOLATED_HOME_ENV = 'PTAH_BENCH_ISOLATED_HOME';

/** A JSON array of absolute roots the benchmark will call tools on. */
export const BENCH_MCP_ROOTS_ENV = 'PTAH_BENCH_MCP_ROOTS';

/** The log line the benchmark reads the tokens from. */
export const BENCH_CREDENTIALS_LINE_PREFIX =
  'CodeExecutionMCP bench credentials: ';

/**
 * The log line that says the app was asked for tokens and could not issue them.
 * `electron-host.ts` reads it and fails the run at once, instead of waiting out
 * its whole boot timeout for a line that will never come.
 */
export const BENCH_CREDENTIALS_FAILED_PREFIX =
  'CodeExecutionMCP bench credentials failed: ';

/** Same window the `cli-headless` bench host uses (`BENCH_MCP_TTL_MS`). */
export const BENCH_MCP_TTL_MS = 12 * 60 * 60 * 1000;

/**
 * The roots to mint for, or `null` when this process must mint nothing. Any
 * malformed request yields `null` and a warning: a benchmark that asked for
 * tokens and got none fails loudly on its first call, which is a better
 * outcome than guessing at a root.
 */
export function readBenchMcpRoots(
  env: NodeJS.ProcessEnv,
  logger?: Pick<Logger, 'warn'>,
  home: string = homedir(),
): readonly string[] | null {
  const raw = env[BENCH_MCP_ROOTS_ENV];
  if (raw === undefined || raw === '') return null;

  // Layer 2. Silent on purpose when the home does not match: a desktop app that
  // inherited the variable must not write a diagnostic about bench tokens.
  const isolatedHome = env[BENCH_ISOLATED_HOME_ENV];
  if (
    isolatedHome === undefined ||
    isolatedHome === '' ||
    isolatedHome !== home
  ) {
    return null;
  }

  // Past this point the process is a launched bench app, so every refusal is
  // reported on the line the launcher watches for.
  const refuse = (reason: string): null => {
    logger?.warn(`${BENCH_CREDENTIALS_FAILED_PREFIX}${reason}`);
    return null;
  };

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return refuse(`${BENCH_MCP_ROOTS_ENV} is not JSON`);
  }
  if (!Array.isArray(parsed) || parsed.length === 0) {
    return refuse(`${BENCH_MCP_ROOTS_ENV} must be a non-empty JSON array`);
  }
  const roots: string[] = [];
  for (const value of parsed) {
    // Absolute on either platform: a POSIX root, or a win32 drive or UNC path.
    // Deliberately not `path.isAbsolute`, which only knows the host platform;
    // the bench may name a win32 root. Keep in step with `mcp-roots-env.ts`.
    const absolute =
      typeof value === 'string' &&
      (value.startsWith('/') ||
        /^[A-Za-z]:[\\/]/.test(value) ||
        value.startsWith('\\\\'));
    if (!absolute) {
      return refuse(`${BENCH_MCP_ROOTS_ENV} entries must be absolute paths`);
    }
    if (!roots.includes(value)) roots.push(value);
  }
  return roots;
}

/**
 * Mint one privileged `workspace` credential per requested root and log them as
 * one JSON object, so a benchmark that launched this process can call tools.
 *
 * Does nothing at all unless {@link readBenchMcpRoots} returns roots. Never
 * throws: a failure here must not stop the app from starting.
 */
export async function issueBenchMcpCredentials(deps: {
  readonly container: DependencyContainer;
  readonly logger: Logger;
  readonly env?: NodeJS.ProcessEnv;
  readonly home?: string;
}): Promise<void> {
  const env = deps.env ?? process.env;
  const roots = readBenchMcpRoots(env, deps.logger, deps.home ?? homedir());
  if (roots === null) return;

  try {
    if (!deps.container.isRegistered(PLATFORM_TOKENS.MCP_CALLER_CREDENTIALS)) {
      deps.logger.warn(
        `${BENCH_CREDENTIALS_FAILED_PREFIX}MCP_CALLER_CREDENTIALS is not registered`,
      );
      return;
    }
    const credentials = deps.container.resolve<IMcpCallerCredentials>(
      PLATFORM_TOKENS.MCP_CALLER_CREDENTIALS,
    );
    const subject = `mcp-bench-electron:${process.pid}`;
    const issued: Record<string, string> = {};
    for (const root of roots) {
      issued[root] = await credentials.issue(
        { kind: 'workspace', workspaceRoot: root, capability: 'privileged' },
        subject,
        BENCH_MCP_TTL_MS,
      );
    }
    deps.logger.info(
      `${BENCH_CREDENTIALS_LINE_PREFIX}${JSON.stringify(issued)}`,
      'CodeExecutionMCP',
    );
  } catch (error: unknown) {
    // One line, so the launcher stops waiting instead of timing out.
    deps.logger.warn(
      `${BENCH_CREDENTIALS_FAILED_PREFIX}${
        error instanceof Error ? error.message : String(error)
      }`,
    );
  }
}
