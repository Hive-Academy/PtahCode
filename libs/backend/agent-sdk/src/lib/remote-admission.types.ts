/**
 * The types of the remote admission. The engine port and its values equal the
 * port of the worker runtime and the values of the worker protocol structurally.
 * This library is buildable and those are not, so it cannot import them; a
 * project that sees both must check the assignability at compile time.
 */

import type { EffortLevel, PermissionLevel } from '@ptah-extension/shared';
import { z } from 'zod';
import type {
  OffThreadProcessSpawner,
  PtahSpawnedProcess,
} from './helpers/off-thread-process-spawner';
import type {
  EndProof,
  OwnershipItem,
  OwnershipRecord,
  ProcessHost,
} from './helpers/session-lifecycle/process-ownership';
import type { PlanFileClaims } from './permission/plan-file';
import type {
  HookCallbackMatcher,
  HookEvent,
  HookInput,
  HookJSONOutput,
  SDKMessage,
  SpawnOptions,
} from './types/sdk-types/claude-sdk.types';

// --- Values of the worker protocol ----------------------------------------

/** Same limits and brand as the ID schema of the worker protocol. */
export const IdSchema = z.string().min(1).max(256).brand<'WorkerIdValue'>();
export type Id = z.infer<typeof IdSchema>;
export type Profile = 1 | 2;
export type Mode = 'ask' | 'auto-edit' | 'plan' | 'yolo';
export interface Ref {
  readonly workspaceId: Id;
  readonly workId: Id;
  readonly generation: number;
}
export interface Wait {
  readonly questionMs: number | null;
  readonly hookMs: number;
}
export interface Picked {
  readonly mode: Mode;
  readonly model: string;
  readonly effort: EffortLevel | null;
  readonly catalogRevision: number;
}
export interface Actor {
  mine: boolean;
  displayName: string;
}
export interface Live {
  readonly generation: number;
  readonly revision: number;
  readonly confirmed: {
    mode: Mode;
    model: string;
    effort: EffortLevel | null;
    catalogRevision: number;
  };
  readonly planning: boolean;
  readonly changedBy: Actor | null;
}
export type Permission =
  | { readonly decision: 'allow' | 'always' }
  | { readonly decision: 'deny'; readonly reason?: string | undefined };
export type Answers = Readonly<Record<string, string>>;
export interface Question {
  question: string;
  header: string;
  multiSelect: boolean;
  options: readonly { label: string; description: string }[];
}
interface OutcomeBase {
  by: Actor;
  operationId: Id | null;
  source: 'client' | 'engine' | 'operator' | 'rule' | 'system';
}
export type Outcome =
  | (OutcomeBase & {
      kind: 'permission';
      value:
        | { decision: 'allow' | 'always' }
        | { decision: 'deny'; reason?: string | undefined };
    })
  | (OutcomeBase & { kind: 'question'; answers: Record<string, string> })
  | (OutcomeBase & {
      kind: 'cancelled' | 'unknown' | 'overflow' | 'expired';
      reason: string;
    });
interface CardBase extends Ref {
  readonly requestId: Id;
  readonly deadline: number | null;
  readonly cause: 'hook' | 'legacy' | 'cli' | 'route' | 'question' | null;
  readonly outcome: Outcome | null;
}
export type Card =
  | (CardBase & {
      readonly kind: 'permission';
      readonly tool: string;
      readonly argumentsJson: string;
      readonly always: boolean;
    })
  | (CardBase & {
      readonly kind: 'question';
      readonly questions: readonly Question[];
      readonly answerable: boolean;
    });

// --- Engine port ----------------------------------------------------------

export interface Admission {
  ref: Ref;
  containerName: string;
  tabId: Id;
  sessionId: Id | null;
  wait: Wait;
  profile: Profile;
  settings: Picked | null;
}
export type Answer = Permission | { answers: Answers };
export interface Respondent {
  operationId: Id;
  actorKey: Id;
  displayName: string;
}
export type EngineItem =
  | Card
  | Live
  | OwnershipItem
  | { kind: 'session'; sessionId: Id }
  | { kind: 'background'; outstanding: number }
  | { kind: 'wake'; cycle: number }
  | { kind: 'turn-ended'; cycle: number; reason: string; outstanding: number }
  | { kind: 'ended'; reason: string };
