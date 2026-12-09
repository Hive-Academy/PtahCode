/**
 * Opens a real terminal window running the provider's CLI for "Sign in"
 * (TASK_2026_2421, implementation-plan §5).
 *
 * The program is the path a fresh detection reports — never a renderer
 * string. A bare command name (the Claude detector's PATH fallback verifies
 * `claude-code` by name) is resolved on the host PATH first, because the
 * terminal launch takes only an absolute path. It starts with no arguments: each CLI's first run
 * leads the user through its own sign-in. Ptah never reads the window's
 * input or output; the renderer polls the sign-in status instead.
 */
import { homedir } from 'node:os';
import * as path from 'node:path';
import {
  spawnProgramInTerminal,
  type IProcessSpawner,
} from '@ptah-extension/platform-core';
import {
  cliSetupEntry,
  type CliSetupProviderId,
  type CliSignInOpenResult,
} from '@ptah-extension/shared';
import type { Logger } from '@ptah-extension/vscode-core';
import { resolveCliPath } from '../cli-agents/cli-adapters/cli-adapter.utils';
import {
  CliProbeIncompleteError,
  findInstalledCli,
  type CliSetupDetectionDeps,
} from './cli-setup-detection';

export interface CliSignInLauncherDeps {
  readonly spawner: IProcessSpawner;
  readonly detection: CliSetupDetectionDeps;
  readonly logger: Pick<Logger, 'info' | 'warn'>;
  readonly platform?: NodeJS.Platform;
  readonly homeDir?: string;
  readonly launch?: typeof spawnProgramInTerminal;
  /** Absolute path of `name` on PATH, or null; `resolveCliPath` by default. */
  readonly resolveOnPath?: (name: string) => Promise<string | null>;
}

export class CliSignInLauncher {
  private readonly platform: NodeJS.Platform;
  private readonly homeDir: string;
  private readonly launch: typeof spawnProgramInTerminal;
  private readonly resolveOnPath: (name: string) => Promise<string | null>;

  constructor(private readonly deps: CliSignInLauncherDeps) {
    this.platform = deps.platform ?? process.platform;
    this.homeDir = deps.homeDir ?? homedir();
    this.launch = deps.launch ?? spawnProgramInTerminal;
    this.resolveOnPath = deps.resolveOnPath ?? resolveCliPath;
  }

  async open(providerId: CliSetupProviderId): Promise<CliSignInOpenResult> {
    let installed: Awaited<ReturnType<typeof findInstalledCli>>;
    try {
      installed = await findInstalledCli(
        this.deps.detection,
        cliSetupEntry(providerId),
        'fresh',
        // Ptah's bundled Codex is a runnable `codex`; its first run signs in.
        { allowBundledCodex: true },
      );
    } catch (error: unknown) {
      // degradation-audit: reported - logged; an unfinished probe cannot
      // name a binary, so the guide keeps the manual steps visible.
      if (!(error instanceof CliProbeIncompleteError)) throw error;
      this.deps.logger.warn(`[cli-setup] sign-in ${providerId} probe incomplete`, error);
      installed = null;
    }
    if (!installed?.path) {
      this.deps.logger.info(`[cli-setup] sign-in ${providerId} not-installed`);
      return { ok: false, reason: 'not-installed' };
    }

    const paths = this.platform === 'win32' ? path.win32 : path.posix;
    // A bare name that does not resolve stays bare: the launch rejects it
    // and the run ends as launch-failed below.
    const program = paths.isAbsolute(installed.path)
      ? installed.path
      : ((await this.resolveOnPath(installed.path)) ?? installed.path);

    let result: Awaited<ReturnType<typeof spawnProgramInTerminal>>;
    try {
      result = await this.launch(
        this.deps.spawner,
        program,
        this.homeDir,
        this.platform,
      );
    } catch (error: unknown) {
      // degradation-audit: reported — a launch that throws (a relative path
      // from a detection source) is a failed launch; the guide keeps the
      // manual steps visible.
      this.deps.logger.warn(
        `[cli-setup] sign-in ${providerId} launch threw`,
        error instanceof Error ? error : new Error(String(error)),
      );
      return { ok: false, reason: 'launch-failed' };
    }
    this.deps.logger.info(`[cli-setup] sign-in ${providerId} ${result}`);
    return result === 'launched' ? { ok: true } : { ok: false, reason: result };
  }
}
