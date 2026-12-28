import { randomUUID } from 'node:crypto';
import { isAbsolute, join } from 'node:path';
import { z } from 'zod';

export const PI_SMALL_EDIT_SCHEMA = {
  type: 'object',
  required: ['path', 'oldText', 'newText'],
  additionalProperties: false,
  properties: {
    path: { type: 'string', minLength: 1, maxLength: 4096 },
    oldText: { type: 'string', minLength: 1, maxLength: 1048576 },
    newText: { type: 'string', maxLength: 1048576 },
  },
} as const;

export const PI_CHUNK_BYTES = 64 * 1024;
export const PI_RECORD_BYTES = 16 * 1024 * 1024;
export const PI_INFERENCE_REQUEST_BYTES = 4 * 1024 * 1024;
// Work on the outgoing Anthropic body only. The SDK retains its transcript.
// Replace images in chronological order without reserializing the full request per image.
export function trimPiToolImages(
  request: unknown,
  bytes: number,
  fits: (bytes: number, removed: number, encodedRemoved: number) => boolean,
): number {
  if (fits(bytes, 0, 0)) return bytes;
  const field = (value: unknown, key: string): unknown =>
    value && typeof value === 'object'
      ? (value as Record<string, unknown>)[key]
      : undefined;
  const list = (value: unknown): unknown[] =>
    Array.isArray(value) ? value : [];
  const marker = {
    type: 'text',
    text: '[Tool image omitted to fit the model request]',
  };
  const markerBytes = Buffer.byteLength(JSON.stringify(marker));
  let removed = 0;
  let encoded = 0;
  for (const message of list(field(request, 'messages'))) {
    if (field(message, 'role') !== 'user') continue;
    for (const result of list(field(message, 'content'))) {
      if (field(result, 'type') !== 'tool_result') continue;
      const parts = list(field(result, 'content'));
      for (const [index, part] of parts.entries()) {
        if (field(part, 'type') !== 'image') continue;
        const data = field(field(part, 'source'), 'data');
        if (typeof data !== 'string') continue;
        bytes += markerBytes - Buffer.byteLength(JSON.stringify(part));
        parts[index] = marker;
        encoded += data.length;
        if (fits(bytes, ++removed, encoded)) return bytes;
      }
    }
  }
  return bytes;
}

export const PI_TOOL_REASON_BYTES = 8192;
export const PI_CREDITS = 4;
export const piToolCallId = z
  .string()
  // Zod max counts code points. The relay limit is in UTF-16 units.
  .refine((id) => id.length <= 128)
  .regex(/^\P{Cc}+$/u);

// The SDK groups calls by id as well as index. Repair before it can merge
// distinct calls, and reuse the assigned id on every fragment of a call.
export function localToolStream(used: Set<string>) {
  const ids = new Map<number, string>();
  let pending = '';
  return (chunk: string) => {
    // Main emits single-line JSON SSE frames, possibly split across credits.
    const lines = (pending + chunk).split('\n');
    pending = lines.pop() ?? '';
    return (
      lines
        .map((line) => {
          if (!line.startsWith('data:') || !line.includes('"tool_calls"'))
            return line;
          const frame: {
            choices: {
              delta?: { tool_calls?: { index?: number; id?: string }[] };
            }[];
          } = JSON.parse(line.slice(5));
          const calls = frame.choices[0]?.delta?.tool_calls;
          calls?.forEach((call, position) => {
            const index = call.index ?? position;
            let id = ids.get(index);
            if (id === undefined) {
              id = call.id;
              while (!id || used.has(id) || !piToolCallId.safeParse(id).success)
                id = randomUUID();
              used.add(id);
              ids.set(index, id);
            }
            call.id = id;
          });
          return 'data: ' + JSON.stringify(frame);
        })
        .join('\n') + (lines.length ? '\n' : '')
    );
  };
}

/** Pi's own tools. The host approves each call and the worker runs it. */
export const PI_NATIVE_TOOLS: ReadonlySet<string> = new Set([
  'read',
  'bash',
  'edit',
  'write',
]);
export const PI_TOOL_OUTPUT_CHARS = 128 * 1024;

