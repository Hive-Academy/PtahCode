/**
 * Remote machines renderer contract (`machines:*`, TASK_2026_858 W11).
 *
 * The Electron renderer talks to remote Ptah workers only through Electron
 * main: it calls the `machines:*` RPC methods below over IPC, and main pushes
 * two message types back (`machines:event`, `machines:state`). Main owns the
 * SSH transport, the worker connection and the pairing tokens; nothing in
 * this module carries a token or an admin key.
 *
 * This module must not import `@ptah-extension/worker-protocol`. The shapes
 * that cross into the renderer (session summaries, readiness rows, attach
 * results) are restated here so `libs/shared` stays dependency-free; Electron
 * main maps worker results onto them.
 *
 * Params are validated at the IPC boundary with the zod schemas below (strict,
 * so an unknown key is rejected). Results are produced by Electron main and
 * are plain interfaces.
 *
 * `MachinesRpcMethodRegistry` is merged into `RpcMethodRegistry` through
 * `extends` (`rpc.types.ts`), and every name here is an `RPC_METHOD_NAMES`
 * entry. `assertManifestInvariants` (rpc-handlers) requires each to have an
 * owner: the host-owned `host.remoteMachines` manifest entry, gated on the
 * `remoteMachines` capability.
 */

import { z } from 'zod';
import type { FlatStreamEventUnion } from '../execution';
import {
  MachineSecurityProfileSchema,
  resolveMachineSecurityProfile,
} from './machine-security-profile';
import type { ChatIPC, ChatReply, PublicMethod } from './remote-chat.types';

// ---------------------------------------------------------------------------
// Limits (kept equal to the worker's own bounds)
// ---------------------------------------------------------------------------

/** Max length of a machine, workspace, session or request ID. */
export const MACHINE_ID_MAX_LENGTH = 256;

/** Max length of a prompt sent to a remote session. */
export const MACHINE_PROMPT_MAX_LENGTH = 200_000;

/** Max length of an event-log epoch in a `machines:chat` cursor. */
export const MACHINE_CHAT_EPOCH_MAX_LENGTH = 64;

/** Longest hook wait a `machines:chat` turn may ask for. */
export const MACHINE_CHAT_HOOK_WAIT_MAX_MS = 3_570_000;

/** Max length of typed pairing-code input (separators and spaces included). */
export const MACHINE_PAIRING_CODE_INPUT_MAX_LENGTH = 32;

/**
 * An SSH `Host` alias the app may pass to `ssh`. The first character is
 * alphanumeric so an alias can never be read as an option (`-oProxyCommand=…`).
 */
export const MACHINE_SSH_ALIAS_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;

// ---------------------------------------------------------------------------
// Method names
// ---------------------------------------------------------------------------

/** Every `machines:*` RPC method, in registry order. */
export const MACHINES_RPC_METHOD_NAMES = [
  'machines:list',
  'machines:sshAliases',
  'machines:add',
  'machines:pair',
  'machines:pairViaSsh',
  'machines:remove',
  'machines:retry',
  'machines:readiness',
  'machines:workspaces',
  'machines:sessions',
  'machines:session.attach',
  'machines:session.detach',
  'machines:session.replay',
  'machines:session.start',
  'machines:session.continue',
  'machines:session.stop',
  'machines:permission.respond',
  'machines:chat',
  'machines:draft.create',
  'machines:draft.update',
  'machines:draft.cancel',
  'machines:draft.save',
  'machines:hostKey.observe',
  'machines:hostKey.confirm',
  'machines:tunnel.install',
  'machines:tunnel.cleanup',
  'machines:inventory',
  'machines:storage.preflight',
  'machines:profile.apply',
] as const satisfies readonly (keyof MachinesRpcMethodRegistry)[];

export type MachinesRpcMethodName = (typeof MACHINES_RPC_METHOD_NAMES)[number];

// ---------------------------------------------------------------------------
// Shared pieces
// ---------------------------------------------------------------------------

const IdSchema = z.string().min(1).max(MACHINE_ID_MAX_LENGTH);
const PromptSchema = z.string().min(1).max(MACHINE_PROMPT_MAX_LENGTH);

/**
 * Connection state of one machine, as Electron main reports it.
 *
 * - `connected` — authenticated, protocol agreed.
 * - `offline` — not reachable now; main retries on its backoff schedule.
 * - `reconnecting` — a connection attempt is in flight.
 * - `version-mismatch` — reachable, but no common protocol version.
 * - `unpaired` — registered by alias, no token yet.
 */
export const MACHINE_CONNECTION_STATES = [
  'connected',
  'offline',
  'reconnecting',
  'version-mismatch',
  'unpaired',
] as const;

export type MachineConnectionState = (typeof MACHINE_CONNECTION_STATES)[number];

/** Inclusive range of worker protocol versions one side speaks. */
export interface MachineProtocolRange {
  readonly min: number;
  readonly max: number;
}

/** The Ptah build and protocol range of one side of a connection. */
export interface MachineVersionInfo {
  readonly ptahVersion: string;
  readonly protocol: MachineProtocolRange;
}

/** Both sides' versions, shown on a version mismatch. */
export interface MachineVersions {
  readonly local: MachineVersionInfo;
  /** Absent until the worker has answered `hello` once. */
  readonly remote?: MachineVersionInfo;
}

/** One registered machine. Never carries its token. */
export interface MachineSummary {
  readonly machineId: string;
  /** The `~/.ssh/config` `Host` alias the machine was added by. */
  readonly alias: string;
  /** The worker's own display name once known; otherwise the alias. */
  readonly displayName: string;
  readonly state: MachineConnectionState;
  /** Epoch ms of the next reconnect attempt, while `offline`. */
  readonly nextRetryAt?: number;
  readonly versions?: MachineVersions;
  /** Epoch ms of the last frame received from the worker. */
  readonly lastSeenAt?: number;
  readonly security?: MachineSecurityState;
}

