import {
  ANTHROPIC_DIRECT_PROVIDER_ID,
  BACKGROUND_ROLE_CELLS,
  BACKGROUND_ROLE_MATRIX,
  PROVIDER_SESSION_PROVIDER_IDS,
  decideBackgroundAdmission,
  decideRoleAdmission,
  getBackgroundRoleCell,
  getCustomProviderEntries,
  isCustomProviderId,
  providerRuntimeFor,
  toBackgroundMatrixProviderId,
  type BackgroundAdmissionDecision,
  type BackgroundEligibilityCell,
  type BackgroundEligibilityResult,
  type BackgroundHostFacts,
  type BackgroundRole,
  type BackgroundRoleAdmissionDecision,
  type BackgroundRoleCell,
  type BackgroundRoleMatrix,
  type InheritedBackgroundTarget,
  type MatrixCell,
  type NormalizedProviderFacts,
} from '@ptah-extension/shared';
import type { Logger } from '@ptah-extension/vscode-core';
import type { IBackgroundTargetResolver } from '../auth/background-target-resolver.port';
import type { BackgroundRunTarget, IBackgroundNativeRunnerRegistry } from './background-run.types';

export interface BackgroundProviderFactsInput {
  readonly connection: NormalizedProviderFacts['connection'];
  readonly authenticated: boolean;
  readonly authenticationCheckedOnOpen?: boolean;
  /** True only if Kimi's freshness check actually returned true. */
  readonly freshnessConfirmed?: boolean;
  readonly stale: boolean;
}

/** Reads safe host status metadata without opening or refreshing a session. */
export interface BackgroundEligibilityFactsPort {
  /** A host without a facts binding returns undefined. */
  readProviderFacts(
    providerIds: readonly string[],
    workspaceRoot?: string,
    signal?: AbortSignal,
  ): Promise<ReadonlyMap<string, BackgroundProviderFactsInput>> | undefined;
}

/** Reads the target resolver's workspace selection without initializing auth or a runtime. */
export interface BackgroundEligibilityTargetPort {
  resolveInheritedTarget(
    ...args: Parameters<IBackgroundTargetResolver['resolveWorkspaceTarget']>
  ): Promise<(Pick<BackgroundRunTarget, 'providerId' | 'model' | 'modelSource'> & Pick<InheritedBackgroundTarget, 'rejectedModel'>) | null>;
}

export interface BackgroundEligibilityDecisionOptions {
  readonly isSavedPin?: boolean;
  readonly workspaceRoot?: string;
  readonly signal?: AbortSignal;
}

const ROLE_CELLS = Object.values(BACKGROUND_ROLE_CELLS).flat();
const PROVIDER_SESSION_IDS = new Set<string>(PROVIDER_SESSION_PROVIDER_IDS);
const SDK_HOST: BackgroundHostFacts = { runner: 'present', availability: 'available' };
const ABSENT_HOST: BackgroundHostFacts = { runner: 'absent', availability: 'not-admitted' };
const SDK_FACTS_WITHOUT_BINDING: BackgroundProviderFactsInput = {
  connection: 'connected',
  authenticated: false,
  authenticationCheckedOnOpen: true,
  stale: false,
};

function eligibilityRuntimeFor(providerId: string) {
  // Reserved ACP ids still report host availability while their cells are deferred.
  return PROVIDER_SESSION_IDS.has(providerId) ? 'provider-session' : providerRuntimeFor(providerId);
}

function normalizeFacts(
  providerId: string,
  input: BackgroundProviderFactsInput | undefined,
): NormalizedProviderFacts {
  if (!input) return { connection: 'disconnected', auth: 'signed-out', stale: false };

  let auth: NormalizedProviderFacts['auth'] = 'signed-out';
  if (input.authenticated) {
    auth = providerId === 'kimi-cli' && input.freshnessConfirmed !== true
      ? 'checked-on-open'
      : 'authenticated';
  } else if (input.authenticationCheckedOnOpen) {
    auth = 'checked-on-open';
  }
  return { connection: input.connection, auth, stale: input.stale };
}

export class BackgroundEligibilityService {
  constructor(
    private readonly registry: Pick<IBackgroundNativeRunnerRegistry, 'get'>,
    private readonly providerFacts: BackgroundEligibilityFactsPort,
    private readonly targetResolver: BackgroundEligibilityTargetPort,
    private readonly matrix: BackgroundRoleMatrix = BACKGROUND_ROLE_MATRIX,
    private readonly logger?: Pick<Logger, 'debug'>,
  ) {}

  async decideCell(
    role: BackgroundRoleCell,
    providerId: string,
    { isSavedPin = false, workspaceRoot, signal }: BackgroundEligibilityDecisionOptions = {},
  ): Promise<BackgroundAdmissionDecision> {
    const inputs = await this.readFacts([providerId], workspaceRoot, signal);
    return decideBackgroundAdmission({
      role,
      providerId,
      cell: this.cellFor(role, providerId),
      host: this.hostFor(providerId),
      facts: normalizeFacts(providerId, inputs?.get(providerId)),
      isSavedPin,
    });
  }

