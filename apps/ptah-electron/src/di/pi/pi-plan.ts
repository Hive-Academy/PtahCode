import { z } from 'zod';
import type { ProviderSessionPermission } from '@ptah-extension/provider-session-contracts';
import { SessionId, TabId } from '@ptah-extension/shared';
import { PiGateRefusal, type PiHostOperation } from './pi-gate';

const argumentsSchema = z.strictObject({
  plan: z.string().trim().min(1),
});

export type PiPlanInput = z.infer<typeof argumentsSchema>;

/** Permission mode a Pi chat enters after plan approval (matches Claude ExitPlanMode -> default/ask). */
export const PI_PLAN_APPROVED_MODE: ProviderSessionPermission = 'ask';

/** Plan-mode system prompt addition (44 words, max 60). */
export const PI_PLAN_MODE_INSTRUCTIONS =
  'You are in plan mode. Investigate the codebase using read-only tools only; do not edit files, run mutating commands, or start lanes. When ready, call ExitPlanMode with a clear Markdown plan describing the changes and verification steps, and wait for user approval before implementing.';

export const PI_PLAN_APPROVED_RESULT =
  'Plan approved by the user. You have left plan mode and may begin implementing the plan.';

export const piPlanTool = {
  name: 'ExitPlanMode' as const,
  description:
    'Present a Markdown implementation plan for user approval and leave plan mode.',
  parameters: z
    .record(z.string(), z.json())
    .parse(z.toJSONSchema(argumentsSchema, { target: 'draft-7' })),
  deferred: false,
};

/**
 * Match one model request to the live permission mode. The worker gets its
 * instructions and tools once, but the user can change the mode at any time.
 * A request without the plan tool (a sub-agent, compaction) stays unchanged.
 */
export function piPlanRequest(
  body: Record<string, unknown>,
  planning: boolean,
): Record<string, unknown> {
  const tools: unknown[] = Array.isArray(body['tools']) ? body['tools'] : [];
  const other = tools.filter((tool) => !planToolSchema.safeParse(tool).success);
  if (other.length === tools.length) return body;
  if (!planning) return { ...body, tools: other };
  const extend = (content: unknown) =>
    Array.isArray(content)
      ? [...content, { type: 'text', text: PI_PLAN_MODE_INSTRUCTIONS }]
      : [content, PI_PLAN_MODE_INSTRUCTIONS].filter(Boolean).join('\n\n');
  const messages: unknown[] = Array.isArray(body['messages'])
    ? body['messages']
    : [];
  const first = systemMessageSchema.safeParse(messages[0]);
  return first.success
    ? {
        ...body,
        messages: [
          { ...first.data, content: extend(first.data.content) },
          ...messages.slice(1),
        ],
      }
    : { ...body, system: extend(body['system']) };
}

export interface PiPlanApprovalDecision {
  readonly behavior: 'allow' | 'deny';
  readonly message?: string;
}

const systemMessageSchema = z.looseObject({
  role: z.enum(['system', 'developer']),
  content: z.unknown(),
});
/** The tool in an OpenAI or an Anthropic request body. */
const planToolSchema = z.union([
  z.looseObject({ name: z.literal(piPlanTool.name) }),
  z.looseObject({
    function: z.looseObject({ name: z.literal(piPlanTool.name) }),
  }),
]);

export interface PiPlanPorts {
  /** Live permission mode of this Pi chat, derived by the host. */
  getMode(): ProviderSessionPermission;
  /** Show the existing plan approval card in the chat's active tab and await a decision. */
  askPlan(
    input: PiPlanInput,
    signal: AbortSignal,
  ): Promise<PiPlanApprovalDecision>;
  /** Change only this Pi chat's permission mode after the user approves the plan. */
  setMode(mode: ProviderSessionPermission): Promise<void> | void;
}

export interface PiPlanTabContext {
  readonly runId: string;
  readonly requestId: string;
  readonly currentTab?: (sessionId: SessionId) => string | undefined;
  readonly waitForUser?: <T>(wait: () => Promise<T>) => Promise<T>;
  readonly askPiPlan: (
    input: Record<string, unknown>,
    toolUseId: string,
    sessionId: SessionId,
    signal: AbortSignal,
    tabId: TabId,
  ) => Promise<PiPlanApprovalDecision>;
}

/** Resolve the host-owned tab and pause turn/call deadlines while waiting for plan approval. */
export function createPiPlanAsk(
  context: PiPlanTabContext,
): PiPlanPorts['askPlan'] {
  return async (input, signal) => {
    signal.throwIfAborted();
    const sessionId = SessionId.safeParse(context.runId);
    const tab = sessionId && context.currentTab?.(sessionId);
    if (!sessionId || !tab || !TabId.validate(tab) || !context.waitForUser) {
      throw new PiGateRefusal(
        'failed',
        'No active chat tab for this plan approval.',
      );
    }
    return context.waitForUser(() =>
      context.askPiPlan(input, context.requestId, sessionId, signal, tab),
    );
  };
}

function assertPlanMode(mode: ProviderSessionPermission): void {
  if (mode !== 'plan') {
    throw new PiGateRefusal(
      'failed',
      'ExitPlanMode is only available in plan mode.',
    );
  }
}

export function piPlanOperation(ports: PiPlanPorts): PiHostOperation<string> {
  return {
    kind: 'read',
    async prepare(input, check) {
      assertPlanMode(ports.getMode());
      const args = argumentsSchema.safeParse(input);
      if (!args.success) {
        throw new PiGateRefusal(
          'failed',
          'Supply a non-empty Markdown plan in the plan field.',
        );
      }
      check();
      return {
        card: args.data,
        async execute(recheck, signal) {
          recheck();
          if (signal.aborted) {
            throw new PiGateRefusal(
              'cancelled',
              'Plan approval was cancelled.',
            );
          }
          assertPlanMode(ports.getMode());

          let response: PiPlanApprovalDecision;
          try {
            response = await ports.askPlan(args.data, signal);
          } catch (error) {
            if (error instanceof PiGateRefusal) throw error;
            if (signal.aborted) {
              throw new PiGateRefusal(
                'cancelled',
                'Plan approval was cancelled.',
              );
            }
            throw new PiGateRefusal(
              'failed',
              'Plan approval could not be completed.',
            );
          }

          if (signal.aborted) {
            throw new PiGateRefusal(
              'cancelled',
              'Plan approval was cancelled.',
            );
          }

          if (response.behavior !== 'allow') {
            const reason = response.message?.trim();
            throw new PiGateRefusal(
              'failed',
              reason
                ? `Plan rejected. Stay in plan mode. ${reason}`
                : 'Plan rejected by user. Stay in plan mode and revise the plan.',
            );
          }

          recheck();
          assertPlanMode(ports.getMode());

          try {
            await ports.setMode(PI_PLAN_APPROVED_MODE);
          } catch (error) {
            if (error instanceof PiGateRefusal) throw error;
            if (signal.aborted) {
              throw new PiGateRefusal(
                'cancelled',
                'Plan approval was cancelled.',
              );
            }
            throw new PiGateRefusal(
              'failed',
              'Plan was approved, but leaving plan mode failed. Stay in plan mode and try again.',
            );
          }

          recheck();
          if (signal.aborted) {
            throw new PiGateRefusal(
              'cancelled',
              'Plan approval was cancelled.',
            );
          }
          return PI_PLAN_APPROVED_RESULT;
        },
      };
    },
  };
}