export function piEnvironment(root: string): Record<string, string> {
  const windows = process.platform === 'win32';
  const system = windows ? process.env['SystemRoot'] : undefined;
  if (windows && (!system || !isAbsolute(system)))
    throw new Error('Missing Windows system directory');
  const temp = join(root, 'tmp'),
    config = join(root, 'config');
  return {
    HOME: root,
    USERPROFILE: root,
    TMPDIR: temp,
    TEMP: temp,
    TMP: temp,
    XDG_CONFIG_HOME: config,
    APPDATA: config,
    LOCALAPPDATA: config,
    XDG_CACHE_HOME: join(root, 'cache'),
    PI_CODING_AGENT_DIR: join(root, 'agent'),
    LANG: 'C.UTF-8',
    // Never contact pi.dev for version checks or model catalogs.
    PI_OFFLINE: '1',
    PI_SKIP_VERSION_CHECK: '1',
    // Shell commands need the user's tools. No other host value passes, except
    // the Windows locations that Pi uses to find Git Bash.
    PATH:
      process.env['PATH'] ||
      (system ? join(system, 'System32') : '/usr/bin:/bin'),
    ...(system ? { SystemRoot: system } : {}),
    ...(windows
      ? Object.fromEntries(
          ['ProgramFiles', 'ProgramFiles(x86)', 'ComSpec', 'PATHEXT'].flatMap(
            (name) => {
              const value = process.env[name];
              return value ? [[name, value]] : [];
            },
          ),
        )
      : {}),
  };
}

/**
 * Marks a value for approved shell commands. Each value is a separate variable,
 * because one variable has a size limit on Linux and Windows.
 */
export const PI_SHELL_PREFIX = 'PTAH_PI_SHELL_';

/**
 * The environment of an approved shell command: the user's own home folder and
 * settings, but the scratch folder for temporary files. Pi itself keeps the
 * private environment, so it never reads the user's `~/.pi`.
 */
export function piShellEnvironment(
  own: Readonly<Record<string, string>>,
  launch: NodeJS.ProcessEnv,
  platform: NodeJS.Platform = process.platform,
): Record<string, string> {
  const user: Record<string, string> = {};
  for (const [name, value] of Object.entries(launch))
    if (value && name.startsWith(PI_SHELL_PREFIX))
      user[name.slice(PI_SHELL_PREFIX.length)] = value;
  if (!Object.keys(user).length) return { ...own };
  const shared = [
    'PATH',
    'TMPDIR',
    'TEMP',
    'TMP',
    'PI_OFFLINE',
    'PI_SKIP_VERSION_CHECK',
  ];
  return {
    // Some macOS versions do not have C.UTF-8.
    ...(user['LANG'] || user['LC_ALL']
      ? {}
      : { LANG: platform === 'darwin' ? 'en_US.UTF-8' : 'C.UTF-8' }),
    ...user,
    ...Object.fromEntries(
      shared.flatMap((name) => {
        const value = own[name];
        return value ? [[name, value]] : [];
      }),
    ),
  };
}

/** Call synchronously before dynamically importing any Pi package. */
export function preparePiBootstrap(env: NodeJS.ProcessEnv): void {
  delete env['DBUS_SESSION_BUS_ADDRESS'];
}

const schemaType = z.enum([
  'object',
  'array',
  'string',
  'number',
  'integer',
  'boolean',
  'null',
]);
const schemaNode: z.ZodType<unknown> = z.lazy(() => schemaFields);
const schemaFields = z.looseObject({
  type: z.union([schemaType, z.array(schemaType).min(1)]).optional(),
  properties: z.record(z.string(), schemaNode).optional(),
  required: z.array(z.string()).optional(),
  items: z.union([schemaNode, z.array(schemaNode)]).optional(),
  additionalProperties: z.union([z.boolean(), schemaNode]).optional(),
  anyOf: z.array(schemaNode).min(1).optional(),
  oneOf: z.array(schemaNode).min(1).optional(),
  allOf: z.array(schemaNode).min(1).optional(),
});
const catalogSchema = schemaFields
  .extend({ type: z.literal('object') })
  .refine(
    (schema) =>
      schema.required?.every((key) =>
        Object.hasOwn(schema.properties ?? {}, key),
      ) ?? true,
  );
