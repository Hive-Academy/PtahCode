import { z } from 'zod';
import { PiGateRefusal, type PiHostOperation } from './pi-gate';
import { PI_CHUNK_BYTES } from './pi-protocol';

const task = z.string().trim().min(1).max(1024);
const inputSchema = z.strictObject({
  todos: z
    .array(
      z.strictObject({
        content: task,
        status: z.enum(['pending', 'in_progress', 'completed']),
        activeForm: task,
      }),
    )
    .max(100),
});

export const piTodoTool = {
  name: 'TodoWrite',
  description: 'Replace the todo list for this chat.',
  parameters: z
    .record(z.string(), z.json())
    .parse(z.toJSONSchema(inputSchema, { target: 'draft-7' })),
  deferred: false,
};

export const piTodoOperation: PiHostOperation<string> = {
  kind: 'read',
  async prepare(input, check) {
    check();
    const args = inputSchema.safeParse(input);
    if (
      !args.success ||
      Buffer.byteLength(JSON.stringify(input)) > PI_CHUNK_BYTES
    )
      throw new PiGateRefusal(
        'failed',
        'Supply a bounded list of todos with content, status and activeForm.',
      );
    return {
      card: args.data,
      async execute(recheck, signal) {
        recheck();
        signal.throwIfAborted();
        return 'Todo list updated.';
      },
    };
  },
};
