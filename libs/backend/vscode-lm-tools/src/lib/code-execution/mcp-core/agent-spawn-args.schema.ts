import { z } from 'zod';
import {
  OUTCOME_TASK_KINDS,
  SYSTEM_CLI_TYPES,
  isGeminiConnectionId,
  laneDeliverablesPlanRefusal,
  type GeminiConnectionId,
  type ProviderAccountSelection,
  type SystemCliType,
} from '@ptah-extension/shared';
import { ProviderAccountSelectionSchema, PhaseDispatchSchema } from '@ptah-extension/shared/schemas';
import { PhaseHintsSchema } from '@ptah-extension/lane-routing';

export const MAX_TASK_LENGTH = 100 * 1024;

/**
 * The one system lane whose spawn takes an account selection. Codex accounts
 * share the account vocabulary but have no lane contract yet.
 */
export const AGENT_SPAWN_ACCOUNT_CLI =
  'claude' as const satisfies SystemCliType;

/** The spawn fields an account refusal depends on, in either casing. */
export interface AgentSpawnAccountInput {
  readonly cli?: string;
  readonly ptahCliId?: string;
  readonly resumeSessionId?: string;
  readonly accountSelection?: ProviderAccountSelection;
}

/**
 * Refuse an account selection the spawn cannot honour, before anything runs.
 * Returns the reason, or `undefined` when the spawn may proceed.
 *
 * - The selection applies to `cli: 'claude'` only, never to a Ptah CLI
 *   provider or an auto-detected lane.
 * - A resume never takes a named account: the resumed session keeps the
 *   account stored with it. Ambient on resume is checked by the runtime's
 *   resume gate against that stored binding, which refuses a bound session.
 *
 * An accepted selection is forwarded on `SpawnAgentRequest.accountSelection`.
 * Ambient keeps the existing Claude login. Omitted follows the workspace's
 * stored lane account when one is set, otherwise the existing Claude login
 * (`AgentProcessManager.laneAccountAdmission`). A named selection on a
 * fresh `claude` spawn is admitted by the runtime (`AgentProcessManager`),
 * which refuses the spawn when that account cannot be proved.
 */
export function agentSpawnAccountRefusal(
  input: AgentSpawnAccountInput,
): string | undefined {
  const selection = input.accountSelection;
  if (selection === undefined) return undefined;
  // Truthiness matches the spawn paths: an empty id selects no Ptah CLI lane
  // and an empty resume id resumes nothing.
  if (input.ptahCliId || input.cli !== AGENT_SPAWN_ACCOUNT_CLI) {
    return `accountSelection applies only to cli "${AGENT_SPAWN_ACCOUNT_CLI}" lanes, not to Ptah CLI agents, auto-detected lanes or other CLIs.`;
  }
  if (selection.kind === 'named' && input.resumeSessionId) {
    return 'a resumed lane keeps the account stored with its session; omit accountSelection when resuming.';
  }
  // Ambient, omitted, or named on a fresh claude spawn: the runtime admits it.
  return undefined;
}

/** The one system lane whose spawn takes a native Gemini connection. */
export const AGENT_SPAWN_NATIVE_CONNECTION_CLI =
  'antigravity' as const satisfies SystemCliType;

/** The connections a spawn may name; the shared `GeminiConnectionId` set. */
export const AGENT_SPAWN_NATIVE_CONNECTION_IDS = [
  'antigravity-cli',
  'gemini-api',
] as const satisfies readonly GeminiConnectionId[];

/**
 * Refuse a `nativeConnectionId` the spawn cannot honour (D-12: one credential
 * per provider, no fallback). Returns the reason, or `undefined` when the
 * spawn may proceed.
 *
 * The connection applies to an explicit `cli: 'antigravity'` lane only. A Ptah
 * CLI, auto-detected or other-CLI lane would drop it and run on a different
 * credential, so it is refused instead. The value is never echoed: an untyped
 * caller may have put a secret in it.
 */
export function agentSpawnConnectionRefusal(input: {
  readonly cli?: string;
  readonly ptahCliId?: string;
  readonly nativeConnectionId?: unknown;
}): string | undefined {
  if (input.nativeConnectionId === undefined) return undefined;
  if (!isGeminiConnectionId(input.nativeConnectionId)) {
    return `nativeConnectionId must be one of ${AGENT_SPAWN_NATIVE_CONNECTION_IDS.join(', ')}.`;
  }
  if (input.ptahCliId || input.cli !== AGENT_SPAWN_NATIVE_CONNECTION_CLI) {
    return `nativeConnectionId applies only to cli "${AGENT_SPAWN_NATIVE_CONNECTION_CLI}" lanes, not to Ptah CLI agents, auto-detected lanes or other CLIs.`;
  }
  return undefined;
}

/**
 * Deliverable paths one spawn may declare (TASK_2026_515).
 *
 * Bounded because every entry costs one filesystem check when the lane ends,
 * and a lane asked for twenty separate files is a lane that should have been
 * two lanes.
 */
