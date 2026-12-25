import { acceptsImages, thinkingOptions } from './pi-capabilities';
import { imageData, imageType, validImages } from './pi-images';
import {
  PI_TOOL_RESULT_RESERVE,
  type PiModelBinding,
} from '@ptah-extension/auth-providers';
import { z } from 'zod';
import {
  PI_INFERENCE_REQUEST_BYTES,
  trimPiToolImages,
  piToolCallId as localCallId,
} from './pi-protocol';

const text = z.string().max(262144);
const name = z.string().regex(/^[a-zA-Z0-9_-]{1,128}$/);

const textBlock = z.strictObject({ type: z.literal('text'), text });
const functionCall = z.strictObject({ name, arguments: text });
const openMessage = z.discriminatedUnion('role', [
  z.strictObject({
    role: z.enum(['system', 'developer', 'user']),
    content: z.union([text, z.array(textBlock).max(256)]),
  }),
  z.strictObject({
    role: z.literal('assistant'),
    content: text.nullable().optional(),
    // Pi replays the reasoning text under the field name that the server used.
    reasoning_content: text.optional(),
    reasoning: text.optional(),
    reasoning_text: text.optional(),
    tool_calls: z
      .array(
        z.strictObject({
          id: localCallId,
          type: z.literal('function'),
          function: functionCall,
        }),
      )
      .max(128)
      .optional(),
  }),
  z.strictObject({
    role: z.literal('tool'),
    tool_call_id: localCallId,
    content: text,
  }),
]);
const imageBlock = z.strictObject({
  type: z.literal('image'),
  source: z.strictObject({
    type: z.literal('base64'),
    media_type: imageType,
    data: imageData,
  }),
});
const block = z.discriminatedUnion('type', [
  textBlock,
  z.strictObject({
    type: z.literal('thinking'),
    thinking: text,
    signature: text.min(1),
  }),
  z.strictObject({ type: z.literal('redacted_thinking'), data: text.min(1) }),
  imageBlock,
  z.strictObject({
    type: z.literal('tool_use'),
    id: name,
    name,
    input: z.record(z.string(), z.unknown()),
  }),
  z.strictObject({
    type: z.literal('tool_result'),
    tool_use_id: name,
    content: z.union([
      text,
      z.array(z.union([textBlock, imageBlock])).max(256),
    ]),
    is_error: z.boolean().optional(),
  }),
]);
const toolSchema = z
  .record(z.string(), z.unknown())
  .refine((v) => v['type'] === 'object');
const limits = {
  model: z.string().min(1).max(256),
  stream: z.literal(true),
  max_tokens: z.number().int().positive(),
};
const open = z.strictObject({
  ...limits,
  messages: z.array(openMessage).min(1).max(1024),
  stream_options: z.strictObject({ include_usage: z.boolean() }).optional(),
  tools: z
    .array(
      z.strictObject({
        type: z.literal('function'),
        function: z.strictObject({
          name,
          description: text.optional(),
          parameters: toolSchema,
          strict: z.boolean().optional(),
        }),
      }),
    )
    .max(128)
    .optional(),
});
const messages = z.strictObject({
  ...limits,
  messages: z
    .array(
      z.strictObject({
        role: z.enum(['assistant', 'user']),
        content: z.union([text, z.array(block).max(256)]),
      }),
    )
    .min(1)
    .max(1024),
  system: z.union([text, z.array(textBlock).max(128)]).optional(),
  tools: z
    .array(
      z.strictObject({
        name,
        description: text.optional(),
        input_schema: toolSchema,
        strict: z.boolean().optional(),
      }),
    )
    .max(128)
    .optional(),
});