/** Which process drives a remote session now. */
export interface MachineSessionDriver {
  readonly kind: 'desktop' | 'worker' | 'cli';
  readonly label: string;
}

export const REMOTE_MACHINE_SESSION_STATES = [
  'running',
  'idle',
  'interrupted',
] as const;

export type RemoteMachineSessionState =
  (typeof REMOTE_MACHINE_SESSION_STATES)[number];

/** One session on a remote workspace. */
export interface RemoteMachineSessionSummary {
  readonly sessionId: string;
  readonly title: string;
  readonly state: RemoteMachineSessionState;
  readonly driver?: MachineSessionDriver;
  /** Epoch ms. */
  readonly updatedAt: number;
  readonly provider: string;
  /** Whether the worker keeps an event log for it (live attach possible). */
  readonly logged: boolean;
}

/** One workspace a machine's grant allows. */
export interface RemoteMachineWorkspace {
  readonly workspaceId: string;
  readonly name: string;
  readonly path: string;
}

/** One readiness row (worker doctor, or Electron main's local checks). */
export interface MachineReadinessCheck {
  readonly id: string;
  readonly label: string;
  readonly status: 'pass' | 'warn' | 'fail';
  readonly detail?: string;
  /** Fix text shown under a failing or warning row. */
  readonly fix?: string;
}

export interface MachineReadinessReport {
  readonly ready: boolean;
  readonly checks: readonly MachineReadinessCheck[];
}

// ---------------------------------------------------------------------------
// Params schemas
// ---------------------------------------------------------------------------

const EmptyParamsSchema = z.strictObject({});
const MachineParamsSchema = z.strictObject({ machineId: IdSchema });
const MachineSessionParamsSchema = z.strictObject({
  machineId: IdSchema,
  sessionId: IdSchema,
});

export const MachinesListParamsSchema = EmptyParamsSchema;
export const MachinesSshAliasesParamsSchema = EmptyParamsSchema;

const SshAliasSchema = z.string().regex(MACHINE_SSH_ALIAS_PATTERN);
// A malformed code still follows the same path as an incorrect code.
const PairingCodeSchema = z
  .string()
  .min(1)
  .max(MACHINE_PAIRING_CODE_INPUT_MAX_LENGTH);

export const MachinesRetryParamsSchema = MachineParamsSchema;
export const MachinesReadinessParamsSchema = MachineParamsSchema;
export const MachinesWorkspacesParamsSchema = MachineParamsSchema;

export const MachinesSessionsParamsSchema = z.strictObject({
  machineId: IdSchema,
  workspaceId: IdSchema,
});

export const MachinesSessionAttachParamsSchema = MachineSessionParamsSchema;
export const MachinesSessionDetachParamsSchema = MachineSessionParamsSchema;

export const MachinesSessionReplayParamsSchema = z.strictObject({
  machineId: IdSchema,
  sessionId: IdSchema,
  /** Last sequence number the renderer applied; replay starts after it. */
  afterSeq: z.number().int().min(0),
});

export const MachinesSessionStartParamsSchema = z.strictObject({
  machineId: IdSchema,
  workspaceId: IdSchema,
  prompt: PromptSchema,
  name: z.string().min(1).max(256).optional(),
});

export const MachinesSessionContinueParamsSchema = z.strictObject({
  machineId: IdSchema,
  sessionId: IdSchema,
  prompt: PromptSchema,
});

export const MachinesSessionStopParamsSchema = MachineSessionParamsSchema;

export const MachinesPermissionRespondParamsSchema = z.strictObject({
  machineId: IdSchema,
  sessionId: IdSchema,
  requestId: IdSchema,
  // Phase 1 offers allow and deny only (design D4).
  decision: z.enum(['allow', 'deny']),
  reason: z.string().max(2048).optional(),
});

