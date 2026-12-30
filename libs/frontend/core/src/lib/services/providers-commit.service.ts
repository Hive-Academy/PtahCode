import { Injectable, Injector, computed, inject, signal } from '@angular/core';
import type {
  BackgroundAdmissionCause,
  BackgroundRoleCell,
  ConfigGetScopesResult,
  ModelPair,
  RpcMethodName,
  RpcMethodParams,
  RpcMethodResult,
  RpcUserErrorCode,
  SetupPairState,
  WizardSetSetupModelResult,
} from '@ptah-extension/shared';
import { ClaudeRpcService, type RpcResult } from './claude-rpc.service';
import { connectionDisplayName } from '@ptah-extension/shared';
import { EffortStateService } from './effort-state.service';
import { ModelStateService } from './model-state.service';
import {
  requireRpcData,
  RemoteSettingsRefused,
} from './providers-settings-sections';
import type {
  ProvidersEditContext,
  ProvidersSettingsCommit,
  ProvidersSettingsPatch,
  ProvidersSettingsSection,
  ProvidersSetupUndoEntry,
  SaveOperation,
  SaveOutcome,
} from './providers-settings.types';
import {
  PROVIDERS_ENHANCEMENT_KEYS,
  PROVIDERS_INTERN_KEYS,
  PROVIDERS_VOICE_REFINER_KEYS,
} from './providers-settings.types';
import { WorkspaceScopeService } from './workspace-scope.service';

const MODEL_TIERS = ['sonnet', 'opus', 'haiku'] as const;
export type ProvidersModelTier = (typeof MODEL_TIERS)[number];

/** Read-back equality: arrays match element by element, in order; everything else strictly. */
function sameSetting(stored: unknown, requested: unknown): boolean {
  if (Array.isArray(requested))
    return (
      Array.isArray(stored) &&
      stored.length === requested.length &&
      requested.every((value, index) => stored[index] === value)
    );
  return stored === requested;
}

export interface BackgroundSaveRejection {
  readonly code: RpcUserErrorCode;
  readonly message?: string;
  readonly cause?: BackgroundAdmissionCause;
  readonly blockingCell?: BackgroundRoleCell;
}

export interface ProvidersCommitState extends ProvidersSettingsCommit {
  readonly rejections?: readonly (BackgroundSaveRejection & {
    readonly fields: readonly string[];
  })[];
}

interface ProvidersCommitOperation extends SaveOperation {
  readonly requiresSavedField?: string;
}

function backgroundSaveRejection(
  code: RpcUserErrorCode,
  result: RpcResult<unknown>,
): BackgroundSaveRejection {
  const { cause, blockingCell } = result;
  return {
    code,
    ...(cause !== undefined ? { cause } : {}),
    ...(blockingCell !== undefined ? { blockingCell } : {}),
  };
}

class BackgroundWriteRefused extends Error {
  constructor(readonly rejection: BackgroundSaveRejection) {
    super('The background provider save was refused.');
  }
}

const EMPTY_COMMIT: ProvidersCommitState = {
  status: 'idle',
  saved: [],
  unsaved: [],
  unconfirmed: [],
  refreshFailed: false,
  message: null,
};

function sameSetupPair(a: ModelPair | null, b: ModelPair | null): boolean {
  return (
    a === b ||
    (a !== null &&
      b !== null &&
      a.provider === b.provider &&
      a.model === b.model)
  );
}

function sameSetupState(a: SetupPairState, b: SetupPairState): boolean {
  switch (a.kind) {
    case 'set':
      return b.kind === 'set' && sameSetupPair(a.pair, b.pair);
    case 'unset':
      return b.kind === 'unset' && sameSetupPair(a.effective, b.effective);
    case 'invalid':
    case 'unavailable':
      return (
        b.kind === a.kind &&
        a.source === b.source &&
        a.provider === b.provider &&
        a.model === b.model &&
        a.cause === b.cause &&
        (a.cause !== 'cooling-down' ||
          (b.cause === 'cooling-down' && a.retryAfterMs === b.retryAfterMs))
      );
  }
}

/**
 * What a commit needs from the page state that owns the sections. Called in this order:
 * `refreshScopes` before any write, `scopes` whenever the edit context is checked, `refresh`
 * after the writes, then `sectionsReady` to report a failed post-save refresh.
 */