  async decideRole(
    role: BackgroundRole,
    providerId: string,
    { isSavedPin = false, workspaceRoot, signal }: BackgroundEligibilityDecisionOptions = {},
  ): Promise<BackgroundRoleAdmissionDecision> {
    const inputs = await this.readFacts([providerId], workspaceRoot, signal);
    const facts = normalizeFacts(providerId, inputs?.get(providerId));
    const host = this.hostFor(providerId);
    const roleCells = BACKGROUND_ROLE_CELLS[role];
    return decideRoleAdmission(
      role,
      providerId,
      Object.fromEntries(roleCells.map(cell => [cell, this.cellFor(cell, providerId)])),
      facts,
      Object.fromEntries(roleCells.map(cell => [cell, host])),
      isSavedPin,
    );
  }

  async getEligibility(workspaceRoot?: string, signal?: AbortSignal): Promise<BackgroundEligibilityResult> {
    const providerIds = [...new Set([
      ANTHROPIC_DIRECT_PROVIDER_ID,
      ...ROLE_CELLS.flatMap(cell => Object.keys(this.matrix[cell])),
      ...getCustomProviderEntries().map(entry => entry.id),
    ])];
    const [inputs, setup, curator, enhancement, intern, voiceRefiner] = await Promise.all([
      this.readFacts(providerIds, workspaceRoot, signal),
      this.inheritedTarget('setup', workspaceRoot, signal),
      this.inheritedTarget('memory-curator', workspaceRoot, signal),
      this.inheritedTarget('enhancement', workspaceRoot, signal),
      this.inheritedTarget('intern', workspaceRoot, signal),
      this.inheritedTarget('voice-refiner', workspaceRoot, signal),
    ]);
    const providers = providerIds.map(id => ({
      id,
      facts: normalizeFacts(id, inputs?.get(id)),
      host: this.hostFor(id),
    }));
    const entries = (role: BackgroundRoleCell): Record<string, BackgroundEligibilityCell> =>
      Object.fromEntries(providers.flatMap(({ id, host }) => {
        const cell = this.cellFor(role, id);
        return cell ? [[id, { cell, host }]] : [];
      }));

    return {
      cells: {
        'setup-tools': entries('setup-tools'),
        'setup-tools-off': entries('setup-tools-off'),
        'memory-curator': entries('memory-curator'),
        enhancement: entries('enhancement'),
        intern: entries('intern'),
        'voice-refiner': entries('voice-refiner'),
      },
      facts: Object.fromEntries(providers.map(({ id, facts }) => [id, facts])),
      roleCells: BACKGROUND_ROLE_CELLS,
      inherited: { setup, 'memory-curator': curator, enhancement, intern, 'voice-refiner': voiceRefiner },
    };
  }

  private cellFor(role: BackgroundRoleCell, providerId: string): MatrixCell | undefined {
    const cells = this.matrix[role];
    // Claude connections share a matrix cell but have separate credential evidence.
    const matrixId = toBackgroundMatrixProviderId(providerId);
    if (Object.prototype.hasOwnProperty.call(cells, matrixId)) return cells[matrixId];
    return isCustomProviderId(providerId) ? getBackgroundRoleCell(role, providerId) : undefined;
  }

  private hostFor(providerId: string): BackgroundHostFacts {
    const runtime = eligibilityRuntimeFor(providerId);
    if (runtime === 'claude-sdk') return SDK_HOST;

    const runner = this.registry.get(runtime);
    if (!runner) return ABSENT_HOST;
    try {
      return { runner: 'present', availability: runner.availability(providerId) };
    } catch {
      return { runner: 'present', availability: 'not-admitted' };
    }
  }

  private async readFacts(providerIds: readonly string[], workspaceRoot?: string, signal?: AbortSignal) {
    try {
      const inputs = this.providerFacts.readProviderFacts(providerIds, workspaceRoot, signal);
      if (inputs) return await inputs;

      const fallback = new Map<string, BackgroundProviderFactsInput>();
      for (const providerId of providerIds) {
        if (eligibilityRuntimeFor(providerId) === 'claude-sdk') {
          this.logger?.debug('Background facts adapter absent. SDK checks auth on open.', { providerId });
          fallback.set(providerId, SDK_FACTS_WITHOUT_BINDING);
        }
      }
      return fallback;
    } catch {
      // degradation-audit: reported - with no facts every provider is normalized to
      // the not-ready state, which the eligibility response shows per cell.
      return undefined;
    }
  }

  private async inheritedTarget(
    role: BackgroundRole,
    workspaceRoot?: string,
    signal?: AbortSignal,
  ): Promise<InheritedBackgroundTarget | null> {
    try {
      const target = await this.targetResolver.resolveInheritedTarget(role, workspaceRoot, signal);
      if (!target) return null;
      return {
        providerId: target.providerId,
        model: target.model || null,
        modelSource: target.modelSource === 'pinned' ? 'pin' : target.modelSource,
        ...(target.rejectedModel && { rejectedModel: target.rejectedModel }),
      };
    } catch {
      // degradation-audit: optional-capability - the inherited target is display data;
      // without it the response omits the inherited row and dispatch resolves again.
      return null;
    }
  }
}
