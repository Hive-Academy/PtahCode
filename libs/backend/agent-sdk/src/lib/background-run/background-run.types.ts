import type {
  BackgroundRole,
  ModelPair,
  OneShotBackgroundRole,
  ProviderTierScope,
  SessionRuntimeKind,
} from '@ptah-extension/shared';
import type { ModelDispatchRoute } from '../curator-llm-adapter/model-dispatch-provenance';
import type { OneShotAuthOverride } from '../helpers/sdk-query-runner.service';
import type { BackgroundRunOwner } from './background-run-owner';

export type {
  BackgroundRole,
  BackgroundRoleCell,
  LaneBackgroundRole,
  OneShotBackgroundRole,
} from '@ptah-extension/shared';

export type BackgroundToolPolicy = 'default' | 'none';
export type BackgroundPtahMcp = 'required' | 'optional' | 'off';

export type BackgroundRunEvent =
  | { readonly type: 'text-delta'; readonly text: string }
  | { readonly type: 'tool-start' | 'tool-end'; readonly name: string }
  | { readonly type: 'usage'; readonly inputTokens?: number; readonly outputTokens?: number };

interface BackgroundRunInput {
  /** `intern` is a lane role and cannot be dispatched as a one-shot. */
  readonly role: OneShotBackgroundRole;
  /** Empty selects the inherited provider. */
  readonly providerId: string;
  /** Empty selects the inherited or tier model. */
  readonly model: string;
  readonly scope: ProviderTierScope;
  readonly workspaceRoot: string;
  readonly cwd: string;
  readonly prompt: string;
  readonly systemPrompt?: string;
  readonly outputSchema?: Readonly<Record<string, unknown>>;
  readonly decode?: (value: unknown) => { ok: true; value: unknown } | { ok: false };
  readonly validateText?: (text: string) => { ok: true } | { ok: false };
  readonly maxCorrections: 0 | 1;
  readonly mcp?: { readonly running: boolean; readonly port?: number };
  readonly maxTurns: number;
  /** Deadline for acquisition, startup and prompts, including unreported tool activity. */
  readonly timeoutMs: number;
  /** Finite per-job ceiling on native tool events, including across corrections. */
  readonly maxToolEvents: number;
  readonly signal: AbortSignal;
  readonly lane?: string;
  /** The caller already asked the governor outside its queue slot; see `InternalQueryConfig.governorAdmitted`. */
  readonly governorAdmitted?: boolean;
  readonly dispatch?: ModelDispatchRoute;
  readonly onProviderSubmit?: (submitted: ModelPair) => void;
  readonly onEvent?: (event: BackgroundRunEvent) => void;
}

export type BackgroundRunRequest = BackgroundRunInput & (
  | { readonly toolPolicy: 'default'; readonly ptahMcp: BackgroundPtahMcp }
  | { readonly toolPolicy: 'none'; readonly ptahMcp: 'off' }
);

/** Resolved once and carried unchanged through dispatch. */
export interface BackgroundRunTarget {
  readonly runtime: SessionRuntimeKind;
  readonly providerId: string;
  readonly model: string;
  readonly modelSource: 'pinned' | 'tier' | 'workspace' | 'runtime-default';
  /** A requested model the catalogue did not offer, replaced by `model`. */
  readonly rejectedModel?: string;
  readonly authSource: 'pinned' | 'inherited-workspace' | 'inherited-active' | 'fallback-active';
  readonly scope: ProviderTierScope;
  /** SDK dispatch only. */
  readonly auth?: Readonly<OneShotAuthOverride> | null;
  /** Recheck a pinned ambient SDK provider immediately before query submission. */
  readonly assertAmbientProviderCurrent?: () => void;
}

export type BackgroundRunResultTarget = Omit<BackgroundRunTarget, 'auth' | 'assertAmbientProviderCurrent'> & {
  readonly auth?: never;
};

export function toBackgroundRunResultTarget(target: BackgroundRunTarget): BackgroundRunResultTarget {
  return Object.freeze({
    runtime: target.runtime,
    providerId: target.providerId,
    model: target.model,
    modelSource: target.modelSource,
    authSource: target.authSource,
    scope: target.scope,
  });
}

export interface BackgroundRunResult {
  readonly jobId: string;
  readonly text: string;
  readonly json?: unknown;
  readonly target: BackgroundRunResultTarget;
  readonly providerId: string;
  readonly model: string;
  readonly modelConfirmation: 'exact' | 'base-only' | 'runtime-default';
  readonly runtime: SessionRuntimeKind;
  readonly toolCalls: readonly { readonly name: string }[];
  /** The SDK returned its final assistant text at the curator's turn ceiling. */
  readonly hitTurnCeiling?: true;
  /**
   * Opaque spend owner of the credential bound at launch. Set by the host
   * for API-key runs only; never a key or a key prefix.
   */
  readonly ownerKey?: string;
}

export type BackgroundTargetResolution = (signal: AbortSignal) => Promise<BackgroundRunTarget>;

export interface IBackgroundModelRunner {
  run(request: BackgroundRunRequest): Promise<BackgroundRunResult>;
  runResolved(request: BackgroundRunRequest, target: BackgroundRunTarget): Promise<BackgroundRunResult>;
  /** Open the owner before resolving, then dispatch the frozen target with that owner. */
  runWithResolution(request: BackgroundRunRequest, resolve: BackgroundTargetResolution): Promise<BackgroundRunResult>;
}

export type BackgroundNativeRunnerKind = Exclude<SessionRuntimeKind, 'claude-sdk'>;
export type BackgroundNativeRunnerAvailability = 'available' | 'not-admitted' | 'not-installed';

export interface IBackgroundNativeRunner {
  readonly kind: BackgroundNativeRunnerKind;
  availability(providerId: string): BackgroundNativeRunnerAvailability;
  run(request: BackgroundRunRequest, target: BackgroundRunTarget, owner: BackgroundRunOwner): Promise<BackgroundRunResult>;
  shutdown(budgetMs: number): Promise<void>;
  /** Escalate shutdown for owned native processes and fence late acquisitions. */
  forceKill?(): Promise<void>;
}

export interface IBackgroundNativeRunnerRegistry {
  register(runner: IBackgroundNativeRunner): void;
  unregister(kind: BackgroundNativeRunnerKind): void;
  get(kind: BackgroundNativeRunnerKind): IBackgroundNativeRunner | undefined;
  openJob(request: BackgroundRunRequest): BackgroundRunOwner;
  shutdownAll(budgetMs: number): Promise<void>;
}