// `machines:chat` params restate the public chat calls of the worker protocol.
// Every object is strict: a renderer cannot supply `controllerId`, a protocol
// profile or a credential, and `controller.bind` and the admin methods are not
// members. Electron main adds what the worker needs.
const ChatCounterSchema = z.int().nonnegative();
const ChatEpochSchema = z.string().min(1).max(MACHINE_CHAT_EPOCH_MAX_LENGTH);
const ChatScopeSchema = z.strictObject({ workspaceId: IdSchema });
const ChatSessionSchema = ChatScopeSchema.extend({ sessionId: IdSchema });
const ChatRefSchema = ChatScopeSchema.extend({
  workId: IdSchema,
  generation: ChatCounterSchema,
});
const ChatModeSchema = z.enum(['ask', 'auto-edit', 'plan', 'yolo']);
// `.nullable()` makes a key optional for a consumer that compiles this source
// without `strictNullChecks`, and `ChatIPC` needs the key. The check below
// keeps the same accepted values: `null` or what the inner schema accepts. It
// returns the input as it came, so the inner schema must only validate: it may
// not trim, default, strip or transform (the three uses are a positive integer,
// an enum and a length-bound string). The spec of this schema checks that a
// valid call parses to itself.
function chatNullable<Inner extends z.ZodType>(inner: Inner) {
  return z.custom<z.output<Inner> | null>(
    (value) => value === null || inner.safeParse(value).success,
  );
}
const ChatQuestionMsSchema = chatNullable(z.int().positive());
const ChatCommandSchema = z.strictObject({ operationId: IdSchema });
const ChatWorkCommandSchema = ChatCommandSchema.extend(ChatRefSchema.shape);
const ChatPageSchema = z.strictObject({ cursor: IdSchema.optional() });
const ChatTurnSchema = ChatCommandSchema.extend({
  ...ChatScopeSchema.shape,
  prompt: PromptSchema,
  wait: z.strictObject({
    questionMs: ChatQuestionMsSchema,
    hookMs: z.int().positive().max(MACHINE_CHAT_HOOK_WAIT_MAX_MS),
  }),
  settings: z.strictObject({
    mode: ChatModeSchema,
    model: z.string().min(1),
    effort: chatNullable(z.enum(['low', 'medium', 'high', 'xhigh', 'max'])),
    catalogRevision: ChatCounterSchema,
  }),
});
const ChatConnectionSchema = MachineParamsSchema.extend({
  workerId: IdSchema,
  connectionGeneration: ChatCounterSchema,
});
const ChatViewLeaseSchema = z.strictObject({
  ownerId: IdSchema,
  leaseId: IdSchema,
});
// One object per public call shape, joined by a single top-level union. A
// union or `.nullable()` as the value of a key makes that key optional for a
// consumer that compiles this source without `strictNullChecks`, and the
// params would then no longer match `ChatIPC`. So a call whose params hold a
// choice (`target`, `value`) has one entry per choice.
function chatViewCall<Method extends PublicMethod, Params extends z.ZodType>(
  method: Method,
  params: Params,
) {
  return ChatConnectionSchema.extend({
    call: z.strictObject({ method: z.literal(method), params }),
    view: ChatViewLeaseSchema,
  });
}
function chatPlainCall<Method extends PublicMethod, Params extends z.ZodType>(
  method: Method,
  params: Params,
) {
  return ChatConnectionSchema.extend({
    call: z.strictObject({ method: z.literal(method), params }),
  });
}
export const MachinesChatParamsSchema = z.union([
  chatViewCall(
    'session.attach',
    ChatSessionSchema.extend({
      ...ChatPageSchema.shape,
      cursorPosition: z
        .strictObject({ epoch: ChatEpochSchema, afterSeq: ChatCounterSchema })
        .optional(),
    }),
  ),
  chatViewCall('session.detach', ChatSessionSchema),

  chatPlainCall('session.start', ChatTurnSchema),
  chatPlainCall(
    'session.continue',
    ChatTurnSchema.extend(ChatSessionSchema.shape),
  ),
  chatPlainCall('models.list', ChatScopeSchema),
  chatPlainCall(
    'session.mode.set',
    ChatCommandSchema.extend({
      target: ChatRefSchema,
      revision: ChatCounterSchema,
      mode: ChatModeSchema,
    }),
  ),
  chatPlainCall(
    'session.mode.set',
    ChatCommandSchema.extend({
      target: ChatSessionSchema,
      revision: ChatCounterSchema,
      mode: ChatModeSchema,
    }),
  ),
  chatPlainCall(
    'operation.get',
    ChatCommandSchema.extend({ workspaceId: chatNullable(IdSchema) }),
  ),
  chatPlainCall('work.list', ChatPageSchema),
  chatPlainCall(
    'work.watch',
    z.strictObject({ epoch: ChatEpochSchema, revision: ChatCounterSchema }),
  ),
  chatPlainCall('work.get', ChatRefSchema),
  chatPlainCall(
    'work.policy.set',
    ChatWorkCommandSchema.extend({ questionMs: ChatQuestionMsSchema }),
  ),
  chatPlainCall('work.stop', ChatWorkCommandSchema),
  chatPlainCall(
    'permission.respond',
    ChatWorkCommandSchema.extend({
      requestId: IdSchema,
      value: z.strictObject({ decision: z.enum(['allow', 'always']) }),
    }),
  ),
  chatPlainCall(
    'permission.respond',
    ChatWorkCommandSchema.extend({
      requestId: IdSchema,
      value: z.strictObject({
        decision: z.literal('deny'),
        reason: z.string().optional(),
      }),
    }),
  ),
  chatPlainCall(
    'question.respond',
    ChatWorkCommandSchema.extend({
      requestId: IdSchema,
      answers: z.record(z.string(), z.string()),
    }),
  ),
  chatPlainCall('capacity.get', EmptyParamsSchema),
  chatPlainCall(
    'capacity.set',
    ChatCommandSchema.extend({ limit: ChatCounterSchema }),
  ),
]);

export type MachinesListParams = z.infer<typeof MachinesListParamsSchema>;
export type MachinesSshAliasesParams = z.infer<
  typeof MachinesSshAliasesParamsSchema
>;
export type MachinesAddParams = z.infer<typeof MachinesAddParamsSchema>;
export type MachinesPairParams = z.infer<typeof MachinesPairParamsSchema>;
export type MachinesPairViaSshParams = z.infer<
  typeof MachinesPairViaSshParamsSchema
>;
export type MachinesRemoveParams = z.infer<typeof MachinesRemoveParamsSchema>;
export type MachinesRetryParams = z.infer<typeof MachinesRetryParamsSchema>;
export type MachinesReadinessParams = z.infer<
  typeof MachinesReadinessParamsSchema
>;
export type MachinesWorkspacesParams = z.infer<
  typeof MachinesWorkspacesParamsSchema
>;
export type MachinesSessionsParams = z.infer<
  typeof MachinesSessionsParamsSchema
>;
export type MachinesSessionAttachParams = z.infer<
  typeof MachinesSessionAttachParamsSchema
>;
export type MachinesSessionDetachParams = z.infer<
  typeof MachinesSessionDetachParamsSchema
>;
export type MachinesSessionReplayParams = z.infer<
  typeof MachinesSessionReplayParamsSchema
>;
export type MachinesSessionStartParams = z.infer<
  typeof MachinesSessionStartParamsSchema
>;
export type MachinesSessionContinueParams = z.infer<
  typeof MachinesSessionContinueParamsSchema
>;
export type MachinesSessionStopParams = z.infer<
  typeof MachinesSessionStopParamsSchema
>;
export type MachinesPermissionRespondParams = z.infer<
  typeof MachinesPermissionRespondParamsSchema
>;

// ---------------------------------------------------------------------------
// Results
// ---------------------------------------------------------------------------