export interface ProvidersCommitHooks {
  refreshScopes(): Promise<void>;
  refresh(): Promise<void>;
  scopes(): ProvidersSettingsSection<ConfigGetScopesResult>;
  /** Every section the page renders read back `ready` after the post-save refresh. */
  sectionsReady(): boolean;
}

export interface ProvidersSetupCommitState {
  readonly status: 'idle' | 'saving' | 'saved' | 'invalid' | 'failed';
  readonly message: string | null;
  readonly rejection?: BackgroundSaveRejection;
}

type ApplySetupReceipt = (receipt: WizardSetSetupModelResult) => void;

/**
 * Owns the Providers settings commit pipeline and its feedback (`commit()`): one save at a time,
 * staged writes (552), read-back that can never promote a failed write (D15), and refusal of a
 * save while another is in flight (D3). Commands never retain credentials; only field names
 * enter the feedback.
 */
@Injectable({ providedIn: 'root' })
export class ProvidersCommitService {
  private readonly rpc = inject(ClaudeRpcService);
  private readonly workspace = inject(WorkspaceScopeService);
  /** Resolves the model and effort state only when a write needs it: both load on construction. */
  private readonly injector = inject(Injector);
  private readonly commitState = signal<ProvidersCommitState>(EMPTY_COMMIT);
  readonly commit = this.commitState.asReadonly();
  private readonly setupReceiptState = signal<WizardSetSetupModelResult | null>(
    null,
  );
  private readonly setupUndoState = signal<ProvidersSetupUndoEntry | null>(
    null,
  );
  private readonly setupCommitState = signal<ProvidersSetupCommitState>({
    status: 'idle',
    message: null,
  });
  private readonly setupWrites = signal(0);
  private setupRequest = 0;
  private latestSetupCommitSeq = 0;
  readonly setupReceipt = this.setupReceiptState.asReadonly();
  readonly setupUndoEntry = this.setupUndoState.asReadonly();
  readonly setupCommit = computed<ProvidersSetupCommitState>(() =>
    this.setupWrites() > 0
      ? { status: 'saving', message: null }
      : this.setupCommitState(),
  );

  get setupCommitSeq(): number {
    return this.latestSetupCommitSeq;
  }

  syncSetupBaseline(
    state: SetupPairState,
    undoBaseline: ModelPair | null,
  ): void {
    const receipt = this.setupReceipt();
    if (
      this.setupWrites() > 0 ||
      !receipt ||
      (sameSetupPair(receipt.committed, undoBaseline) &&
        sameSetupState(receipt.state, state))
    )
      return;

    // The next save takes its prior pair from the loaded row after an external change.
    this.setupReceiptState.set(null);
    this.setupUndoState.set(null);
    this.setupCommitState.set({ status: 'idle', message: null });
  }

  clearSetupDraftFeedback(): void {
    const status = this.setupCommit().status;
    if (status === 'invalid' || status === 'failed') {
      this.setupCommitState.set({ status: 'idle', message: null });
    }
  }

  commitSetupPair(
    pair: ModelPair | null,
    loadedPair: ModelPair | null,
    applyReceipt: ApplySetupReceipt,
  ): Promise<boolean> {
    const previousReceipt = this.setupReceipt();
    const priorPair = previousReceipt ? previousReceipt.committed : loadedPair;
    return this.writeSetupPair(pair, priorPair, applyReceipt, false);
  }

  undoSetupPair(applyReceipt: ApplySetupReceipt): Promise<boolean> {
    const undo = this.setupUndoEntry();
    if (!undo) return Promise.resolve(false);
    return this.writeSetupPair(
      undo.targetPair,
      undo.committedReceipt,
      applyReceipt,
      true,
    );
  }

