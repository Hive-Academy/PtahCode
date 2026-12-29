import { randomUUID } from 'node:crypto';
import { isAbsolute } from 'node:path';
import { z } from 'zod';
import type {
  ProviderApprovalSink,
  ProviderSessionPermission,
} from '@ptah-extension/provider-session-contracts';

export type PiOperationKind =
  | 'read'
  | 'file'
  | 'shell'
  | 'ordinary'
  | 'lane'
  | 'session'
  | 'schedule'
  | 'forbidden';
type Decision = 'allow' | 'prompt' | 'deny';
const modes: readonly ProviderSessionPermission[] = [
  'plan',
  'ask',
  'auto-edit',
  'yolo',
];
const decisions: Record<PiOperationKind, readonly Decision[]> = {
  read: ['allow', 'allow', 'allow', 'allow'],
  file: ['deny', 'prompt', 'allow', 'allow'],
  shell: ['deny', 'prompt', 'prompt', 'allow'],
  ordinary: ['deny', 'prompt', 'prompt', 'allow'],
  lane: ['deny', 'prompt', 'prompt', 'allow'],
  session: ['deny', 'prompt', 'prompt', 'allow'],
  schedule: ['deny', 'deny', 'deny', 'allow'],
  forbidden: ['deny', 'deny', 'deny', 'deny'],
};

export interface PiGateAuthority {
  sessionId: string;
  threadId: string;
  generation: number;
  turnId: string;
  revision: number;
  mode: ProviderSessionPermission;
  capability: 'read-only' | 'privileged';
}

/** The host tracks the original turn and chat even after normal worker eviction. */
export type PiLaneLeaseState =
  | 'valid'
  | 'stopped'
  | 'closed'
  | 'disabled'
  | 'mode-changed'
  | 'capability-changed'
  | 'revoked';

/** Built only by the trusted host resolver, after resolving the final direct or deferred target. */
export interface PiPreparedOperation<T> {
  card: Readonly<Record<string, unknown>>;
  /** Show the card in auto-edit mode too. */
  confirm?: boolean;
  execute(
    check: () => void,
    signal: AbortSignal,
    lease?: () => void,
  ): Promise<T>;
  dispose?(): Promise<void>;
}

/** A call that a limited child session cannot run without a human. */
export interface PiCallLimit {
  reason: string;
  /** How long the prompt waits. `0` refuses the call without a prompt. */
  windowMs: number;
}

/** Read live before the prompt and again before the effect. */
export type PiCallLimiter = (
  tool: string,
  input: unknown,
  card: Readonly<Record<string, unknown>>,
) => PiCallLimit | undefined;

export interface PiHostOperation<T> {
  kind: PiOperationKind;
  prepare(input: unknown, check: () => void): Promise<PiPreparedOperation<T>>;
}

export class PiGateRefusal extends Error {
  constructor(
    readonly outcome: 'failed' | 'denied' | 'cancelled',
    message: string,
  ) {
    super(message);
  }
}
export class PiModeChanged extends PiGateRefusal {
  constructor() {
    super(
      'failed',
      'The permission mode changed. You can repeat this tool call under the new mode.',
    );
  }
}

function denied(): never {
  throw new Error('Pi tool call denied');
}

const permission = z.enum(['plan', 'ask', 'auto-edit', 'yolo']);
const instruction = z.object({
  childConsent: z.string().optional(),
  childGeneration: z.number().int().positive().optional(),
  action: z.enum([
    'spawn',
    'resume',
    'message',
    'start',
    'send',
    'stop',
    'close',
  ]),
  target: z.string().min(1),
  targetId: z.string().min(1).optional(),
  configuredAgent: z
    .object({
      name: z.string().min(1),
      providerId: z.string().min(1),
      credentialSource: z.enum(['instance', 'shared-connection']),
      updatedAt: z.number(),
      model: z.string().min(1),
      modelTier: z.enum(['opus', 'sonnet', 'haiku']),
    })
    .readonly()
    .optional(),
  folder: z.string().refine(isAbsolute),
  instruction: z.string().min(1),
  effectiveMode: permission,
  proposedMode: permission.optional(),
  network: z.boolean(),
  separateLaneSpending: z.boolean(),
  options: z
    .object({
      model: z.string().min(1).optional(),
      modelTier: z.enum(['opus', 'sonnet', 'haiku']).optional(),
      effort: z.string().min(1).optional(),
      role: z.string().min(1).optional(),
      files: z.array(z.string()).readonly().optional(),
      deliverables: z.array(z.string()).readonly().optional(),
      taskFolder: z.string().min(1).optional(),
      timeout: z.number().finite().optional(),
    })
    .strict()
    .readonly()
    .optional(),
});

