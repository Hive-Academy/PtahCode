import { randomUUID } from 'node:crypto';
import { realpathSync, statSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { DependencyContainer } from 'tsyringe';
import { SDK_TOKENS } from '@ptah-extension/agent-sdk';
import {
  buildCodexExecutionProfile,
  CODEX_RUNTIME_TOKENS,
  CodexAccountProbe,
  type CodexExecutionProfileInput,
  type CodexRuntimeRegistrationPorts,
  type CodexSelectionSnapshotPort,
} from '@ptah-extension/codex-runtime';
import type { Logger } from '@ptah-extension/vscode-core';

/** Follows symlinks; a home that does not exist yet keeps its lexical path. */
function realPath(path: string): string {
  try {
    return realpathSync(path);
  } catch {
    // degradation-audit: optional-capability - a missing home is valid before sign-in; its lexical path is its identity.
    return path;
  }
}

/**
 * The Codex home the account probe reads, by the `resolveCodexHome` rule of
 * `@ptah-extension/auth-providers` (`CODEX_HOME`, else `~/.codex`), resolved
 * to its real path because the probe compares it with the home the App
 * Server verified.
 */
export function electronCodexAccountHome(
  environment: Readonly<Record<string, string | undefined>> = process.env,
): string {
  return realPath(
    resolve(environment['CODEX_HOME']?.trim() || join(homedir(), '.codex')),
  );
}

function pathEntry(
  path: string,
): { kind: 'directory'; realpath: string } | { kind: 'missing' } {
  try {
    const realpath = realpathSync(path);
    return statSync(realpath).isDirectory()
      ? { kind: 'directory', realpath }
      : { kind: 'missing' };
  } catch {
    // degradation-audit: optional-capability - the profile builder receives an explicit missing path and decides.
    return { kind: 'missing' };
  }
}

const probes = new WeakMap<DependencyContainer, CodexAccountProbe>();

/**
 * One account probe per container. Each probe starts a short-lived App
 * Server per read and closes it afterwards, so nothing outlives a read.
 */
export function electronCodexAccountProbe(
  container: DependencyContainer,
  logger: Logger,
): CodexAccountProbe {
  const existing = probes.get(container);
  if (existing) return existing;
  const probe = CodexAccountProbe.forHost({
    spawner: container.resolve<CodexRuntimeRegistrationPorts['spawner']>(
      SDK_TOKENS.SDK_PROCESS_SPAWNER,
    ),
    executable: async () =>
      (
        await container
          .resolve<CodexSelectionSnapshotPort>(
            CODEX_RUNTIME_TOKENS.SelectionSnapshot,
          )
          .selectForOpen()
      ).selected,
    profileForHome: (home) => {
      const cwd = realPath(tmpdir());
      const paths: CodexExecutionProfileInput['paths'] = {
        platform: process.platform === 'win32' ? 'win32' : 'posix',
        baseDirectory: cwd,
        entries: { [home]: pathEntry(home), [cwd]: pathEntry(cwd) },
      };
      return buildCodexExecutionProfile({
        session: {
          contextId: randomUUID(),
          consumer: 'usage',
          normalizedHome: home,
          providerId: 'codex',
          workspaceId: cwd,
          cwd,
          model: undefined,
          permissionLevel: 'ask',
        },
        paths,
      });
    },
    logger: {
      debug: (message, metadata) => logger.debug(message, metadata),
      info: (message, metadata) => logger.info(message, metadata),
      warn: (message, metadata) => logger.warn(message, metadata),
      error: (message, metadata) => logger.error(message, metadata),
    },
  });
  probes.set(container, probe);
  return probe;
}