  private async writeSetupPair(
    pair: ModelPair | null,
    priorPair: ModelPair | null,
    applyReceipt: ApplySetupReceipt,
    undo: boolean,
  ): Promise<boolean> {
    const request = ++this.setupRequest;
    const reportFailure = (state: ProvidersSetupCommitState): false => {
      if (request === this.setupRequest) {
        this.setupCommitState.set(state);
      }
      return false;
    };
    const failed: ProvidersSetupCommitState = {
      status: 'failed',
      message: undo
        ? 'Could not confirm Undo for the Setup model.'
        : 'Could not confirm the Setup model save.',
    };

    let result: RpcResult<RpcMethodResult<'wizard:set-setup-model'>>;
    this.setupWrites.update((count) => count + 1);
    try {
      result = await this.rpc.call('wizard:set-setup-model', {
        provider: pair?.provider ?? '',
        model: pair?.model ?? '',
      });
    } catch {
      return reportFailure(failed);
    } finally {
      this.setupWrites.update((count) => count - 1);
    }
    if (!result.isSuccess()) {
      if (result.errorCode === 'REMOTE_FORBIDDEN')
        throw new RemoteSettingsRefused(
          result.error ?? 'Change this setting on the desktop.',
        );
      const code = result.errorCode;
      if (
        code !== 'SETUP_MODEL_INVALID' &&
        code !== 'AUTH_REQUIRED' &&
        code !== 'MODEL_NOT_AVAILABLE'
      ) {
        return reportFailure(failed);
      }
      return reportFailure({
        status: 'invalid',
        message: 'Choose an available provider and model for Setup.',
        rejection: backgroundSaveRejection(code, result),
      });
    }

    const receipt = result.data;
    if (receipt.commitSeq < this.latestSetupCommitSeq) return false;
    const { committed, commitSeq } = receipt;
    this.latestSetupCommitSeq = commitSeq;
    this.setupReceiptState.set(receipt);
    this.setupUndoState.set(
      undo
        ? null
        : { targetPair: priorPair, committedReceipt: committed, commitSeq },
    );
    applyReceipt(receipt);

    if (undo && !sameSetupPair(committed, pair)) {
      this.setupCommitState.set(failed);
      return false;
    }
    const effectivePair =
      receipt.state.kind === 'set' ? receipt.state.pair : null;
    this.setupCommitState.set({
      status: 'saved',
      message: effectivePair
        ? `Saved ${effectivePair.model} from ${connectionDisplayName(effectivePair.provider) ?? effectivePair.provider} for Setup.`
        : committed
          ? 'Saved the Setup model selection.'
          : 'Setup now uses the workspace model.',
    });
    return true;
  }

  /** Reports a save refused before any write, naming the fields that were not saved. */
  block(unsaved: readonly string[], message: string): void {
    this.commitState.set({
      ...EMPTY_COMMIT,
      status: 'blocked',
      unsaved,
      message,
    });
  }

