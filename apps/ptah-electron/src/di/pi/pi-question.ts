import { z } from 'zod';
import { PiGateRefusal, type PiHostOperation } from './pi-gate';

const label = z.string().trim().min(1).max(128);
const text = z.string().trim().min(1).max(2048);
const option = z.strictObject({ label, description: text });
const question = z.strictObject({
  question: text,
  header: label.max(12),
  options: z.array(option).min(2).max(4),
  multiSelect: z.boolean(),
});
const argumentsSchema = z.strictObject({
  questions: z.array(question).min(1).max(4),
});

export const piQuestionTool = {
  name: 'AskUserQuestion',
  description: 'Ask the user a question in the chat.',
  parameters: z
    .record(z.string(), z.json())
    .parse(z.toJSONSchema(argumentsSchema, { target: 'draft-7' })),
  deferred: false,
};

export type PiAskQuestion = (
  input: z.infer<typeof argumentsSchema>,
  signal: AbortSignal,
) => Promise<unknown>;
export function piQuestionOperation(
  ask: PiAskQuestion,
): PiHostOperation<unknown> {
  return {
    kind: 'read',
    async prepare(input, check) {
      const args = argumentsSchema.safeParse(input);
      if (!args.success)
        throw new PiGateRefusal(
          'failed',
          'Supply one to four questions with two to four choices each.',
        );
      check();
      return {
        card: args.data,
        async execute(recheck, signal) {
          recheck();
          signal.throwIfAborted();
          return ask(args.data, signal);
        },
      };
    },
  };
}
