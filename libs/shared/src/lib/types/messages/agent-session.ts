import { z } from 'zod';
import type { EffortLevel } from '../ai-provider.types';

/**
 * How a child session got its model or effort: `pin` is an explicit value from
 * the parent call, `model` is a valid answer of the decision model, `ranking`
 * is the deterministic rule, and `default` is the host default.
 */
export const CHILD_SETTING_SOURCES = [
  'pin',
  'model',
  'ranking',
  'default',
] as const;
export type ChildSettingSource = (typeof CHILD_SETTING_SOURCES)[number];

/**
 * Payload describing a child chat session started by a parent session with
 * `ptah_session_start` (TASK_2026_584).
 *
 * The backend pushes it to the webview when the child's tab should open, and
 * returns it from `chat:agent-sessions` so a (re)loaded webview can adopt the
 * tabs of children that are still live. The webview adopts it into the panel
 * that holds `parentTabId`; every other panel ignores it.
 */
export interface AgentSessionOpenedPayload {
  /** Child tab id: the stream key the child's events are routed by. */
  readonly tabId: string;
  /** Child SDK session id once resolved; `null` in the live push. */
  readonly sessionId: string | null;
  /** The parent's tab id (its MCP routing id). */
  readonly parentTabId: string;
  /** The parent's SDK session id, when it is known. */
  readonly parentSessionId: string | null;
  /** Workspace root the child belongs to: the tab partition and sidebar group. */
  readonly workspaceRoot: string;
  /** The child's git worktree, its working directory. */
  readonly worktreePath: string;
  readonly branch: string;
  readonly label: string;
  readonly taskId?: string;
  /** The task text shown as the first user turn of the child tab. */
  readonly displayPrompt: string;
  /** Epoch milliseconds the child was started at. */
  readonly startedAt: number;
  /** Resolved model id. Absent when the host default applies and its id is unknown. */
  readonly model?: string;
  /** Resolved effort. Absent when the host default applies. */
  readonly effort?: EffortLevel;
  readonly modelSource?: ChildSettingSource;
  readonly effortSource?: ChildSettingSource;
}

const startupRevision = z.number().int().nonnegative();
const startupIdentity = {
  revision: startupRevision,
  childSessionId: z.string().uuid(),
  workspaceRoot: z.string().min(1),
};
const rollback = z
  .array(
    z.object({
      step: z.string(),
      ok: z.boolean(),
      detail: z.string().optional(),
      phase: z.string().optional(),
      status: z.enum(['done', 'failed', 'skipped']).optional(),
      resource: z.string().optional(),
    }),
  )
  .readonly()
  .optional();

const startupRow = z.object({
  ...startupIdentity,
  label: z.string(),
  branch: z.string(),
  startedAt: z.string(),
  state: z.discriminatedUnion('kind', [
    z.object({
      kind: z.literal('queued'),
      reason: z.enum(['memory', 'slot']),
      detail: z.string(),
    }),
    z.object({
      kind: z.literal('provisioning'),
      stage: z.enum(['routing', 'checkout', 'provider']),
    }),
    z.object({
      kind: z.literal('failed'),
      detail: z.string(),
      refusal: z.string(),
      rollback,
    }),
    z.object({
      kind: z.literal('reconciliation-required'),
      detail: z.string(),
      worktree: z
        .object({
          branch: z.string(),
          worktreePath: z.string(),
          baseSha: z.string(),
        })
        .optional(),
      rollback,
    }),
  ]),
});

export type AgentSessionStartupRow = Readonly<z.infer<typeof startupRow>>;

export interface AgentSessionStartupSnapshot {
  readonly revision: number;
  readonly rows: readonly AgentSessionStartupRow[];
}

export const agentSessionStartupUpdateSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('changed'), row: startupRow }),
  z.object({ kind: z.literal('removed'), ...startupIdentity }),
]);

export type AgentSessionStartupUpdate = z.infer<
  typeof agentSessionStartupUpdateSchema
>;

/**
 * Why the renderer kept a finished child's tab open when asked to close it
 * (`agentSession:closeTabs`). The close never loses data: a tab with unsent
 * input, a live turn, queued follow-ups or background work stays open.
 */
export const CHILD_TAB_CLOSE_SKIP_REASONS = [
  'live-turn',
  'unsent-input',
  'queued-message',
  'background-work',
  'permission-prompt',
  'command-center',
  'session-mismatch',
  'other-status',
  'close-rejected',
  'close-error',
  'invalid-request',
  'safe-to-close',
] as const;

export type ChildTabCloseSkipReason =
  (typeof CHILD_TAB_CLOSE_SKIP_REASONS)[number];

/** One tab of an `agentSession:closeTabs` request. */
export type AgentSessionCloseTabTarget =
  | {
      /** Probe only. Older renderers reject this shape because sessionId is absent. */
      readonly checkSessionId: string | null;
      readonly tabId: string;
    }
  | {
      /** The child's tab id (its child session id). */
      readonly tabId: string;
      /** The child's SDK session id, when known; a tab bound to another id is kept. */
      readonly sessionId: string | null;
    };

/**
 * Backend → Frontend: close the renderer tabs of finished child sessions that
 * `ptah_session_clear_finished` cleared with `closeTabs: true`. The renderer
 * answers with the `session:childTabsCloseResult` RPC, one result per tab.
 */
export interface AgentSessionCloseTabsPayload {
  readonly requestId: string;
  readonly tabs: readonly AgentSessionCloseTabTarget[];
}

/** Per-tab outcome of a close request. `not-open`: this renderer has no such tab. */
export type ChildTabCloseResult =
  | { readonly tabId: string; readonly outcome: 'closed' | 'not-open' }
  | {
      readonly tabId: string;
      readonly outcome: 'skipped';
      readonly reason: ChildTabCloseSkipReason;
    };