  /** One save operation per field of the patch, in a fixed order. The patch is copied, never retained beyond its writes. */
  operations(patch: ProvidersSettingsPatch): ProvidersCommitOperation[] {
    const operations: ProvidersCommitOperation[] = [];
    if (patch.auth) {
      const params = { ...patch.auth };
      operations.push({
        fields: Object.entries(params)
          .filter(([key, value]) => key !== 'applyTo' && value !== undefined)
          .map(([key]) => key),
        write: async () =>
          (await this.require('auth:saveSettings', params)).success,
      });
    }
    if (patch.model) {
      const params = { ...patch.model };
      operations.push({
        fields: ['Main agent model'],
        write: async () => {
          await this.require('config:model-switch', params);
          // A provider change in the same save re-syncs the model list on
          // the auth read, which can land before this write. Re-read so the
          // open session sends with the model just saved. Not awaited: the
          // save must not wait for a list read (it never rejects).
          void this.injector
            .get(ModelStateService)
            .refreshModels({ fresh: true });
          return true;
        },
        readBack: async () =>
          (await this.require('config:model-get', {})).model ===
          (params.model || 'default'),
      });
    }
    if (patch.effort) {
      const params = { ...patch.effort };
      operations.push({
        fields: ['Main agent reasoning effort'],
        write: async () => {
          await this.require('config:effort-set', params);
          void this.injector.get(EffortStateService).refreshEffort();
          return true;
        },
        readBack: async () =>
          (await this.require('config:effort-get', {})).effort ===
          params.effort,
      });
    }
    for (const field of ['curatorProvider', 'curatorModel'] as const) {
      const value = patch.memory?.[field];
      if (value !== undefined)
        operations.push({
          fields: [`memory.${field}`],
          requiresSavedField:
            field === 'curatorModel' &&
            patch.memory?.curatorProvider !== undefined
              ? 'memory.curatorProvider'
              : undefined,
          write: async () => {
            const params = { triggers: { [field]: value } };
            if (field === 'curatorProvider') {
              await this.requireBackgroundSave('memory:setTriggers', params);
            } else {
              await this.require('memory:setTriggers', params);
            }
            return true;
          },
          readBack: async () =>
            (await this.require('memory:getTriggers', {})).triggers[field] ===
            value,
        });
    }
    for (const field of ['provider', 'model', 'timeoutMs'] as const) {
      const requested = patch.enhancement?.[field];
      if (requested === undefined) continue;
      const value =
        field === 'model' && typeof requested === 'string'
          ? requested.trim() || 'inherit'
          : requested;
      const key = PROVIDERS_ENHANCEMENT_KEYS[field];
      operations.push({
        fields: [key],
        requiresSavedField:
          field === 'model' && patch.enhancement?.provider !== undefined
            ? PROVIDERS_ENHANCEMENT_KEYS.provider
            : undefined,
        write: async () =>
          (field === 'provider'
            ? await this.requireBackgroundSave('settings:set', { key, value })
            : await this.require('settings:set', { key, value })
          ).success,
        readBack: async () => {
          const stored = await this.require('settings:get', { key });
          return stored.success && stored.value === value;
        },
      });
    }
    // Intern and Voice refiner store an empty model as '' (no 'inherit' sentinel).
    for (const [section, keys] of [
      [patch.intern, PROVIDERS_INTERN_KEYS],
      [patch.voiceRefiner, PROVIDERS_VOICE_REFINER_KEYS],
    ] as const) {
      for (const field of ['provider', 'model'] as const) {
        const requested = section?.[field];
        if (requested === undefined) continue;
        const value = requested.trim();
        const key = keys[field];
        operations.push({
          fields: [key],
          requiresSavedField:
            field === 'model' && section?.provider !== undefined
              ? keys.provider
              : undefined,
          write: async () =>
            (field === 'provider'
              ? await this.requireBackgroundSave('settings:set', { key, value })
              : await this.require('settings:set', { key, value })
            ).success,
          readBack: async () => {
            const stored = await this.require('settings:get', { key });
            return stored.success && stored.value === value;
          },
        });
      }
    }
    for (const field of [
      'codexModel',
      'copilotModel',
      'cursorModel',
      'antigravityModel',
      'grokModel',
      'opencodeModel',
      'piModel',
      'claudeModel',
      'codexReasoningEffort',
      'copilotReasoningEffort',
      'grokReasoningEffort',
      'antigravityReasoningEffort',
      'piReasoningEffort',
      'claudeReasoningEffort',
      'disabledClis',
      'preferredAgentOrder',
      'maxConcurrentAgents',
      'subagentPromptCacheTtl',
    ] as const) {
      const value = patch.orchestration?.[field];
      if (value !== undefined)
        operations.push({
          fields: [`agentOrchestration.${field}`],
          write: async () =>
            (await this.require('agent:setConfig', { [field]: value })).success,
          readBack: async () =>
            sameSetting(
              (await this.require('agent:getConfig', undefined))[field],
              value,
            ),
        });
    }
    for (const tier of patch.tiers ?? []) {
      const params = { ...tier };
      operations.push({
        fields: [
          `provider.${params.providerId ?? 'active'}.modelTier.${params.tier}`,
        ],
        write: async () =>
          (await this.require('provider:setModelTier', params)).success,
        readBack: async () =>
          (
            await this.require('provider:getModelTiers', {
              providerId: params.providerId,
              scope: params.scope,
            })
          )[params.tier] === params.modelId,
      });
    }
    for (const command of patch.cli ?? []) {
      const key = `ptahCliAgents.${'id' in command.params ? command.params.id : 'new'}`;
      const fields =
        command.action === 'delete'
          ? [key]
          : Object.entries(command.params)
              .filter(([field, value]) => field !== 'id' && value !== undefined)
              .map(([field]) => `${key}.${field}`);
      operations.push({
        fields,
        write: async () => {
          switch (command.action) {
            case 'create':
              return (await this.require('ptahCli:create', command.params))
                .success;
            case 'update':
              return (await this.require('ptahCli:update', command.params))
                .success;
            case 'delete':
              return (await this.require('ptahCli:delete', command.params))
                .success;
          }
        },
      });
    }
    return operations;
  }