export interface MachinesListResult {
  readonly machines: readonly MachineSummary[];
}

export interface MachinesSshAliasesResult {
  /** `Host` aliases from `~/.ssh/config` that match the alias pattern. */
  readonly aliases: readonly string[];
}

/** Result shared by alias registration and Retry. */
export interface MachineResult {
  readonly machine: MachineSummary;
}

export type MachinesRemoveResult = MachinesProfileRemoveResult;

export interface MachinesReadinessResult {
  readonly machineId: string;
  /** The worker's doctor report; `null` while the machine is not connected. */
  readonly remote: MachineReadinessReport | null;
  /** Electron main's own checks (driver-lock self-test). */
  readonly local: MachineReadinessReport;
}

export interface MachinesWorkspacesResult {
  readonly workspaces: readonly RemoteMachineWorkspace[];
}

export interface MachinesSessionsResult {
  readonly sessions: readonly RemoteMachineSessionSummary[];
}

/**
 * Attach (or replay) outcome.
 *
 * - `log` — the session has an event log. Events from `fromSeq` up to
 *   `headSeq` and onward arrive as `machines:event` pushes.
 * - `snapshot` — no log (the session is not logged, or another process
 *   drives it): a one-off saved transcript, never live.
 */
export type MachinesSessionAttachResult =
  | {
      readonly mode: 'log';
      readonly epoch: string;
      readonly fromSeq: number;
      readonly headSeq: number;
    }
  | {
      readonly mode: 'snapshot';
      readonly events: readonly FlatStreamEventUnion[];
      readonly live: false;
      /** Holder label when another process drives the session now. */
      readonly drivenBy?: string;
    };

export interface MachinesSessionDetachResult {
  readonly detached: true;
}

export interface MachinesSessionStartResult {
  readonly sessionId: string;
  readonly turnId: string;
}

export interface MachinesSessionContinueResult {
  readonly turnId: string;
  /** Set when the worker's backend enqueued the prompt behind a running turn. */
  readonly queued?: true;
}

export interface MachinesSessionStopResult {
  readonly stopped: boolean;
}

export interface MachinesPermissionRespondResult {
  readonly applied: true;
}

// ---------------------------------------------------------------------------
// Registry
// ---------------------------------------------------------------------------

export interface MachinesRpcMethodRegistry {
  'machines:list': { params: MachinesListParams; result: MachinesListResult };
  'machines:sshAliases': {
    params: MachinesSshAliasesParams;
    result: MachinesSshAliasesResult;
  };
  'machines:add': { params: MachinesAddParams; result: MachineResult };
  'machines:pair': {
    params: MachinesPairParams;
    result: MachinesProfilePairResult;
  };
  'machines:pairViaSsh': {
    params: MachinesPairViaSshParams;
    result: MachinesProfilePairResult;
  };
  'machines:remove': {
    params: MachinesRemoveParams;
    result: MachinesRemoveResult;
  };
  'machines:retry': { params: MachinesRetryParams; result: MachineResult };
  'machines:readiness': {
    params: MachinesReadinessParams;
    result: MachinesReadinessResult;
  };
  'machines:workspaces': {
    params: MachinesWorkspacesParams;
    result: MachinesWorkspacesResult;
  };
  'machines:sessions': {
    params: MachinesSessionsParams;
    result: MachinesSessionsResult;
  };
  'machines:session.attach': {
    params: MachinesSessionAttachParams;
    result: MachinesSessionAttachResult;
  };
  'machines:session.detach': {
    params: MachinesSessionDetachParams;
    result: MachinesSessionDetachResult;
  };
  'machines:session.replay': {
    params: MachinesSessionReplayParams;
    result: MachinesSessionAttachResult;
  };
  'machines:session.start': {
    params: MachinesSessionStartParams;
    result: MachinesSessionStartResult;
  };
  'machines:session.continue': {
    params: MachinesSessionContinueParams;
    result: MachinesSessionContinueResult;
  };
  'machines:session.stop': {
    params: MachinesSessionStopParams;
    result: MachinesSessionStopResult;
  };
  'machines:permission.respond': {
    params: MachinesPermissionRespondParams;
    result: MachinesPermissionRespondResult;
  };
  'machines:chat': { params: ChatIPC; result: ChatReply };
  'machines:draft.create': {
    params: z.infer<typeof MachinesDraftCreateParamsSchema>;
    result: MachineDraft;
  };
  'machines:draft.update': {
    params: z.infer<typeof MachinesDraftUpdateParamsSchema>;
    result: MachineDraft;
  };
  'machines:draft.cancel': {
    params: z.infer<typeof MachinesDraftCancelParamsSchema>;
    result: MachinesDraftCancelResult;
  };
  'machines:draft.save': {
    params: z.infer<typeof MachinesDraftSaveParamsSchema>;
    result: MachinesDraftSaveResult;
  };
  'machines:hostKey.observe': {
    params: z.infer<typeof MachinesHostKeyObserveParamsSchema>;
    result: MachinesHostKeyObserveResult;
  };
  'machines:hostKey.confirm': {
    params: z.infer<typeof MachinesHostKeyConfirmParamsSchema>;
    result: MachinesHostKeyConfirmResult;
  };
  'machines:tunnel.install': {
    params: z.infer<typeof MachinesTunnelInstallParamsSchema>;
    result: MachinesTunnelInstallResult;
  };
  'machines:tunnel.cleanup': {
    params: z.infer<typeof MachinesTunnelCleanupParamsSchema>;
    result: MachinesTunnelCleanupResult;
  };
  'machines:inventory': {
    params: z.infer<typeof MachinesInventoryParamsSchema>;
    result: MachinesInventoryResult;
  };
  'machines:storage.preflight': {
    params: z.infer<typeof MachinesStoragePreflightParamsSchema>;
    result: MachinesStoragePreflightResult;
  };
  'machines:profile.apply': {
    params: z.infer<typeof MachinesProfileApplyParamsSchema>;
    result: MachinesProfileApplyResult;
  };
}

