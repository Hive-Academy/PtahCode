import {
  copilotAcpProfile,
  createAcpSession,
  type AcpTransportFactory,
  type AcpVendorProfile,
} from '@ptah-extension/acp-runtime';
import {
  ProcessTerminationError,
  type IProcessSpawner,
} from '@ptah-extension/platform-core';
import type { CliDetectionResult } from '@ptah-extension/shared';
import { desktopApprovalGuard, type Logger } from '@ptah-extension/vscode-core';
import { validateLaneSpawnPolicy } from '../lane-spawn-policy';
import {
  bestMessagingCapability,
  type CliAdapter,
  type CliAdapterManifest,
  type CliCommandOptions,
  type CliModelInfo,
  type SdkHandle,
  type StoppedLaneCatalog,
} from './cli-adapter.interface';
import {
  probeCliVersionDetailed,
  resolveCliPath,
  stripAnsiCodes,
} from './cli-adapter.utils';
import {
  laneAcpBaseEnv,
  laneAcpCommandPreparer,
} from './provider-session/lane-acp-spawn';
import {
  acpLaneManifestSections,
  createProviderSessionLaneHandle,
  launchCheckedSpawner,
} from './provider-session/provider-session-lane-handle';

const NOT_INSTALLED =
  'The Copilot CLI is not on PATH. Install it with npm install -g @github/copilot or configure its executable path.';
const NO_INTERACTIVE_PROMPTS =
  'Copilot lanes use the configured lane permission policy.';

const copilotLaneProfile: AcpVendorProfile = {
  ...copilotAcpProfile,
  grantsWithoutAutoApprove: ({ toolCall }, { permission }) =>
    (permission === 'plan' || permission === 'auto-edit') &&
    (toolCall?.kind === 'read' ||
      (permission === 'auto-edit' && toolCall?.kind === 'edit')),
};

export class CopilotCliAdapter implements CliAdapter {
  readonly name = 'copilot' as const;
  readonly displayName = 'Copilot CLI';
  readonly roleChannel = 'task-prompt' as const;
  readonly supportsMcp = true;

  constructor(
    private readonly spawner?: IProcessSpawner,
    private readonly logger?: Logger,
    private readonly transportFactory?: AcpTransportFactory,
  ) {}

  async detect(): Promise<CliDetectionResult> {
    const messagingMode = bestMessagingCapability(this.capabilities());
    const unavailable = { cli: this.name, installed: false, messagingMode };
    try {
      const path = await resolveCliPath(this.name);
      if (!path) return unavailable;
      const { version, exitCode } = await probeCliVersionDetailed(
        path,
        undefined,
        undefined,
        this.spawner,
        true,
        this.logger &&
          ((error) =>
            this.logger?.warn(
              '[CopilotCliAdapter] version process termination failed',
              {
                error: error instanceof Error ? error.message : String(error),
              },
            )),
      );
      if (exitCode === 127) return unavailable;
      return { cli: this.name, installed: true, path, version, messagingMode };
    } catch (error: unknown) {
      if (error instanceof ProcessTerminationError) throw error;
      this.logger?.debug('[CopilotCliAdapter] detection failed', {
        errorName: error instanceof Error ? error.name : typeof error,
      });
      return unavailable;
    }
  }

  capabilities(): CliAdapterManifest {
    return {
      ...acpLaneManifestSections(copilotLaneProfile, NO_INTERACTIVE_PROMPTS),
      roleChannel: this.roleChannel,
      messaging: {
        steer: {
          state: 'unsupported',
          reason: 'ACP messages begin the next turn.',
        },
        interrupt: {
          state: 'unsupported',
          reason: 'Cancelling a turn retires the Copilot process.',
        },
        continuation: { state: 'supported' },
        resume: { state: 'supported' },
      },
      permissionModes: {
        plan: {
          state: 'supported',
          nativeMode: 'ACP read approvals',
          networkModes: ['allow'],
        },
        ask: {
          state: 'unsupported',
          reason: NO_INTERACTIVE_PROMPTS,
          networkModes: [],
        },
        'auto-edit': {
          state: 'supported',
          nativeMode: 'ACP read and edit approvals',
          networkModes: ['allow'],
        },
        yolo: {
          state: 'supported',
          nativeMode: 'ACP tool approvals',
          networkModes: ['allow'],
        },
      },
      networkModes: {
        allow: { state: 'supported' },
        deny: {
          state: 'unsupported',
          reason: 'No verified ACP network sandbox exists.',
        },
      },
      limitReader: {
        state: 'no-reliable-source',
        reason: 'Copilot ACP has no pre-session plan-limit reader.',
      },
      mcp: { state: 'supported' },
    };
  }

  parseOutput(raw: string): string {
    return stripAnsiCodes(raw);
  }

  async listModels(): Promise<CliModelInfo[]> {
    return (await this.stoppedLaneCatalog()).models;
  }

  async stoppedLaneCatalog(
    workingDirectory = process.cwd(),
  ): Promise<StoppedLaneCatalog> {
    const command = await this.resolveBinary();
    const lifetime = new AbortController();
    let failure: string | undefined;
    const session = createAcpSession({
      profile: copilotAcpProfile,
      options: { workingDirectory, mcp: [] },
      command,
      baseEnv: laneAcpBaseEnv(),
      prepareCommand: laneAcpCommandPreparer,
      // The catalog starts an agent process of its own: it is refused while a
      // desktop grant is active, like a lane spawn. A cached list stays served.
      // Without a spawner the transport cannot start a child at all.
      spawner:
        this.spawner &&
        launchCheckedSpawner(this.spawner, () =>
          desktopApprovalGuard.assertAtLaunch('ptah_agent_spawn'),
        ),
      transportFactory: this.transportFactory,
      logger: this.logger,
      signal: lifetime.signal,
      onEvent: (event) => {
        if (event.type === 'error') failure ??= event.error.message;
      },
    });
    try {
      const start = await session.start();
      if (!start.ok)
        throw new Error(failure ?? 'Copilot could not open an ACP session.');
      const { efforts } = session.getReportedState();
      return {
        models: session
          .getModels()
          .map((model) => ({ ...model, name: model.name ?? model.id })),
        efforts: efforts.provenance === 'unknown' ? [] : efforts.supported,
      };
    } finally {
      lifetime.abort();
    }
  }

  async runSdk(options: CliCommandOptions): Promise<SdkHandle> {
    validateLaneSpawnPolicy(this.name, this.capabilities(), options);
    return createProviderSessionLaneHandle({
      profile: copilotLaneProfile,
      options: { ...options, autoApprove: options.permission === 'yolo' },
      command: await this.resolveBinary(options.binaryPath),
      spawner: this.spawner,
      transportFactory: this.transportFactory,
      logger: this.logger,
    });
  }

  private async resolveBinary(override?: string): Promise<string> {
    const command = override || (await resolveCliPath(this.name));
    if (!command) throw new Error(NOT_INSTALLED);
    return command;
  }
}