  /** Main-agent tier of one provider; an empty model clears the stored tier (provider default). */
  mainAgentTierOperation(
    providerId: string,
    tier: ProvidersModelTier,
    modelId: string,
  ): SaveOperation {
    const scope = 'mainAgent';
    return {
      fields: [`Main agent ${tier} model`],
      write: async () =>
        modelId
          ? (
              await this.require('provider:setModelTier', {
                providerId,
                tier,
                modelId,
                scope,
              })
            ).success
          : (
              await this.require('provider:clearModelTier', {
                providerId,
                tier,
                scope,
              })
            ).success,
      readBack: async () =>
        ((await this.require('provider:getModelTiers', { providerId, scope }))[
          tier
        ] ?? '') === modelId,
    };
  }

  /**
   * A Ptah CLI instance's own tier mapping (D5). `ptahCli:update` replaces the whole object, so
   * it always carries every set tier; a blank tier is omitted and falls back to the provider tier.
   */
  cliInstanceTiersOperation(
    id: string,
    tiers: Partial<Record<ProvidersModelTier, string>>,
  ): SaveOperation {
    const tierMappings: Partial<Record<ProvidersModelTier, string>> = {};
    for (const tier of MODEL_TIERS) {
      const model = tiers[tier]?.trim();
      if (model) tierMappings[tier] = model;
    }
    return {
      fields: [`ptahCliAgents.${id}.tierMappings`],
      write: async () =>
        (await this.require('ptahCli:update', { id, tierMappings })).success,
      readBack: async () => {
        const stored = await this.require('settings:get', {
          key: 'ptahCliAgents',
        });
        if (!stored.success || !Array.isArray(stored.value))
          throw new Error('CLI tiers unavailable');
        const agent: unknown = stored.value.find(
          (item: unknown) =>
            !!item &&
            typeof item === 'object' &&
            'id' in item &&
            item.id === id,
        );
        // A missing instance (deleted meanwhile, or a wrong id) is not saved, even for a clear-all.
        if (!agent || typeof agent !== 'object') return false;
        const saved: unknown =
          'tierMappings' in agent ? agent.tierMappings : undefined;
        return MODEL_TIERS.every((tier) => {
          const value: unknown =
            saved && typeof saved === 'object'
              ? (saved as Record<string, unknown>)[tier]
              : undefined;
          return (value ?? undefined) === tierMappings[tier];
        });
      },
    };
  }

  /**
   * Resolves `false` without touching `commit()` when another save is in flight: the caller must
   * tell the user the request was refused (D3). Otherwise resolves `true` once `commit()` describes
   * this request. `saved` only ever holds acknowledged writes whose read-back, if any, matched (D15).
   */
  async run(
    operations: readonly ProvidersCommitOperation[],
    context: ProvidersEditContext,
    hooks: ProvidersCommitHooks,
    allowed = () => true,
  ): Promise<boolean> {
    if (this.commit().status === 'saving') return false;
    this.commitState.set({ ...EMPTY_COMMIT, status: 'saving' });
    await hooks.refreshScopes();
    if (!this.contextMatches(context, hooks) || !allowed()) {
      this.commitState.set({
        ...EMPTY_COMMIT,
        status: 'blocked',
        unsaved: operations.flatMap((operation) => operation.fields),
        message:
          'Review the current workspace and supported save target before saving.',
      });
      return true;
    }
    const saved: string[] = [],
      unsaved: string[] = [],
      unconfirmed: string[] = [],
      conflicted: string[] = [];
    const rejections: NonNullable<
      ProvidersCommitState['rejections']
    >[number][] = [];
    let setupFailed = false,
      anyFailed = false;
    for (const operation of operations) {
      const skipped =
        operation.stage === 'activation'
          ? anyFailed
          : operation.stage !== undefined && setupFailed;
      const prerequisite = operation.requiresSavedField;
      const prerequisiteFailed =
        prerequisite !== undefined && !saved.includes(prerequisite);
      const result =
        skipped || prerequisiteFailed || !this.contextMatches(context, hooks)
          ? 'unsaved'
          : await this.settle(operation, context, hooks);
      const outcome = typeof result === 'string' ? result : 'unsaved';
      if (typeof result !== 'string') {
        rejections.push({ ...result, fields: operation.fields });
      }
      if (outcome === 'conflict') conflicted.push(...operation.fields);
      (outcome === 'saved'
        ? saved
        : outcome === 'unconfirmed'
          ? unconfirmed
          : unsaved
      ).push(...operation.fields);
      if (outcome !== 'saved') {
        anyFailed = true;
        if (operation.stage === 'setup') setupFailed = true;
      }
    }
    // Always refresh, even after rejection: host handlers can fail after a partial write.
    await hooks.refresh();
    if (!this.contextMatches(context, hooks)) {
      unconfirmed.push(...saved);
      saved.length = 0;
    }
    const refreshFailed = !hooks.sectionsReady();
    const status = unconfirmed.length
      ? 'unconfirmed'
      : unsaved.length
        ? saved.length
          ? 'partial'
          : 'failed'
        : 'saved';
    this.commitState.set({
      status,
      saved,
      unsaved,
      unconfirmed,
      refreshFailed,
      ...(rejections.length ? { rejections } : {}),
      message:
        [
          ...rejections.map((rejection) => rejection.message ?? ''),
          conflicted.length
            ? `Changed elsewhere since setup opened, not overwritten: ${conflicted.join(', ')}. Reopen setup to review the current value.`
            : '',
          refreshFailed
            ? 'Some settings could not be refreshed. Retry those sections.'
            : '',
        ]
          .filter(Boolean)
          .join(' ') || null,
    });
    return true;
  }