/**
 * Compile-time proof that the name tuple and the registry list the same
 * methods. Either side drifting turns this into a type error.
 */
type _MachinesNamesNotInRegistry = Exclude<
  MachinesRpcMethodName,
  keyof MachinesRpcMethodRegistry
>;
type _MachinesRegistryNotInNames = Exclude<
  keyof MachinesRpcMethodRegistry,
  MachinesRpcMethodName
>;
/** Fails to compile, in this file, unless its argument is `never`. */
type _RequireNever<T extends never> = T;
export type MachinesRpcRegistryInSync = [
  _RequireNever<_MachinesNamesNotInRegistry | _MachinesRegistryNotInNames>,
] extends [never]
  ? true
  : never;

// ---------------------------------------------------------------------------
// Push payloads
// ---------------------------------------------------------------------------

/**
 * Payload of `machines:event`: one logged session event, forwarded unchanged
 * from the worker. `type` is a worker session event type (a captured push
 * type such as `chat:chunk`, or a `worker:*` record); `payload` is that
 * type's body. The renderer's session reducer validates both.
 */
export interface MachinesEventPayload {
  readonly machineId: string;
  readonly sessionId: string;
  readonly epoch: string;
  readonly seq: number;
  readonly type: string;
  readonly payload: unknown;
  /**
   * Set by Electron main on the first frame of a restarted replay: the worker
   * lost the tail of its log and kept its epoch, so the cursor went back and
   * this frame is at or below the cursor that the renderer holds. The renderer
   * starts its view of this epoch over at this frame. Without it, a frame at
   * or below the cursor is a duplicate.
   */
  readonly restart?: true;
}

/**
 * Why a machine is in its current state, when Electron main detected a cause
 * the user can act on. A closed set: it never carries worker-supplied text,
 * so the renderer maps each value to its own copy.
 *
 * - `worker-identity-changed`: a different worker (another machine ID)
 *   answers on the SSH alias. State is `unpaired`; the user re-pairs or
 *   removes the machine.
 * - `re-pair-required`: the stored token cannot be used (the worker rejected
 *   it, or it predates worker-ID checks). State is `unpaired`.
 * - `session-reattach-failed`: the worker refused to re-attach a session this
 *   app was watching. State stays as it is (usually `connected`).
 */
export const MACHINE_STATE_REASONS = [
  'worker-identity-changed',
  're-pair-required',
  'session-reattach-failed',
] as const;
export type MachineStateReason = (typeof MACHINE_STATE_REASONS)[number];

export const MachineSecurityRevisionSchema = z.int().nonnegative();
export type MachineSecurityRevision = z.infer<
  typeof MachineSecurityRevisionSchema
>;

const FingerprintSchema = z.string().regex(/^SHA256:[A-Za-z0-9+/]{43}$/);
const WorkspaceIdSchema = z.string().regex(/^ws_[0-9a-f]{12}$/);
const WorkspaceIdsSchema = z
  .array(WorkspaceIdSchema)
  .refine(
    (ids) => new Set(ids).size === ids.length,
    'Workspace IDs must be unique',
  );
const NonEmptyWorkspaceIdsSchema = WorkspaceIdsSchema.refine(
  (ids) => ids.length > 0,
  'Select at least one workspace',
);

export const MachineDraftRefSchema = z.strictObject({
  draftId: IdSchema,
  revision: MachineSecurityRevisionSchema,
});
export const MachineDraftSchema = MachineDraftRefSchema.extend({
  alias: SshAliasSchema,
  machineId: IdSchema.optional(),
  profile: MachineSecurityProfileSchema,
});
export type MachineDraftRef = z.infer<typeof MachineDraftRefSchema>;
export type MachineDraft = z.infer<typeof MachineDraftSchema>;

export const MachinesDraftCreateParamsSchema = z.strictObject({
  alias: SshAliasSchema,
  profile: MachineSecurityProfileSchema,
  machineId: IdSchema.optional(),
});
export const MachinesDraftUpdateParamsSchema = MachineDraftRefSchema.extend({
  alias: SshAliasSchema,
  profile: MachineSecurityProfileSchema,
});
export const MachinesDraftCancelParamsSchema = MachineDraftRefSchema;
export const MachinesDraftSaveParamsSchema = MachineDraftRefSchema;

const MachineRevisionParamsSchema = MachineParamsSchema.extend({
  revision: MachineSecurityRevisionSchema,
});
const MachineSecurityTargetSchema = z.union([
  MachineDraftRefSchema,
  MachineRevisionParamsSchema,
]);

export const MachinesHostKeyObserveParamsSchema = z.union([
  MachineDraftRefSchema,
  MachineRevisionParamsSchema.extend({
    proposedProfile: MachineSecurityProfileSchema.optional(),
  }),
]);
export const MachinesHostKeyConfirmParamsSchema = z.strictObject({
  target: MachineSecurityTargetSchema,
  observationId: IdSchema,
  expectedFingerprint: FingerprintSchema.optional(),
});

const HostKeyObservationSchema = z.strictObject({
  observationId: IdSchema,
  fingerprint: FingerprintSchema,
  host: z.string().min(1).max(253),
  port: z.int().min(1).max(65535),
});
export const MachineHostKeyFailureSchema = z.enum([
  'stale',
  'fingerprint-mismatch',
  'host-key-changed',
  'ssh-unreachable',
  'unsupported-probe',
  'confirmation-required',
  'verification-failed',
  'invalid-route',
  'openssh-too-old',
  'storage-failed',
]);
export const MachinesHostKeyObserveResultSchema = z.discriminatedUnion(
  'status',
  [
    HostKeyObservationSchema.extend({ status: z.literal('observed') }),
    z.strictObject({
      status: z.literal('failed'),
      reason: MachineHostKeyFailureSchema,
    }),
  ],
);
export const MachinesHostKeyConfirmResultSchema = z.discriminatedUnion(
  'status',
  [
    z.strictObject({
      status: z.enum(['pending-first-connect', 'verified']),
      fingerprint: FingerprintSchema,
    }),
    z.strictObject({
      status: z.literal('failed'),
      reason: MachineHostKeyFailureSchema,
    }),
  ],
);

