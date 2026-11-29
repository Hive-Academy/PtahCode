/**
 * Kimi CLI Adapter (`kimi`) — Agent Client Protocol (TASK_2026_2350)
 *
 * Runs Moonshot AI's Kimi Code CLI as `kimi acp`: one long-lived ACP agent
 * process per lane, driven by the ACP runtime (`@ptah-extension/acp-runtime`)
 * through the provider-session lane handle (`createProviderSessionLaneHandle`).
 * Everything Kimi-specific lives in `kimiAcpProfile`.
 *
 * Credentials are Kimi's own (`kimi login`, run by the user in a terminal);
 * this adapter never reads `~/.kimi-code/credentials` — unlike `GrokCliAdapter.ensureTokensFresh`, which reads `~/.grok/auth.json`
 * for a presence check, this adapter has no `ensureTokensFresh` at all, so a
 * missing or expired login surfaces only through the ACP session's own
 * auth-required error, never through a Ptah-side credential-file read.
 */
import { homedir } from 'node:os';
import { join } from 'node:path';
import type { CliDetectionResult } from '@ptah-extension/shared';
import type { IProcessSpawner } from '@ptah-extension/platform-core';
import type { Logger } from '@ptah-extension/vscode-core';
import type {
  CliAdapterManifest,
  CliAdapter,
  CliCommandOptions,
  SdkHandle,
} from './cli-adapter.interface';
import { bestMessagingCapability } from './cli-adapter.interface';
import { validateLaneSpawnPolicy } from '../lane-spawn-policy';
import { probeCliVersion, resolveCliPath, stripAnsiCodes } from './cli-adapter.utils';
import { kimiAcpProfile } from '@ptah-extension/acp-runtime';
import {
  acpLaneManifestSections,
  acpProfileEfforts,
  createProviderSessionLaneHandle,
} from './provider-session/provider-session-lane-handle';

/** `<home>/.kimi-code/bin` — where the Kimi Code CLI installer puts `kimi`. */
function kimiHomeBinCandidates(platform: NodeJS.Platform): readonly string[] {
  const home = process.env['HOME'] || process.env['USERPROFILE'] || homedir();
  const binDir = join(home, '.kimi-code', 'bin');
  return platform === 'win32'
    ? [join(binDir, 'kimi.exe'), join(binDir, 'kimi.cmd')]
    : [join(binDir, 'kimi')];
}

export class KimiCliAdapter implements CliAdapter {
  readonly name = 'kimi' as const;
  readonly displayName = 'Kimi Code';
  readonly roleChannel = 'task-prompt' as const;
  /** The Ptah MCP server is attached per session through `session/new.mcpServers`. */
  readonly supportsMcp = true;

  /**
   * @param spawner - Off-thread process spawner from `CliDetectionService`
   *   (TASK_2026_367); without it each spawn runs `cross-spawn` inline.
   * @param logger - Receives the ACP runner's raw failure detail.
   */
  constructor(
    private readonly spawner?: IProcessSpawner,
    private readonly logger?: Logger,
  ) {}

  /**
   * `kimi` on PATH, else `~/.kimi-code/bin/kimi(.exe)` (the installer's own
   * default location, not always added to PATH by every shell). Neither
   * candidate reads or touches a credential file.
   */
  async detect(): Promise<CliDetectionResult> {
    const messagingMode = bestMessagingCapability(this.capabilities());
    try {
      const binaryPath = await this.resolveBinary();
      if (!binaryPath) {
        return { cli: 'kimi', installed: false, messagingMode };
      }
      const version = await probeCliVersion(
        binaryPath,
        undefined,
        undefined,
        this.spawner,
      );
      return {
        cli: 'kimi',
        installed: true,
        path: binaryPath,
        version,
        messagingMode,
      };
    } catch {
      return { cli: 'kimi', installed: false, messagingMode };
    }
  }

  private async resolveBinary(): Promise<string | undefined> {
    const onPath = await resolveCliPath('kimi');
    if (onPath) return onPath;
    const { existsSync } = await import('node:fs');
    for (const candidate of kimiHomeBinCandidates(process.platform)) {
      if (existsSync(candidate)) return candidate;
    }
    return undefined;
  }

  /**
   * Permission modes are not a native CLI flag: `kimi acp` takes no
   * approval-bypass argument (confirmed against `kimi acp --help`). A live
   * `session/new` capture instead showed `modes.availableModes` with ids
   * `default`, `plan`, `auto`, `yolo` (also mirrored as the `mode`
   * `configOptions` entry), the standard ACP session-mode mechanism the
   * runtime already drives generically (`createAcpSession`'s `setMode`,
   * `session/set_mode`). `plan`/`auto-edit`/`yolo` map 1:1 to Kimi's
   * `plan`/`auto`/`yolo` ids. `ask` stays unsupported for the same reason
   * `antigravityAcpProfile` keeps it unsupported: a lane has no approval
   * route, so Kimi's `default` mode ("manual approvals") would send
   * `session/request_permission` calls nothing ever answers.
   */
  capabilities(): CliAdapterManifest {
    const promptReason =
      'A lane has no approval route; mid-turn approvals and questions are unsupported.';
    return {
      messaging: {
        steer: { state: 'unsupported', reason: 'ACP messages begin the next turn.' },
        interrupt: { state: 'supported' },
        continuation: { state: 'supported' },
        resume: { state: 'supported' },
      },
      roleChannel: this.roleChannel,
      permissionModes: {
        plan: { state: 'supported', nativeMode: 'ACP mode plan', networkModes: ['allow'] },
        ask: {
          state: 'unsupported',
          reason: 'A lane has no approval route; tool approvals are decided headlessly.',
          networkModes: [],
        },
        'auto-edit': { state: 'supported', nativeMode: 'ACP mode auto', networkModes: ['allow'] },
        yolo: { state: 'supported', nativeMode: 'ACP mode yolo', networkModes: ['allow'] },
      },
      networkModes: {
        allow: { state: 'supported' },
        deny: { state: 'unsupported', reason: 'No verified ACP network sandbox exists.' },
      },
      limitReader: { state: 'no-reliable-source' },
      mcp: { state: 'supported' },
      ...acpLaneManifestSections(kimiAcpProfile, promptReason),
    };
  }

  parseOutput(raw: string): string {
    return stripAnsiCodes(raw);
  }

  /** The levels a live Kimi lane serves for `model` (the profile mapping); no lane needed. */
  laneEfforts(model?: string): readonly string[] {
    return acpProfileEfforts(kimiAcpProfile, model);
  }

  /**
   * Spawn `kimi acp` and return its ACP session handle at once; the
   * handshake and the first prompt run inside `done`.
   */
  async runSdk(options: CliCommandOptions): Promise<SdkHandle> {
    validateLaneSpawnPolicy(this.name, this.capabilities(), options);
    return createProviderSessionLaneHandle({
      profile: kimiAcpProfile,
      options,
      command: options.binaryPath ?? 'kimi',
      spawner: this.spawner,
      logger: this.logger,
    });
  }
}