export const piPropertyName = /^[a-zA-Z0-9_.-]{1,64}$/;
function declarable(schema: unknown, root: unknown = schema): boolean {
  if (!schema || typeof schema !== 'object') return true;
  if (Array.isArray(schema))
    return schema.every((item) => declarable(item, root));
  return Object.entries(schema).every(([key, value]) => {
    if (['$id', '$anchor', '$dynamicRef', '$recursiveRef'].includes(key))
      return false;
    if (key === '$ref') {
      // Surface components use recursive draft-7 definitions. Never resolve external references.
      if (typeof value !== 'string' || !/^#\/definitions\/[\w.-]+$/.test(value))
        return false;
      const definitions = (root as Record<string, unknown>)['definitions'];
      return (
        !!definitions &&
        typeof definitions === 'object' &&
        Object.hasOwn(definitions, value.slice('#/definitions/'.length))
      );
    }
    if (
      key === 'properties' &&
      value &&
      typeof value === 'object' &&
      !Array.isArray(value)
    )
      return Object.entries(value).every(
        ([name, child]) => piPropertyName.test(name) && declarable(child, root),
      );
    return declarable(value, root);
  });
}
const reserved = new Set(['read', 'bash', 'edit', 'write', 'tool_search']);
export function validPiCatalogEntry(
  name: string,
  parameters: unknown,
  seen: ReadonlySet<string> | ReadonlyMap<string, unknown>,
) {
  return (
    /^[a-zA-Z0-9_][a-zA-Z0-9_-]{0,63}$/.test(name) &&
    !reserved.has(name) &&
    !seen.has(name) &&
    catalogSchema.safeParse(parameters).success &&
    declarable(parameters)
  );
}

const id = z.string().min(1).max(128);
const uint = z.number().int().nonnegative().safe();
const positive = uint.min(1);
const str = z.string();
const obj = z.strictObject;
const jsonObject = z.record(z.string(), z.json());
const turn = { turnId: id };
const call = { ...turn, requestId: id };
const text = {
  ...turn,
  text: str,
  images: z
    .array(obj({ type: z.literal('image'), mimeType: str, data: str }))
    .max(4)
    .optional(),
};
const credit = { requestId: id, index: uint };
const catalog = z.array(
  obj({
    name: id,
    description: str,
    parameters: jsonObject,
    deferred: z.boolean(),
  }),
);
const host = z.discriminatedUnion('type', [
  obj({
    type: z.literal('open'),
    nativeId: id,
    cwd: str,
    instructions: str,
    model: obj({
      id: str.min(1).max(256),
      api: z.enum(['openai-completions', 'anthropic-messages']),
      contextWindow: positive,
      maxTokens: positive,
      images: z.boolean().optional(),
    }).transform((model) => {
      // Keep half the relay budget for escaping, tools and compaction overhead.
      const contextWindow = Math.min(
        model.contextWindow,
        Math.floor(PI_INFERENCE_REQUEST_BYTES / 16),
      );
      return {
        ...model,
        contextWindow,
        maxTokens: Math.min(model.maxTokens, contextWindow),
      };
    }),
    promptProfile: z.enum(['small', 'full']),
    toolProfile: z.enum(['coding', 'apps', 'disabled']),
    catalog,
    history: z.array(jsonObject),
  }),
  obj({ type: z.literal('catalog'), catalog }),
  obj({ type: z.literal('prompt'), ...text }),
  obj({ type: z.literal('steer'), ...text, requestId: id }),
  obj({ type: z.literal('compact'), ...turn }),
  // Same-turn frames already in flight can precede the worker's settlement.
  obj({ type: z.literal('cancel'), ...turn }),
  obj({ type: z.literal('close') }),
  obj({ type: z.literal('ping'), requestId: id }),
  obj({
    type: z.literal('toolResult'),
    ...call,
    result: z.json(),
    images: z
      .array(obj({ mimeType: str, data: str }))
      .max(4)
      .optional(),
  }),
  obj({
    type: z.literal('refused'),
    ...call,
    reason: str
      .min(1)
      .max(PI_TOOL_REASON_BYTES)
      .refine((value) => Buffer.byteLength(value) <= PI_TOOL_REASON_BYTES)
      .optional(),
  }),
  obj({
    type: z.literal('inferenceReply'),
    ...call,
    status: uint.min(100).max(599),
    index: uint,
    data: str.max(PI_CHUNK_BYTES),
    end: z.boolean(),
  }),
  obj({ type: z.literal('stored'), ...call }),
]);
const worker = z.discriminatedUnion('type', [
  obj({ type: z.literal('ready'), nativeId: id }),
  obj({ type: z.literal('admitted'), ...turn, requestId: id.optional() }),
  obj({ type: z.literal('rejected'), ...turn, requestId: id.optional() }),
  obj({
    type: z.literal('event'),
    ...turn,
    event: z.enum(['text', 'reasoning']),
    itemId: id,
    text: str.max(PI_CHUNK_BYTES),
  }),
  obj({ type: z.literal('invoke'), ...call, name: id, args: jsonObject }),
  // Pi's own tool finished after the host approved it.
  obj({
    type: z.literal('toolDone'),
    ...call,
    output: str.max(PI_TOOL_OUTPUT_CHARS),
    isError: z.boolean(),
  }),
  obj({
    type: z.literal('inference'),
    ...call,
    body: jsonObject,
    compaction: z.literal(true).optional(),
  }),
  obj({ type: z.literal('entry'), ...call, entry: jsonObject }),
  obj({ type: z.literal('replyCredit'), ...turn, ...credit }),
  obj({
    type: z.literal('settled'),
    ...turn,
    status: z.enum(['completed', 'failed', 'interrupted']),
    error: z
      .enum(['over-capacity', 'length', 'incomplete', 'duplicate-tool-id'])
      .optional(),
  }).refine((message) => !message.error || message.status === 'failed'),
  obj({ type: z.literal('pong'), requestId: id }),
  obj({ type: z.literal('closed') }),
  obj({ type: z.literal('fault') }),
]);
export type PiHostMessage = z.infer<typeof host>;
export type PiToolImage = NonNullable<
  Extract<PiHostMessage, { type: 'toolResult' }>['images']
>[number];
export type PiWorkerMessage = z.infer<typeof worker>;
export type PiOpenMessage = Extract<PiHostMessage, { type: 'open' }>;

const address = {
  version: z.literal(1),
  generation: positive,
  nonce: z.uuid(),
  sequence: positive,
};
const wire = z.discriminatedUnion('kind', [
  obj({
    ...address,
    kind: z.literal('chunk'),
    transferId: z.uuid(),
    index: uint,
    end: z.boolean(),
    data: z.instanceof(Uint8Array),
  }),
  obj({
    ...address,
    kind: z.literal('ack'),
    transferId: z.uuid(),
    index: uint,
  }),
]);
export interface PiAddress {
  generation: number;
  nonce: string;
}
export function piAddressFromOpen(frame: unknown): PiAddress {
  const first = wire.parse(frame);
  if (first.kind !== 'chunk' || first.sequence !== 1 || first.index !== 0)
    throw new Error('Invalid Pi bootstrap');
  return { generation: first.generation, nonce: first.nonce };
}
function invalid(): never {
  throw new Error('Invalid Pi protocol');
}

/** Each endpoint owns one channel and one ordered Electron message connection.
 * One ordered record at a time per direction. ACKs authorize at most four chunks.
 * A refused tool call may carry a bounded Gate reason. Inference diagnostics stay local.
 * A protocol exception is fatal; the owner revokes the channel.
 */
export class PiChannel<Side extends 'host' | 'worker'> {
  private sent = 0;
  private received = 0;
  private lastTransfer?: string;
  private incoming?: { id: string; chunks: Buffer[]; bytes: number };
  private pending: {
    id: string;
    bytes: Buffer;
    sent: number;
    acked: number;
    guard?: { check(): void; refused(error: unknown): void };
  }[] = [];
  private queuedBytes = 0;
  constructor(
    private readonly side: Side,
    private readonly address: PiAddress,
    private readonly post: (frame: unknown) => void,
    private readonly charge?: (bytes: number) => void,
  ) {}
  send(
    message: Side extends 'host' ? PiHostMessage : PiWorkerMessage,
    guard?: { check(): void; refused(error: unknown): void },
  ): void {
    const parsed = (this.side === 'host' ? host : worker).parse(message);
    const bytes = Buffer.from(JSON.stringify(parsed));
    if (
      this.queuedBytes + bytes.length > PI_RECORD_BYTES ||
      this.pending.length >= 64
    )
      invalid();
    this.queuedBytes += bytes.length;
    this.pending.push({ id: randomUUID(), bytes, sent: 0, acked: 0, guard });
    this.flush();
  }
  private emit(fields: Record<string, unknown>) {
    this.post({
      version: 1,
      ...this.address,
      sequence: ++this.sent,
      ...fields,
    });
  }
  private flush() {
    const item = this.pending[0];
    if (!item) return;
    const count = Math.ceil(item.bytes.length / PI_CHUNK_BYTES);
    while (
      this.pending[0] === item &&
      item.sent < count &&
      item.sent - item.acked < PI_CREDITS
    ) {
      if (item.sent === 0 && item.guard) {
        const guard = item.guard;
        item.guard = undefined;
        try {
          guard.check();
        } catch (error) {
          // degradation-audit: reported — guard.refused receives the check error before any chunk is sent.
          this.pending.shift();
          this.queuedBytes -= item.bytes.length;
          guard.refused(error);
          this.flush();
          return;
        }
      }
      const index = item.sent++;
      this.emit({
        kind: 'chunk',
        transferId: item.id,
        index,
        end: index + 1 === count,
        data: new Uint8Array(
          item.bytes.subarray(
            index * PI_CHUNK_BYTES,
            (index + 1) * PI_CHUNK_BYTES,
          ),
        ),
      });
    }
  }
  receive(
    raw: unknown,
  ): (Side extends 'host' ? PiWorkerMessage : PiHostMessage) | undefined {
    const frame = wire.parse(raw);
    if (frame.kind === 'chunk') this.charge?.(frame.data.byteLength);
    if (
      frame.generation !== this.address.generation ||
      frame.nonce !== this.address.nonce ||
      frame.sequence !== ++this.received
    )
      invalid();
    if (frame.kind === 'ack') {
      const item = this.pending[0];
      if (
        !item ||
        frame.transferId !== item.id ||
        frame.index !== item.acked ||
        item.acked >= item.sent
      )
        invalid();
      if (++item.acked * PI_CHUNK_BYTES >= item.bytes.length) {
        this.pending.shift();
        this.queuedBytes -= item.bytes.length;
      }
      this.flush();
      return;
    }
    if (!this.incoming) {
      if (this.lastTransfer === frame.transferId) invalid();
      this.lastTransfer = frame.transferId;
    }
    const record = (this.incoming ??= {
      id: frame.transferId,
      chunks: [],
      bytes: 0,
    });
    if (
      frame.transferId !== record.id ||
      frame.index !== record.chunks.length ||
      !frame.data.length ||
      frame.data.length > PI_CHUNK_BYTES ||
      (!frame.end && frame.data.length !== PI_CHUNK_BYTES)
    )
      invalid();
    record.bytes += frame.data.length;
    if (record.bytes > PI_RECORD_BYTES) invalid();
    record.chunks.push(Buffer.from(frame.data));
    let parsed;
    if (frame.end) {
      this.incoming = undefined;
      const value: unknown = JSON.parse(
        new TextDecoder('utf-8', { fatal: true }).decode(
          Buffer.concat(record.chunks),
        ),
      );
      parsed = (this.side === 'host' ? worker : host).parse(value);
    }
    this.emit({
      kind: 'ack',
      transferId: frame.transferId,
      index: frame.index,
    });
    return parsed as
      (Side extends 'host' ? PiWorkerMessage : PiHostMessage) | undefined;
  }
}