export const MachinesTunnelInstallParamsSchema = MachineDraftRefSchema.extend({
  operationId: IdSchema.optional(),
});
export const MachinesTunnelCleanupParamsSchema = z.strictObject({
  target: z.union([
    MachineSecurityTargetSchema,
    z.strictObject({ machineId: IdSchema, orphaned: z.literal(true) }),
  ]),
  operationId: IdSchema,
});

const TunnelVerificationSchema = z.strictObject({
  workerForward: z.boolean(),
  shellDenied: z.boolean(),
  commandDenied: z.boolean(),
  subsystemDenied: z.boolean(),
  reverseForwardDenied: z.boolean(),
  otherDestinationDenied: z.boolean(),
});
const TunnelFailureSchema = z.enum([
  'trust-required',
  'ssh-unreachable',
  'unsupported-tunnel-port',
  'unsupported-sshd-layout',
  'sudo-password-required',
  'sudo-denied',
  'verification-failed',
  'cleanup-pending',
  'storage-blocked',
  'stale',
  'helper-missing',
  'helper-untrusted',
  'helper-version-mismatch',
  'helper-failed',
  'rollback-failed',
  'local-key-failed',
  'journal-failed',
  'cleanup-required',
]);
const PendingTunnelCleanupSchema = z.strictObject({
  status: z.literal('pending'),
  operationId: IdSchema,
  terminalCommand: z.string().optional(),
});
export const MachineTunnelCleanupOutcomeSchema = z.discriminatedUnion(
  'status',
  [
    z.strictObject({ status: z.enum(['not-needed', 'removed']) }),
    PendingTunnelCleanupSchema,
  ],
);
export const MachinesTunnelInstallResultSchema = z.discriminatedUnion(
  'status',
  [
    z.strictObject({
      status: z.literal('verified'),
      operationId: IdSchema,
      checks: TunnelVerificationSchema.refine((checks) =>
        Object.values(checks).every(Boolean),
      ),
    }),
    z.strictObject({
      status: z.literal('failed'),
      reason: TunnelFailureSchema,
      checks: TunnelVerificationSchema.optional(),
      terminalCommand: z.string().optional(),
      cleanup: MachineTunnelCleanupOutcomeSchema,
    }),
  ],
);
export const MachinesTunnelCleanupResultSchema =
  MachineTunnelCleanupOutcomeSchema;
export const MachinesDraftSaveResultSchema = z.discriminatedUnion('status', [
  z.strictObject({ status: z.literal('saved'), draft: MachineDraftSchema }),
  z.strictObject({ status: z.enum(['stale', 'cleanup-pending']) }),
]);
export const MachinesDraftCancelResultSchema =
  MachineTunnelCleanupOutcomeSchema;
export type MachinesDraftSaveResult = z.infer<
  typeof MachinesDraftSaveResultSchema
>;
export type MachinesDraftCancelResult = z.infer<
  typeof MachinesDraftCancelResultSchema
>;

const MachineInventoryWorkspaceSchema = z.strictObject({
  workspaceId: WorkspaceIdSchema,
  name: z.string(),
  path: z.string(),
});
export const MachinesInventoryParamsSchema = MachineDraftRefSchema;
export const MachinesInventoryResultSchema = z.discriminatedUnion('status', [
  MachineDraftRefSchema.extend({
    status: z.literal('available'),
    inventoryId: IdSchema,
    workspaces: z
      .array(MachineInventoryWorkspaceSchema)
      .refine(
        (rows) =>
          new Set(rows.map(({ workspaceId }) => workspaceId)).size ===
          rows.length,
        'Workspace IDs must be unique',
      ),
  }),
  MachineDraftRefSchema.extend({
    status: z.enum(['unavailable', 'stale']),
  }),
]);
export const MachinePairingSelectionSchema = z.discriminatedUnion('mode', [
  z.strictObject({
    mode: z.literal('selected'),
    workspaceIds: NonEmptyWorkspaceIdsSchema,
  }),
  z.strictObject({
    mode: z.literal('all'),
    inventoryId: IdSchema,
    workspaceIds: NonEmptyWorkspaceIdsSchema,
  }),
]);
export type MachinePairingSelection = z.infer<
  typeof MachinePairingSelectionSchema
>;

const MachineKeyringStateSchema = z.enum([
  'available',
  'unavailable',
  'unknown',
]);
const MachineCredentialStorageSchema = z.enum([
  'keyring',
  'plaintext',
  'unknown',
  'none',
]);
export const MachinesStoragePreflightParamsSchema = MachineSecurityTargetSchema;
export const MachinesStoragePreflightResultSchema = z.strictObject({
  keyring: MachineKeyringStateSchema,
  credentialStorage: MachineCredentialStorageSchema,
  decision: z.enum(['allowed', 'acknowledgement-required', 'blocked']),
});

export const MachinesProfileApplyParamsSchema =
  MachineRevisionParamsSchema.extend({
    profile: MachineSecurityProfileSchema,
    observationId: IdSchema.optional(),
    expectedFingerprint: z.string().trim().pipe(FingerprintSchema).optional(),
  }).refine(
    ({ profile, observationId, expectedFingerprint }) =>
      expectedFingerprint === undefined ||
      (observationId !== undefined &&
        resolveMachineSecurityProfile(profile).effective.hostKey === 'paste'),
    {
      path: ['expectedFingerprint'],
      message: 'Fingerprint proof requires an observation and a paste policy',
    },
  );