export const MAX_DELIVERABLES = 20;

/**
 * Longest `effort` string a spawn may carry (TASK_2026_597). The longest real
 * level is six characters; the bound keeps an arbitrary value out of the
 * `Lane policy` log line, which echoes an ignored effort.
 */
export const MAX_EFFORT_LENGTH = 32;

/** Longest `routeId` accepted on a spawn `route` object (FA5). */
export const MAX_ROUTE_ID_LENGTH = 64;

/**
 * Longest `phaseId` accepted on a spawn `route` object; matches
 * `PhaseSchema.id` in `route-decide-args.schema.ts`.
 */
export const MAX_ROUTE_PHASE_ID_LENGTH = 64;

export const AgentSpawnArgsSchema = z
  .object({
    task: z.string().min(1).max(MAX_TASK_LENGTH),
    cli: z.enum(SYSTEM_CLI_TYPES).optional(),
    ptahCliId: z.string().min(1).optional(),
    // Provider id only, never a key or env: `.strict()` rejects those.
    nativeConnectionId: z.enum(AGENT_SPAWN_NATIVE_CONNECTION_IDS).optional(),
    workingDirectory: z.string().optional(),
    timeout: z.number().int().nonnegative().optional(),
    files: z.array(z.string()).optional(),
    taskFolder: z.string().optional(),
    deliverables: z
      .array(z.string().min(1).max(1024))
      .max(MAX_DELIVERABLES)
      .optional(),
    model: z.string().optional(),
    modelTier: z.enum(['opus', 'sonnet', 'haiku']).optional(),
    resume_session_id: z.string().optional(),
    role: z.string().min(1).max(100).optional(),
    /** Rendered, host-resolved phase handoff (B1 contract). */
    phase: PhaseDispatchSchema.optional(),
    /** Optional host-resolved skills when no phase is selected. */
    skills: z.array(z.object({ name: z.string().min(1), path: z.string().min(1).optional(), text: z.string().min(1).optional() }).strict().refine(skill => !!skill.path || !!skill.text)).optional(),
    // Free string, not an enum: each CLI accepts its own scale, and the lane
    // spawn policy ignores a value its CLI does not take (R2.3 step 1).
    effort: z.string().min(1).max(MAX_EFFORT_LENGTH).optional(),
    // Task kind this lane is routed for (TASK_2026_646, SC-6). Copied onto the
    // tracked process info and from there onto the lane's outcome record;
    // absent when the spawn did not name one.
    taskKind: z.enum(OUTCOME_TASK_KINDS).optional(),
    // Accepted for compatibility and ignored. Routing attribution comes
    // only from host-verified routes.
    routingSource: z.enum(['model', 'ranking', 'pin']).optional(),
    // Route identity returned by `ptah_route_decide`, forwarded so the host
    // can stamp `routeFacts` on the lane record (FA5). Callers never set
    // `routeFacts` (rejected by `.strict()`).
    route: z
      .object({
        routeId: z.string().min(1).max(MAX_ROUTE_ID_LENGTH),
        phaseId: z.string().min(1).max(MAX_ROUTE_PHASE_ID_LENGTH),
      })
      .strict()
      .optional(),
    routingContext: PhaseHintsSchema.optional(),
    // Bypasses duplicate and memory gates; the fixed concurrent cap still applies.
    force: z.boolean().optional(),
    pinReason: z.string().trim().min(1).max(500).optional(),
    idempotencyKey: z.string().min(1).max(128).optional(),
    // Optional account route for a `claude` lane: ID or sentinel only, never
    // a path, env, token or owner (strict shared schema).
    accountSelection: ProviderAccountSelectionSchema.optional(),
    permission: z.enum(['plan', 'ask', 'auto-edit', 'yolo']).optional(),
    network: z.enum(['allow', 'deny']).optional(),
  })
  .strict()
  .superRefine((args, ctx) => {
    const refusal = agentSpawnAccountRefusal({
      cli: args.cli,
      ptahCliId: args.ptahCliId,
      resumeSessionId: args.resume_session_id,
      accountSelection: args.accountSelection,
    });
    if (refusal !== undefined) {
      ctx.addIssue({
        code: 'custom',
        path: ['accountSelection'],
        message: refusal,
      });
    }
    const connectionRefusal = agentSpawnConnectionRefusal(args);
    if (connectionRefusal !== undefined) {
      ctx.addIssue({
        code: 'custom',
        path: ['nativeConnectionId'],
        message: connectionRefusal,
      });
    }
    const planDeliverablesRefusal = laneDeliverablesPlanRefusal({
      permission: args.permission,
      deliverables: args.deliverables,
    });
    if (planDeliverablesRefusal !== undefined) {
      ctx.addIssue({
        code: 'custom',
        path: ['deliverables'],
        message: planDeliverablesRefusal,
      });
    }
  });