export type Emit = (item: EngineItem) => Promise<void>;
/** Resolves after the revision is recorded durably. */
export type ConfirmLive = (live: Live) => Promise<void>;
export interface EngineHandle {
  /** False certifies no spawn was attempted; inspect only after stop completes. */
  readonly spawnAttempted: boolean | undefined;
  ready: Promise<Live>;
  submit(text: string): Promise<void>;
  /**
   * `confirm` records the new revision. The new mode releases no edit before it
   * resolves, also when it runs after this call rejected for a timeout. Without
   * it the revision goes out as an item, and that delivery counts instead.
   */
  change(mode: Mode, operationId: Id, confirm?: ConfirmLive): Promise<Live>;
  answer(requestId: Id, value: Answer, by: Respondent): Promise<Card>;
  setQuestionWait(ms: number | null): Promise<void>;
  stop(): Promise<EndProof>;
}
export type RecoveryOwner = OwnershipRecord & { readonly ref: Ref };
export interface EnginePort {
  recover(owner: RecoveryOwner): Promise<EndProof>;
  prepare(input: Admission, emit: Emit): EngineHandle;
}

/** Settles the prompts of one work item. The permission layer supplies it. */
export type PromptPort = Pick<EngineHandle, 'answer' | 'setQuestionWait'>;
export interface PromptSettlement extends PromptPort {
  /** Settles every open prompt as cancelled and refuses later answers. */
  cancel(reason: string): Promise<void>;
}

/** One live SDK session, driven through the normal session services. */
export interface RemoteSession {
  /** Resolves when the SDK accepted the input. Never queues. */
  send(text: string): Promise<void>;
  /** Must reach the binding through `SessionControl.setSessionPermissionLevel`. */
  setMode(mode: Mode): Promise<void>;
  abort(): void | Promise<void>;
}

export interface RemoteAdmissionWiring {
  /**
   * Starts one query without an initial prompt, with `settings` and with a
   * session config that carries `binding` (see {@link withRemoteQuery}).
   */
  readonly open: (
    input: Admission,
    settings: Picked,
    binding: RemoteQueryBinding,
    signal: AbortSignal,
  ) => Promise<RemoteSession>;
  /** The worker's own choices, for an admission that names none. */
  readonly defaults: (input: Admission) => Promise<Picked>;
  readonly prompts: (input: Admission, emit: Emit) => PromptSettlement;
  /**
   * Decides a released edit under the confirmed mode, before the CLI does.
   * `plans` holds the plan files of the CLI session that asks.
   */
  readonly decideEdit: (
    mode: Mode,
    input: HookInput,
    plans: PlanFileClaims,
  ) => Promise<HookJSONOutput>;
  readonly spawner: Pick<OffThreadProcessSpawner, 'spawn'>;
  readonly onError: (error: unknown) => void;
  readonly host?: ProcessHost;
}

/**
 * What the session services call for a query that belongs to a remote work item.
 * It travels on the session config, and the session record keeps it.
 */
export interface RemoteQueryBinding {
  readonly hooks: Partial<Record<HookEvent, HookCallbackMatcher[]>>;
  spawn(
    options: SpawnOptions,
    onStderr?: (data: string) => void,
  ): PtahSpawnedProcess;
  /** The permission callback of a tool call began. */
  permissionReached(toolUseId: string): void;
  /**
   * Runs a permission change behind the edit fence. `settle` runs when the
   * outcome is known and an acknowledged level is recorded, which can be after
   * this call rejected for a timeout.
   */
  changeLevel(
    level: PermissionLevel,
    send: () => Promise<void>,
    settle?: (outcome: ChangeOutcome) => void,
  ): Promise<void>;
  attachQuery(query: { interrupt(): Promise<unknown> }): void;
  observe(message: SDKMessage): void;
  streamEnded(): void;
}

/** `refused` means that the mode before the change still applies. */
export type ChangeOutcome = 'acknowledged' | 'refused';
export type SettleChange = (outcome: ChangeOutcome) => void;

/**
 * Orders edits against permission changes. The CLI reads the mode after
 * `PreToolUse` returns, so an edit that already left the hook can finish under
 * the old mode after the change is acknowledged. A change therefore holds new
 * edits, waits until each released edit reaches its callback or its result,
 * and only then calls the setter. New edits wait until the change is recorded.
 */
export interface EditFence {
  /** Resolves true when the edit can go on, false when it must be denied. */
  enter(toolUseId: string, signal?: AbortSignal): Promise<boolean>;
  /** The edit reached its permission callback or has a result. */
  settle(toolUseId: string): void;
  /**
   * `send` calls the setter and `confirm` records an acknowledged change. Then
   * `settle` commits the level, or undoes it after a refusal. It never runs for
   * a change that a newer one replaced. Edits are denied after a failed record,
   * until a later change is acknowledged and recorded.
   */
  change(
    send: () => Promise<void>,
    settle?: SettleChange,
    confirm?: () => Promise<void>,
  ): Promise<void>;
  /** Denies held and later edits and refuses later changes. */
  close(): void;
}