export const MachinesProfileAddParamsSchema = z.strictObject({
  alias: SshAliasSchema,
  draft: MachineDraftRefSchema.optional(),
});
export const MachinesProfilePairViaSshParamsSchema =
  MachineRevisionParamsSchema.extend({
    draft: MachineDraftRefSchema.optional(),
    selection: MachinePairingSelectionSchema,
    acknowledgePlaintext: z.boolean().optional(),
  });
export const MachinesProfilePairParamsSchema =
  MachinesProfilePairViaSshParamsSchema.extend({
    code: PairingCodeSchema,
  });
export const MachinesProfileRemoveParamsSchema =
  MachineRevisionParamsSchema.extend({
    mode: z.enum(['standard', 'local-only']),
  });

export const MachinesAddParamsSchema = MachinesProfileAddParamsSchema;
export const MachinesPairParamsSchema = MachinesProfilePairParamsSchema;
export const MachinesPairViaSshParamsSchema =
  MachinesProfilePairViaSshParamsSchema;
export const MachinesRemoveParamsSchema = MachinesProfileRemoveParamsSchema;

const MachineProtocolRangeSchema = z
  .strictObject({
    min: z.int().nonnegative(),
    max: z.int().nonnegative(),
  })
  .refine(({ min, max }) => min <= max, 'Protocol range must be ordered');
const MachineVersionInfoSchema = z.strictObject({
  ptahVersion: z.string(),
  protocol: MachineProtocolRangeSchema,
});
const MachineVersionsSchema = z.strictObject({
  local: MachineVersionInfoSchema,
  remote: MachineVersionInfoSchema.optional(),
});

export const MachineSecurityStateSchema = z
  .strictObject({
    revision: MachineSecurityRevisionSchema,
    profile: MachineSecurityProfileSchema.optional(),
    profileState: z.enum(['legacy', 'configured']),
    pairing: z.enum(['unpaired', 'paired', 're-pair-required']),
    trust: z.enum([
      'unverified',
      'pending-first-connect',
      'verified',
      'changed',
    ]),
    fingerprint: FingerprintSchema.optional(),
    cleanupOperationId: IdSchema.optional(),
    tunnel: z.enum(['normal', 'not-hardened', 'verified', 'cleanup-pending']),
    keyring: MachineKeyringStateSchema,
    credentialStorage: MachineCredentialStorageSchema,
    remoteRevocation: z.literal('unknown').optional(),
  })
  .refine(
    ({ profile, profileState }) =>
      (profileState === 'configured') === (profile !== undefined),
    { path: ['profile'], message: 'A configured machine must have a profile' },
  );

export const MachinesStatePayloadSchema = z.strictObject({
  machineId: IdSchema,
  state: z.enum(MACHINE_CONNECTION_STATES),
  nextRetryAt: z.int().nonnegative().optional(),
  versions: MachineVersionsSchema.optional(),
  lastSeenAt: z.int().nonnegative().optional(),
  reason: z.enum(MACHINE_STATE_REASONS).optional(),
  security: MachineSecurityStateSchema.optional(),
});
export type MachinesStatePayload = z.infer<typeof MachinesStatePayloadSchema>;

export const MachinesSecurityStatePayloadSchema =
  MachinesStatePayloadSchema.extend({
    security: MachineSecurityStateSchema,
  });

export const MachineProfileSummarySchema =
  MachinesSecurityStatePayloadSchema.omit({
    reason: true,
  }).extend({
    alias: SshAliasSchema,
    displayName: z.string(),
  });
export const MachinesProfileApplyResultSchema = z.discriminatedUnion('status', [
  z.strictObject({
    status: z.literal('applied'),
    machine: MachineProfileSummarySchema,
  }),
  z.strictObject({
    status: z.enum([
      'stale',
      'trust-required',
      'fingerprint-mismatch',
      'cleanup-pending',
    ]),
  }),
]);

const MachineRemoteRevocationSchema = z.discriminatedUnion('status', [
  z.strictObject({ status: z.enum(['not-attempted', 'revoked', 'unknown']) }),
  z.strictObject({ status: z.literal('failed'), tokenId: IdSchema }),
]);
const PairingCompensationSchema = z.strictObject({
  remoteRevocation: MachineRemoteRevocationSchema,
  localCleanup: z.enum(['not-needed', 'removed', 'failed']),
});
export const MachinesProfilePairResultSchema = z.discriminatedUnion('status', [
  z.strictObject({
    status: z.literal('paired'),
    machine: MachineProfileSummarySchema,
  }),
  z.strictObject({
    status: z.literal('rejected-grant'),
    reason: z.enum(['worker-mismatch', 'workspace-mismatch']),
    expectedWorkspaceIds: NonEmptyWorkspaceIdsSchema,
    grantedWorkspaceIds: WorkspaceIdsSchema,
    compensation: PairingCompensationSchema,
  }),
  z.strictObject({
    status: z.literal('inventory-changed'),
    compensation: PairingCompensationSchema.optional(),
  }),
  z.strictObject({
    status: z.literal('commit-failed'),
    compensation: PairingCompensationSchema,
  }),
  z.strictObject({
    status: z.literal('stale'),
    compensation: PairingCompensationSchema.optional(),
  }),
  z.strictObject({
    status: z.literal('exchange-unknown'),
    compensation: PairingCompensationSchema,
  }),
  z.strictObject({
    status: z.enum([
      'trust-required',
      'cleanup-pending',
      'storage-blocked',
      'tunnel-required',
      'code-rejected',
      'operator-unavailable',
      'worker-unreachable',
      'incompatible-worker',
      'acknowledgement-required',
      'busy',
      'invalid-selection',
    ]),
  }),
]);