/** Host resolution supplies the actual routed mode and live owner-checked target. */
export type PiInstructionCard = z.infer<typeof instruction>;

function checkInstruction(
  kind: PiOperationKind,
  mode: ProviderSessionPermission,
  card: Readonly<Record<string, unknown>>,
) {
  if (kind !== 'lane' && kind !== 'session') return;
  const data = instruction.parse(card);
  if (data.target === 'ptah-cli') {
    if (!data.configuredAgent || !data.targetId) denied();
  } else if (data.configuredAgent) denied();
  if (
    ['send', 'message', 'resume', 'stop', 'close'].includes(data.action) &&
    !data.targetId
  )
    denied();
  if (kind === 'session') {
    if (
      !['start', 'send', 'stop', 'close'].includes(data.action) ||
      (data.action === 'start' && data.targetId !== undefined) ||
      data.separateLaneSpending !== ['start', 'send'].includes(data.action) ||
      modes.indexOf(data.effectiveMode) > modes.indexOf(mode)
    )
      denied();
  } else {
    if (
      !['spawn', 'resume', 'message'].includes(data.action) ||
      !data.separateLaneSpending
    )
      denied();
    if (data.action === 'spawn' && data.proposedMode !== data.effectiveMode)
      denied();
  }
  return data.configuredAgent;
}

function approvalInput(
  kind: PiOperationKind,
  card: PiPreparedOperation<unknown>['card'],
) {
  const visible = structuredClone(card);
  if (kind === 'lane') {
    const data = instruction.parse(card);
    // The card names the default itself, so the renderer adds nothing to an input.
    return data.action === 'spawn' &&
      !data.options?.model &&
      !data.configuredAgent
      ? { ...visible, model: 'agent default' }
      : visible;
  }
  if (kind !== 'session') return visible;
  const {
    childConsent: _consent,
    childGeneration: _generation,
    ...fields
  } = visible;
  if (fields['action'] === 'stop' || fields['action'] === 'close')
    return fields;
  return {
    ...fields,
    model: instruction.parse(card).options?.model ?? 'agent default',
    ...(fields['action'] === 'send' && {
      delivery: 'only when the child is idle',
    }),
  };
}

/** One instance per host-admitted turn. Abort lifetime on turn/session/worker loss. */
export class PiGate {
  private readonly seen = new Set<string>();
  private readonly sessionId: string;
  private readonly threadId: string;
  private readonly generation: number;
  private readonly turnId: string;

  constructor(
    private readonly current: () => PiGateAuthority | undefined,
    private readonly lifetime: AbortSignal,
    private readonly approvals: ProviderApprovalSink | undefined,
    private readonly laneState: (
      approved: Readonly<PiGateAuthority>,
    ) => PiLaneLeaseState,
    private readonly limit?: PiCallLimiter,
  ) {
    const initial = current() ?? denied();
    this.sessionId = initial.sessionId;
    this.threadId = initial.threadId;
    this.generation = initial.generation;
    this.turnId = initial.turnId;
  }

