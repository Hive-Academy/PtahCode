import { deferred } from './pi-isolation';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import type { ProviderSessionEventBody } from '@ptah-extension/provider-session-contracts';
import { PiGateRefusal, type PiHostOperation } from './pi-gate';
import type { PiOperation, PiRuntimePorts } from './pi-runtime';
import { PI_NATIVE_TOOLS } from './pi-protocol';
import type { PiTokenCounts } from './pi-inference';

const args = z.strictObject({
  description: z.string().trim().min(1),
  prompt: z.string().trim().min(1),
  subagent_type: z.string().trim().min(1).optional(),
});
export const piAgentTool = {
  name: 'Agent',
  description:
    'Delegate a self-contained task to a fresh Pi sub-agent and wait for its answer.',
  parameters: z
    .record(z.string(), z.json())
    .parse(z.toJSONSchema(args, { target: 'draft-7' })),
  deferred: false,
};
export type PiDiscoverAgents = (root: string) => Promise<{
  success: boolean;
  agents?: readonly { name: string; prompt: string; scope?: string }[];
}>;
type Descriptor = Awaited<ReturnType<PiRuntimePorts['describe']>>;
export function piAgentOperation(
  root: string,
  discover: PiDiscoverAgents | undefined,
  run: (
    instructions: string,
    prompt: string,
    signal: AbortSignal,
  ) => Promise<string>,
): PiHostOperation<string> {
  return {
    kind: 'ordinary',
    async prepare(input, check) {
      const parsed = args.safeParse(input);
      if (!parsed.success)
        throw new PiGateRefusal(
          'failed',
          'Agent requires description, prompt and optionally subagent_type.',
        );
      const { prompt, subagent_type: type } = parsed.data;
      let instructions =
        'Complete the assigned task independently and report your findings concisely.';
      if (type) {
        const result = await discover?.(root);
        check();
        if (!result?.success)
          throw new PiGateRefusal(
            'failed',
            'Could not discover workspace agents.',
          );
        const definitions = (result.agents ?? []).filter((a) =>
          a.prompt.trim(),
        );
        const match =
          definitions.find((a) => a.name === type && a.scope === 'project') ??
          definitions.find((a) => a.name === type);
        if (!match)
          throw new PiGateRefusal(
            'failed',
            'Unknown subagent_type. Valid names: ' +
              ([...new Set(definitions.map((a) => a.name))].sort().join(', ') ||
                'none'),
          );
        instructions = match.prompt;
      }
      return {
        card: parsed.data,
        async execute(commit, signal) {
          commit();
          try {
            const answer = await run(instructions, prompt, signal);
            commit();
            if (answer.trim()) return answer;
          } catch (error) {
            if (
              !signal.aborted &&
              error instanceof Error &&
              'code' in error &&
              error.code === 'over-capacity'
            )
              throw new PiGateRefusal(
                'failed',
                'The sub-agent request is too large for the model window. Shorten the agent definition or prompt.',
              );
            // Return a safe tool failure without exposing worker errors.
            throw new PiGateRefusal(
              'failed',
              signal.aborted
                ? 'Sub-agent stopped.'
                : 'Sub-agent failed to complete its task.',
            );
          }
          throw new PiGateRefusal(
            'failed',
            'Sub-agent returned no final text.',
          );
        },
      };
    },
  };
}

// One receipt may be pending in a chat journal. Only serialize inference,
// leaving independent tools and approvals free to run concurrently.
export class PiInferenceQueue {
  private tail = Promise.resolve();
  async acquire(signal: AbortSignal) {
    const before = this.tail;
    const slot = deferred<void>();
    const release = () => slot.resolve();
    this.tail = before.then(() => slot.promise);
    signal.addEventListener('abort', release, { once: true });
    await before;
    if (signal.aborted) release();
    signal.throwIfAborted();
    return () => {
      signal.removeEventListener('abort', release);
      release();
    };
  }
}

function allowed(name: string) {
  return !/^(?:Agent$|Task$|AskUserQuestion$|ExitPlanMode$|execute_code$|ptah_(?:agent_|session_|lane_|route_decide$|outcome_report$|execute_code$))/.test(
    name,
  );
}
const assistant = z.object({
  type: z.literal('message'),
  message: z.object({
    role: z.literal('assistant'),
    content: z.array(
      z.object({ type: z.string(), text: z.string().optional() }),
    ),
  }),
});
export class PiSubagent {
  answer = '';
  private readonly namespace = randomUUID();
  readonly descriptor: Descriptor;
  constructor(
    readonly parent: PiOperation,
    descriptor: Descriptor,
    instructions: string,
    readonly usage: (counts: PiTokenCounts | null) => void,
    private readonly emit: (event: ProviderSessionEventBody) => void,
  ) {
    this.descriptor = {
      ...descriptor,
      instructions: [
        descriptor.instructions,
        instructions,
        'Work independently. Do not delegate or ask the user questions.',
      ].join('\n\n'),
      catalog: descriptor.catalog.filter((tool) => allowed(tool.name)),
    };
  }
  canInvoke(name: string) {
    return (
      allowed(name) &&
      (PI_NATIVE_TOOLS.has(name) ||
        name === 'tool_search' ||
        this.descriptor.catalog.some((t) => t.name === name))
    );
  }
  operation(op: PiOperation): PiOperation {
    const { parent } = this;
    return {
      ...parent,
      requestId: this.namespace + ':' + op.requestId,
      signal: op.signal,
      waitForUser: undefined,
      request: {
        ...parent.request,
        approvals: {
          request: (card, signal) =>
            op.request.approvals.request(
              { ...card, title: 'Sub-agent requests ' + card.title },
              signal,
            ),
        },
      },
    };
  }
  append(entry: unknown) {
    const parsed = assistant.safeParse(entry);
    if (parsed.success)
      this.answer = parsed.data.message.content
        .filter((p) => p.type === 'text')
        .map((p) => p.text)
        .join('\n');
  }
  forward(event: ProviderSessionEventBody) {
    const parentToolUseId = this.parent.requestId;
    if (event.type === 'toolStarted' || event.type === 'toolCompleted')
      this.emit({
        ...event,
        parentToolUseId,
        toolId: this.namespace + ':' + event.toolId,
      });
    if (event.type === 'textDelta' || event.type === 'reasoning')
      this.emit({
        ...event,
        parentToolUseId,
        itemId: this.namespace + ':' + event.itemId,
      });
  }
}