export const MachinesProfileRemoveResultSchema = z.discriminatedUnion(
  'status',
  [
    z.strictObject({
      status: z.literal('removed'),
      hadCredential: z.boolean(),
      revokedOnWorker: z.boolean(),
      revokeAttempted: z.boolean(),
      remoteRevocation: z.enum([
        'not-attempted',
        'revoked',
        'failed',
        'unknown',
      ]),
      tunnelCleanup: MachineTunnelCleanupOutcomeSchema,
    }),
    z.strictObject({
      status: z.literal('cleanup-pending'),
      cleanup: PendingTunnelCleanupSchema,
    }),
    z.strictObject({
      status: z.enum(['stale', 'trust-required', 'local-delete-failed']),
    }),
  ],
);

export type MachinesDraftCreateParams = z.infer<
  typeof MachinesDraftCreateParamsSchema
>;
export type MachinesDraftUpdateParams = z.infer<
  typeof MachinesDraftUpdateParamsSchema
>;
export type MachinesDraftCancelParams = z.infer<
  typeof MachinesDraftCancelParamsSchema
>;
export type MachinesHostKeyObserveParams = z.infer<
  typeof MachinesHostKeyObserveParamsSchema
>;
export type MachinesHostKeyObserveResult = z.infer<
  typeof MachinesHostKeyObserveResultSchema
>;
export type MachinesHostKeyConfirmParams = z.infer<
  typeof MachinesHostKeyConfirmParamsSchema
>;
export type MachinesHostKeyConfirmResult = z.infer<
  typeof MachinesHostKeyConfirmResultSchema
>;
export type MachinesTunnelInstallParams = z.infer<
  typeof MachinesTunnelInstallParamsSchema
>;
export type MachinesTunnelInstallResult = z.infer<
  typeof MachinesTunnelInstallResultSchema
>;
export type MachinesTunnelCleanupParams = z.infer<
  typeof MachinesTunnelCleanupParamsSchema
>;
export type MachinesTunnelCleanupResult = z.infer<
  typeof MachinesTunnelCleanupResultSchema
>;
export type MachinesInventoryParams = z.infer<
  typeof MachinesInventoryParamsSchema
>;
export type MachinesInventoryResult = z.infer<
  typeof MachinesInventoryResultSchema
>;
export type MachinesStoragePreflightParams = z.infer<
  typeof MachinesStoragePreflightParamsSchema
>;
export type MachinesStoragePreflightResult = z.infer<
  typeof MachinesStoragePreflightResultSchema
>;
export type MachinesProfileApplyParams = z.infer<
  typeof MachinesProfileApplyParamsSchema
>;
export type MachinesProfileApplyResult = z.infer<
  typeof MachinesProfileApplyResultSchema
>;
export type MachinesProfileAddParams = z.infer<
  typeof MachinesProfileAddParamsSchema
>;
export type MachinesProfilePairParams = z.infer<
  typeof MachinesProfilePairParamsSchema
>;
export type MachinesProfilePairViaSshParams = z.infer<
  typeof MachinesProfilePairViaSshParamsSchema
>;
export type MachinesProfilePairResult = z.infer<
  typeof MachinesProfilePairResultSchema
>;
export type MachinesProfileRemoveParams = z.infer<
  typeof MachinesProfileRemoveParamsSchema
>;
export type MachinesProfileRemoveResult = z.infer<
  typeof MachinesProfileRemoveResultSchema
>;
export type MachineSecurityState = z.infer<typeof MachineSecurityStateSchema>;
export type MachinesSecurityStatePayload = z.infer<
  typeof MachinesSecurityStatePayloadSchema
>;

/** Params schema per method, for the Electron handler's first-line parse. */
export const MACHINES_RPC_PARAMS_SCHEMAS = {
  'machines:list': MachinesListParamsSchema,
  'machines:sshAliases': MachinesSshAliasesParamsSchema,
  'machines:add': MachinesAddParamsSchema,
  'machines:pair': MachinesPairParamsSchema,
  'machines:pairViaSsh': MachinesPairViaSshParamsSchema,
  'machines:remove': MachinesRemoveParamsSchema,
  'machines:retry': MachinesRetryParamsSchema,
  'machines:readiness': MachinesReadinessParamsSchema,
  'machines:workspaces': MachinesWorkspacesParamsSchema,
  'machines:sessions': MachinesSessionsParamsSchema,
  'machines:session.attach': MachinesSessionAttachParamsSchema,
  'machines:session.detach': MachinesSessionDetachParamsSchema,
  'machines:session.replay': MachinesSessionReplayParamsSchema,
  'machines:session.start': MachinesSessionStartParamsSchema,
  'machines:session.continue': MachinesSessionContinueParamsSchema,
  'machines:session.stop': MachinesSessionStopParamsSchema,
  'machines:permission.respond': MachinesPermissionRespondParamsSchema,
  'machines:chat': MachinesChatParamsSchema,
  'machines:draft.create': MachinesDraftCreateParamsSchema,
  'machines:draft.update': MachinesDraftUpdateParamsSchema,
  'machines:draft.cancel': MachinesDraftCancelParamsSchema,
  'machines:draft.save': MachinesDraftSaveParamsSchema,
  'machines:hostKey.observe': MachinesHostKeyObserveParamsSchema,
  'machines:hostKey.confirm': MachinesHostKeyConfirmParamsSchema,
  'machines:tunnel.install': MachinesTunnelInstallParamsSchema,
  'machines:tunnel.cleanup': MachinesTunnelCleanupParamsSchema,
  'machines:inventory': MachinesInventoryParamsSchema,
  'machines:storage.preflight': MachinesStoragePreflightParamsSchema,
  'machines:profile.apply': MachinesProfileApplyParamsSchema,
} as const satisfies {
  [Method in MachinesRpcMethodName]: z.ZodType<
    MachinesRpcMethodRegistry[Method]['params']
  >;
};
