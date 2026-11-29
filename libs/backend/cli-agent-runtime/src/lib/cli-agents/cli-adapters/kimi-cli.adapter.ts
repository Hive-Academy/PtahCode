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
   * Permission modes are not advertised as native CLI flags: whether `kimi
   * acp` accepts an approval-bypass flag was never verified against a live
   * binary (see `kimi-acp-profile.ts`), so every mode — including yolo —
   * answers through the ACP `session/request_permission` round trip instead.
   */
  capabilities(): CliAdapterManifest {
    const unverified = (reason: string) => ({ state: 'unsupported' as const, reason, networkModes: [] });
    const reason = 'Kimi Code CLI exposes no verified native approval-bypass flag for `kimi acp`.';
    return {
      messaging: {
        steer: { state: 'unsupported', reason: 'ACP messages begin the next turn.' },
        interrupt: { state: 'supported' },
        continuation: { state: 'supported' },
        resume: { state: 'supported' },
      },
      roleChannel: this.roleChannel,
      permissionModes: {
        plan: unverified(reason),
        ask: unverified(reason),
        'auto-edit': unverified(reason),
        yolo: unverified(reason),
      },
      networkModes: {
        allow: { state: 'supported' },
        deny: { state: 'unsupported', reason: 'No verified ACP network sandbox exists.' },
      },
      limitReader: { state: 'no-reliable-source' },
      mcp: { state: 'supported' },
      ...acpLaneManifestSections(kimiAcpProfile, reason),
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
