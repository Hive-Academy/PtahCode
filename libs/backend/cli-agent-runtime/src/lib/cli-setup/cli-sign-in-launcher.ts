/**
 * Opens a real terminal window running the provider's CLI for "Sign in"
 * (TASK_2026_2421, implementation-plan §5).
 *
 * The program is the absolute path a fresh detection reports — never a
 * renderer string — and it starts with no arguments: each CLI's first run
 * leads the user through its own sign-in. Ptah never reads the window's
 * input or output; the renderer polls the sign-in status instead.
 */
import { homedir } from 'node:os';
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
import {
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
}

export class CliSignInLauncher {
  private readonly platform: NodeJS.Platform;
  private readonly homeDir: string;
  private readonly launch: typeof spawnProgramInTerminal;

  constructor(private readonly deps: CliSignInLauncherDeps) {
    this.platform = deps.platform ?? process.platform;
    this.homeDir = deps.homeDir ?? homedir();
    this.launch = deps.launch ?? spawnProgramInTerminal;
  }

  async open(providerId: CliSetupProviderId): Promise<CliSignInOpenResult> {
    const installed = await findInstalledCli(
      this.deps.detection,
      cliSetupEntry(providerId),
      'fresh',
      // Ptah's bundled Codex is a runnable `codex`; its first run signs in.
      { allowBundledCodex: true },
    );
    if (!installed?.path) {
      this.deps.logger.info(`[cli-setup] sign-in ${providerId} not-installed`);
      return { ok: false, reason: 'not-installed' };
    }

    let result: Awaited<ReturnType<typeof spawnProgramInTerminal>>;
    try {
      result = await this.launch(
        this.deps.spawner,
        installed.path,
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