  /**
   * D15: a rejected write (`false`, `'conflict'`) is not saved and a thrown one is unconfirmed (it
   * may have written; never claim a rollback). Neither runs read-back, so read-back can never
   * promote a failed write to saved. Only an acknowledged write in the same context is read back.
   */
  private async settle(
    operation: SaveOperation,
    context: ProvidersEditContext,
    hooks: ProvidersCommitHooks,
  ): Promise<SaveOutcome | BackgroundSaveRejection> {
    let written: boolean | 'conflict';
    try {
      written = await operation.write();
    } catch (error: unknown) {
      // degradation-audit: reported - 'unconfirmed' makes the caller revert the
      // control and show a fixed alert (D15). RPC errors may contain credentials,
      // so only the typed safe remote refusal enters UI state.
      if (error instanceof RemoteSettingsRefused)
        return { code: error.code, message: error.message };
      if (error instanceof BackgroundWriteRefused) return error.rejection;
      void error;
      return 'unconfirmed';
    }
    // 'conflict': nothing was written; surface it instead of overwriting a newer value.
    if (written === 'conflict') return 'conflict';
    if (!written) return 'unsaved';
    if (!this.contextMatches(context, hooks)) return 'unconfirmed';
    if (!operation.readBack) return 'saved';
    try {
      const matches = await operation.readBack();
      if (!this.contextMatches(context, hooks)) return 'unconfirmed';
      return matches ? 'saved' : 'unsaved';
    } catch (error: unknown) {
      // degradation-audit: reported - a failed read-back is 'unconfirmed': the
      // caller reverts and shows a fixed alert instead of "Saved" (D15).
      void error;
      return 'unconfirmed';
    }
  }

  private async requireBackgroundSave<
    T extends 'memory:setTriggers' | 'settings:set',
  >(method: T, params: RpcMethodParams<T>): Promise<RpcMethodResult<T>> {
    const result = await this.rpc.call(method, params);
    if (result.isSuccess()) return result.data;
    if (result.errorCode === 'REMOTE_FORBIDDEN')
      throw new RemoteSettingsRefused(
        result.error ?? 'Change this setting on the desktop.',
      );
    const code = result.errorCode;
    if (code === 'AUTH_REQUIRED' || code === 'MODEL_NOT_AVAILABLE') {
      throw new BackgroundWriteRefused(backgroundSaveRejection(code, result));
    }
    throw new Error('Could not confirm the background provider save.');
  }

  /** The draft was reviewed in this workspace and the scope read it was reviewed against is current. */
  private contextMatches(
    context: ProvidersEditContext,
    hooks: ProvidersCommitHooks,
  ): boolean {
    const scopes = hooks.scopes();
    return (
      this.workspace.scopeKey() === context.scopeKey &&
      scopes.status === 'ready' &&
      scopes.data?.activePath === context.activePath
    );
  }

  private require<T extends RpcMethodName>(
    method: T,
    params: RpcMethodParams<T>,
  ): Promise<RpcMethodResult<T>> {
    return requireRpcData(this.rpc, method, params);
  }
}
