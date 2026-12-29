import type { Live, Ref, Work } from '@ptah-extension/chat-types';
import { z } from 'zod';

const id = z.string().min(1);
const counter = z.int().nonnegative();
const ref = z.object({ workspaceId: id, workId: id, generation: counter });
const actor = z.object({ mine: z.boolean(), displayName: z.string() });
const live = z.object({
  generation: counter,
  revision: counter,
  planning: z.boolean(),
  changedBy: actor.nullable(),
  confirmed: z.object({
    mode: z.enum(['ask', 'auto-edit', 'plan', 'yolo']),
    model: id,
    effort: z.enum(['low', 'medium', 'high', 'xhigh', 'max']).nullable(),
    catalogRevision: counter,
  }),
}) satisfies z.ZodType<Live>;

const outcome = z.object({
  by: actor,
  operationId: id.nullable(),
  source: z.enum(['client', 'engine', 'operator', 'rule', 'system']),
});
const question = z.object({
  question: z.string(),
  header: z.string(),
  multiSelect: z.boolean(),
  options: z.array(z.object({ label: z.string(), description: z.string() })),
});
const card = ref.extend({
  requestId: id,
  deadline: z.number().nullable(),
  cause: z.enum(['hook', 'legacy', 'cli', 'route', 'question']).nullable(),
  outcome: z
    .discriminatedUnion('kind', [
      outcome.extend({
        kind: z.literal('permission'),
        value: z.object({
          decision: z.enum(['allow', 'always', 'deny']),
          reason: z.string().optional(),
        }),
      }),
      outcome.extend({
        kind: z.literal('question'),
        answers: z.record(z.string(), z.string()),
      }),
      outcome.extend({
        kind: z.enum(['cancelled', 'unknown', 'overflow', 'expired']),
        reason: z.string(),
      }),
    ])
    .nullable(),
});
const work = ref.extend({
  sessionId: id.nullable(),
  turnId: id,
  operationId: id,
  initiator: actor.nullable(),
  origin: z.enum(['chat', 'legacy', 'operator']),
  stopOwnership: z.enum(['container', 'recorded-tree', 'unconfirmed']),
  revision: counter,
  title: z.string(),
  live: live.nullable(),
  wait: z.object({ questionMs: z.number().nullable(), hookMs: z.number() }),
  lock: z.discriminatedUnion('state', [
    z.object({ state: z.enum(['free', 'unknown']) }),
    z.object({ state: z.literal('held'), holder: z.string() }),
  ]),
  state: z.enum([
    'starting',
    'running',
    'waiting',
    'background',
    'sleeping',
    'stopping',
    'ended',
    'failed',
    'interrupted',
    'unknown',
  ]),
  cards: z.array(
    z.discriminatedUnion('kind', [
      card.extend({
        kind: z.literal('permission'),
        tool: z.string(),
        argumentsJson: z.string(),
        always: z.boolean(),
      }),
      card.extend({
        kind: z.literal('question'),
        questions: z.array(question),
        answerable: z.boolean(),
      }),
    ]),
  ),
  reason: z.string().nullable(),
}) satisfies z.ZodType<Work>;

export const validRef = (value: unknown): value is Ref =>
  ref.safeParse(value).success;
export const validLive = (value: unknown): value is Live =>
  live.safeParse(value).success;
export const validWork = (value: unknown): value is Work =>
  work.safeParse(value).success;