export interface PiCapacityEstimate {
  readonly estimatedTokens: number;
  readonly window: number;
  readonly shortfall: number;
}
function imageBudget(request: z.infer<typeof messages>) {
  let count = 0;
  let encoded = 0;
  for (const { role, content } of request.messages) {
    if (typeof content === 'string') continue;
    if (
      content.some(
        (part) => part.type === 'thinking' || part.type === 'redacted_thinking',
      ) &&
      (role !== 'assistant' || !acceptsImages('anthropic', request.model))
    )
      invalid();
    const account = (parts: z.infer<typeof block>[]) => {
      const images = parts
        .filter((part) => part.type === 'image')
        .map(({ source }) => ({
          type: 'image' as const,
          mimeType: source.media_type,
          data: source.data,
        }));
      if (!images.length) return;
      if (
        role !== 'user' ||
        !acceptsImages('anthropic', request.model) ||
        !validImages(images)
      )
        invalid();
      count += images.length;
      for (const image of images) encoded += image.data.length;
    };
    account(content);
    // The SDK combines consecutive tool results into one user message.
    for (const part of content)
      if (part.type === 'tool_result' && Array.isArray(part.content))
        account(part.content);
  }
  return { count, encoded };
}

export function estimatePiCapacity(
  bytes: number,
  window: number,
  outputReserve: number,
  measuredBytesPerToken?: number,
  imageCount = 0,
): PiCapacityEstimate {
  const ratio =
    measuredBytesPerToken !== undefined &&
    Number.isFinite(measuredBytesPerToken) &&
    measuredBytesPerToken > 0
      ? Math.min(5, Math.max(2, measuredBytesPerToken / 1.1))
      : 2.5;
  const estimatedTokens = Math.ceil(bytes / ratio) + imageCount * 4096;
  return {
    estimatedTokens,
    window,
    shortfall: Math.max(
      0,
      estimatedTokens + outputReserve + PI_TOOL_RESULT_RESERVE - window,
    ),
  };
}

export type PiInferenceFailure =
  | 'no-consent'
  | 'source-changed'
  | 'key-missing'
  | 'key-too-short'
  | 'key-rejected'
  | 'rate-limited'
  | 'over-capacity'
  | 'server-unreachable'
  | 'server-error'
  | 'invalid-request'
  | 'timeout'
  | 'aborted'
  | 'response-invalid'
  | 'response-too-large'
  | 'key-echo';
type FailureArgs =
  | [code: Exclude<PiInferenceFailure, 'server-error' | 'over-capacity'>]
  | [code: 'server-error', status: number]
  | [code: 'over-capacity', estimate: PiCapacityEstimate];
export class PiInferenceError extends Error {
  readonly code: PiInferenceFailure;
  readonly status?: number;
  readonly estimatedTokens?: number;
  readonly window?: number;
  readonly shortfall?: number;

  constructor(...args: FailureArgs) {
    super(args[0]);
    this.name = 'PiInferenceError';
    this.code = args[0];
    if (args[0] === 'server-error') this.status = args[1];
    if (args[0] === 'over-capacity') {
      this.estimatedTokens = args[1].estimatedTokens;
      this.window = args[1].window;
      this.shortfall = args[1].shortfall;
    }
    this.stack = this.name + ' ' + this.code;
  }
}
function invalid(): never {
  throw new PiInferenceError('invalid-request');
}

function boundedTree(root: unknown, depth = 0): void {
  if (depth > 32) invalid();
  if (root && typeof root === 'object')
    for (const [key, value] of Object.entries(root)) {
      if (key === '__proto__') invalid();
      boundedTree(value, depth + 1);
    }
}