  async call<T>(
    callId: string,
    tool: string,
    input: unknown,
    signal: AbortSignal,
    resolve: (name: string) => PiHostOperation<T> | undefined,
    approvals = this.approvals,
    modeSignal?: AbortSignal,
  ): Promise<T> {
    const live = AbortSignal.any([signal, this.lifetime]);
    live.throwIfAborted();
    const authority = this.current() ?? denied();
    const { revision, mode, capability } = authority;
    const approved = Object.freeze({ ...authority });
    if (
      !Number.isSafeInteger(this.generation) ||
      !this.sessionId ||
      !this.threadId ||
      !this.turnId ||
      !Number.isSafeInteger(revision) ||
      !modes.includes(mode) ||
      !['privileged', 'read-only'].includes(capability) ||
      !callId ||
      callId.length > 256 ||
      this.seen.size >= 4096 ||
      this.seen.has(callId)
    )
      denied();
    this.seen.add(callId);
    if (
      // Only the catalog names of the browser and code tools can run. A name
      // with two underscores belongs to the user's own MCP server.
      /^(?:ptah_)?approval_prompt$|^browser(?:_(?!.*__|_)|$)|^ptah_execute_code$/.test(
        tool,
      )
    )
      denied();
    const operation = resolve(tool) ?? denied();
    const policySignal =
      modeSignal && operation.kind !== 'read'
        ? AbortSignal.any([live, modeSignal])
        : live;
    const checkPolicy = () => {
      policySignal.throwIfAborted();
      const now = this.current();
      if (
        !now ||
        now.sessionId !== this.sessionId ||
        now.threadId !== this.threadId ||
        now.generation !== this.generation ||
        now.turnId !== this.turnId ||
        (operation.kind !== 'read' &&
          (now.revision !== revision ||
            now.mode !== mode ||
            now.capability !== capability))
      )
        denied();
    };
    checkPolicy();
    if (mode === 'plan' && operation.kind !== 'read')
      throw new PiGateRefusal(
        'failed',
        'This operation is not allowed in plan mode.',
      );
    const decision = decisions[operation.kind]?.[modes.indexOf(mode)];
    if (
      !decision ||
      decision === 'deny' ||
      (decision === 'prompt' && !approvals) ||
      (capability === 'read-only' && operation.kind !== 'read')
    )
      denied();
    if (
      operation.kind === 'lane' &&
      typeof input === 'object' &&
      input &&
      'configuredAgent' in input
    )
      denied();
    const snapshot = JSON.stringify(input);
    if (
      typeof snapshot !== 'string' ||
      Buffer.byteLength(snapshot) > 1024 * 1024
    )
      throw new PiGateRefusal(
        'failed',
        'Tool input exceeds 1 MiB. Split the request.',
      );
    const check = () => {
      checkPolicy();
      if (JSON.stringify(input) !== snapshot) denied();
    };
    const prepared = await operation.prepare(JSON.parse(snapshot), check);
    try {
      const presented = JSON.stringify(prepared.card);
      const findLimit = () =>
        this.limit?.(tool, JSON.parse(snapshot), prepared.card);
      const limited = findLimit();
      if (limited && (limited.windowMs <= 0 || !approvals))
        throw new PiGateRefusal('failed', limited.reason);
      let approvedByUser = false;
      const checkCommit = () => {
        check();
        if (JSON.stringify(prepared.card) !== presented) denied();
        // A limit can start, or a path can change, after the first check.
        const late = approvedByUser ? undefined : findLimit();
        if (late) throw new PiGateRefusal('failed', late.reason);
      };
      check();
      const agent = checkInstruction(operation.kind, mode, prepared.card);
      const singleLine = (value: string) =>
        value.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, '').trim();
      const title = agent
        ? `${tool} — ${singleLine(agent.name)} (${singleLine(agent.providerId)}, ${agent.credentialSource === 'instance' ? "agent's own key" : 'shared connection'})`
        : tool;
      if (
        limited ||
        decision === 'prompt' ||
        (prepared.confirm && mode === 'auto-edit')
      ) {
        if (!approvals) denied();
        const controller = new AbortController();
        const pending = AbortSignal.any([policySignal, controller.signal]);
        const timer = setTimeout(
          () =>
            controller.abort(
              limited && new PiGateRefusal('failed', limited.reason),
            ),
          Math.min(limited?.windowMs ?? 120_000, 120_000),
        );
        let onAbort: () => void = () => undefined;
        try {
          const cancelled = new Promise<never>((_, reject) => {
            onAbort = () =>
              reject(
                pending.reason instanceof PiGateRefusal
                  ? pending.reason
                  : new Error('Pi approval cancelled'),
              );
            pending.addEventListener('abort', onAbort, { once: true });
          });
          const reply = await Promise.race([
            cancelled,
            approvals.request(
              {
                requestId: randomUUID(),
                toolCallId: callId,
                title,
                kind: operation.kind,
                input: {
                  ...approvalInput(operation.kind, prepared.card),
                  chatMode: mode,
                },
              },
              pending,
            ),
          ]);
          pending.throwIfAborted();
          if (reply === 'cancel')
            throw new PiGateRefusal('cancelled', 'Approval cancelled');
          if (reply !== 'accept' && reply !== 'acceptForSession')
            throw new PiGateRefusal('denied', 'Permission denied');
          approvedByUser = true;
        } finally {
          clearTimeout(timer);
          pending.removeEventListener('abort', onAbort);
          controller.abort();
        }
      }
      checkCommit();
      const lease = () => {
        if (
          (operation.kind !== 'lane' && operation.kind !== 'session') ||
          JSON.stringify(input) !== snapshot ||
          JSON.stringify(prepared.card) !== presented
        )
          denied();
        const state = this.laneState(approved);
        if (state !== 'valid') {
          const reason = {
            stopped: 'user stopped the turn',
            closed: 'chat closed',
            disabled: 'Pi disabled',
            'mode-changed': 'permission mode changed',
            'capability-changed': 'capability changed',
            revoked: 'approval revoked',
          }[state ?? 'revoked'];
          const error = new Error('Pi lane instruction refused: ' + reason);
          error.name = 'PiLaneLeaseError';
          throw error;
        }
      };
      // A dispatched fetch can finish reading its response. Each new network
      // request, including a redirect, still rechecks the approved policy.
      const execution =
        tool === 'WebFetch' && operation.kind === 'ordinary'
          ? live
          : policySignal;
      return await prepared.execute(checkCommit, execution, lease);
    } finally {
      await prepared.dispose?.();
    }
  }
}