/** Main serializes the bounded IPC body before applying the protocol-specific schema. */
export function preparePiRequest(
  binding: PiModelBinding,
  body: unknown,
  measuredBytesPerToken?: number,
  effort?: string,
): string {
  if (
    typeof body !== 'string' ||
    body.length > PI_INFERENCE_REQUEST_BYTES ||
    Buffer.byteLength(body) > PI_INFERENCE_REQUEST_BYTES
  )
    invalid();
  try {
    const parsed: unknown = JSON.parse(body);
    boundedTree(parsed);
    const request =
      binding.record.protocol === 'openai-completions'
        ? { ...open.parse(parsed), stream_options: { include_usage: true } }
        : messages.parse(parsed);
    if (
      request.model !== binding.model ||
      request.max_tokens > binding.maxOutput
    )
      invalid();
    const payload = {
      ...request,
      ...thinkingOptions(
        binding.sourceId,
        binding.model,
        request.max_tokens,
        effort,
      ),
    };
    let serialized = JSON.stringify(payload);
    const images =
      'stream_options' in request
        ? { count: 0, encoded: 0 }
        : imageBudget(request);
    const estimate = (bytes: number, removed = 0, encoded = 0) =>
      estimatePiCapacity(
        bytes - images.encoded + encoded,
        binding.contextWindow,
        binding.maxOutput,
        measuredBytesPerToken,
        images.count - removed,
      );
    const initial = Buffer.byteLength(serialized);
    let capacity = estimate(initial);
    const bytes = trimPiToolImages(
      payload,
      initial,
      (size, removed, encoded) => {
        capacity = estimate(size, removed, encoded);
        return size <= PI_INFERENCE_REQUEST_BYTES && !capacity.shortfall;
      },
    );
    if (bytes > PI_INFERENCE_REQUEST_BYTES) invalid();
    if (bytes !== initial) serialized = JSON.stringify(payload);
    if (capacity.shortfall)
      throw new PiInferenceError('over-capacity', capacity);
    return serialized;
  } catch (error) {
    if (error instanceof PiInferenceError) throw error;
    return invalid();
  }
}

export interface PiTokenCounts {
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
  cacheWrite1h?: number;
}
function fields(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}
class InvalidUsage extends Error {}
function count(value: unknown): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0)
    throw new InvalidUsage();
  return value;
}

/** Cumulative provider snapshots, never sums of repeated deltas. */
export class PiUsageObserver {
  private snapshot: Record<string, unknown> = {};
  private invalid = false;
  constructor(private readonly protocol: PiModelBinding['protocol']) {}
  observe(event: unknown): void {
    const frame = fields(event);
    const value =
      this.protocol === 'anthropic-messages' &&
      frame['type'] === 'message_start'
        ? fields(frame['message'])['usage']
        : frame['usage'];
    if (value == null || this.invalid) return;
    if (typeof value !== 'object' || Array.isArray(value)) {
      this.invalid = true;
      return;
    }
    this.snapshot = { ...this.snapshot, ...fields(value) };
    this.counts();
  }
  counts(): PiTokenCounts | undefined {
    // Unknown usage must never become a zero-cost sample.
    if (this.invalid) return undefined;
    try {
      return this.parseCounts();
    } catch (error) {
      if (!(error instanceof InvalidUsage)) throw error;
      this.invalid = true;
      return undefined;
    }
  }
  private parseCounts(): PiTokenCounts | undefined {
    const u = this.snapshot;
    if (this.protocol === 'openai-completions') {
      const d = fields(u['prompt_tokens_details']);
      const cacheRead = count(
          d['cached_tokens'] ??
            u['prompt_cache_hit_tokens'] ??
            u['cached_tokens'] ??
            0,
        ),
        cacheWrite = count(d['cache_write_tokens'] ?? 0);
      if (
        u['prompt_tokens'] === undefined ||
        u['completion_tokens'] === undefined
      )
        return undefined;
      const input = count(count(u['prompt_tokens']) - cacheRead - cacheWrite),
        output = count(u['completion_tokens']);
      if (
        u['total_tokens'] !== undefined &&
        count(u['total_tokens']) !== input + output + cacheRead + cacheWrite
      )
        throw new InvalidUsage();
      return { input, output, cacheRead, cacheWrite };
    }
    const read = u['input_tokens'],
      write = u['output_tokens'];
    if (read === undefined || write === undefined) return undefined;
    const cacheWrite = count(u['cache_creation_input_tokens'] ?? 0);
    const subset = fields(u['cache_creation'])['ephemeral_1h_input_tokens'];
    if (subset !== undefined && count(subset) > cacheWrite)
      throw new InvalidUsage();
    return {
      input: count(read),
      output: count(write),
      cacheRead: count(u['cache_read_input_tokens'] ?? 0),
      cacheWrite,
      ...(subset === undefined ? {} : { cacheWrite1h: count(subset) }),
    };
  }
}
