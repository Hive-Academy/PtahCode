import {
  copyPiCheckpoints,
  deletePiCheckpoints,
  recordPiCheckpoint,
  rewindPiCheckpoints,
  type PiCheckpoint,
} from './pi-checkpoints';
import type { PiChatRuntimePort } from '@ptah-extension/provider-session-contracts';
import { acceptsImages } from './pi-capabilities';
import { isPrivateMode } from './pi-files';
import { journalImage, validImages } from './pi-images';
import { piBillingBasis } from './pi-billing';
import { createHash, randomUUID } from 'node:crypto';
import {
  closeSync,
  constants,
  existsSync,
  fstatSync,
  fsyncSync,
  ftruncateSync,
  linkSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  realpathSync,
  statSync,
  unlinkSync,
  writeSync,
} from 'node:fs';
import { basename, dirname, isAbsolute, join, relative, sep } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { isDeepStrictEqual } from 'node:util';
import { z } from 'zod';
import { piToolCallId as toolCallId, PI_CHUNK_BYTES } from './pi-protocol';
import {
  createFlatStreamProjector,
  type ProviderSessionEventBody,
} from '@ptah-extension/provider-session-contracts';
import type { FlatStreamEventUnion } from '@ptah-extension/shared';
import type { PiProviderSessionOpenRequest as Request } from '@ptah-extension/provider-session-contracts';
import type { PiOperation, PiRuntimePorts } from './pi-runtime';
import type { PiTokenCounts } from './pi-inference';

type RuntimeJournal = PiRuntimePorts['journal'];
type WireEntry = Parameters<RuntimeJournal['append']>[1];
type Reason =
  | 'message-not-found'
  | 'missing'
  | 'corrupt'
  | 'foreign'
  | 'model-revision-changed'
  | 'mismatch'
  | 'closed-root'
  | 'busy'
  | 'invalid-entry'
  | 'unsafe'
  | 'limit'
  | 'io'
  | 'invalid-turn';
export class PiHistoryError extends Error {
  constructor(readonly reason: Reason) {
    super('Pi journal: ' + reason);
    this.name = 'PiHistoryError';
  }
}
function refuse(reason: Reason): never {
  throw new PiHistoryError(reason);
}
function boundary<T>(action: () => T): T {
  try {
    return action();
  } catch (error) {
    if (error instanceof PiHistoryError) throw error;
    return refuse('io');
  }
}
const MAX_RECORD = 1024 * 1024,
  MAX_FILE = 16 * 1024 * 1024,
  MAX_RECORDS = 16384;
// A prompt and response can each occupy a full record. Reserve their host
// bookkeeping, including interruption recovery, before admitting a turn.
const TURN_BYTES = 2 * MAX_RECORD + 8192;
const TURN_RECORDS = 8;
const obj = z.strictObject,
  str = z.string(),
  id = z.string().regex(/^[A-Za-z0-9_.:@/-]{1,256}$/);
const uint = z.number().int().nonnegative().safe(),
  date = z.iso.datetime(),
  uuid = z.uuid();
const json = z.record(str, z.json());

const tokens = obj({
  input: uint,
  output: uint,
  cacheRead: uint,
  cacheWrite: uint,
  cacheWrite1h: uint.optional(),
}).refine((x) => (x.cacheWrite1h ?? 0) <= x.cacheWrite);
const rate = z.number().nonnegative();
// SDK usage is descriptive only. Host receipts use the strict token schema above.
const usage = obj({
  input: rate,
  output: rate,
  cacheRead: rate,
  cacheWrite: rate,
  cacheWrite1h: rate.optional(),
  reasoning: rate.optional(),
  imageOutput: rate.optional(),
  totalTokens: rate,
  cost: obj({
    input: rate,
    output: rate,
    cacheRead: rate,
    cacheWrite: rate,
    total: rate,
    totalFromProvider: z.boolean().optional(),
  }),
}).catch(() => ({
  input: 0,
  output: 0,
  cacheRead: 0,
  cacheWrite: 0,
  totalTokens: 0,
  cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
}));
const txt = obj({
  type: z.literal('text'),
  text: str,
  textSignature: str.optional(),
});
const thinking = obj({
  type: z.literal('thinking'),
  thinking: str,
  thinkingSignature: str.optional(),
  redacted: z.boolean().optional(),
});
const tool = obj({
  type: z.literal('toolCall'),
  id: toolCallId,
  name: str,
  arguments: json,
  thoughtSignature: str.optional(),
  namespace: str.optional(),
  argumentsError: str.optional(),
});
const parts = z.array(z.union([txt, thinking, tool]));
const content = z.union([str, z.array(txt)]);
const system = obj({
  role: z.literal('system'),
  timestamp: uint,
  content,
  sections: z.record(str, str.nullable()).optional(),
  toolsAdded: z
    .array(
      obj({
        name: str,
        description: str,
        parameters: json,
        constrainedSampling: z
          .union([
            z.literal(false),
            obj({
              type: z.literal('json_schema'),
              strict: z.enum(['prefer', 'require']),
            }),
            obj({
              type: z.literal('grammar'),
              variants: obj({
                openai_regex: str.optional(),
                openai_lark: str.optional(),
              }),
            }),
          ])
          .optional(),
      }),
    )
    .optional(),
  toolsRemoved: z.array(obj({ name: str })).optional(),
});
const msg = z.discriminatedUnion('role', [
  system,
  obj({
    role: z.literal('user'),
    timestamp: uint,
    content: z.union([str, z.array(z.union([txt, journalImage]))]),
  }),
  obj({
    role: z.literal('assistant'),
    timestamp: uint,
    content: parts,
    api: id,
    provider: id,
    model: id,
    responseId: str.optional(),
    errorMessage: str.optional(),
    rawStopReason: str.optional(),
    diagnostics: z
      .array(
        obj({
          type: str,
          timestamp: uint,
          error: obj({
            name: str.optional(),
            message: str,
            stack: str.optional(),
            code: z.union([str, z.number()]).optional(),
          }).optional(),
          details: json.optional(),
        }),
      )
      .optional(),
    responseModel: str.optional(),
    providerThinkingLevel: str.optional(),
    thinkingLevel: id.optional(),
    usage,
    stopReason: z.enum([
      'stop',
      'length',
      'toolUse',
      'aborted',
      'error',
      'deferred',
    ]),
    deferred: obj({
      provider: str,
      modelId: str,
      api: str,
      id: str,
      expiresAt: rate.optional(),
      pollAfterMs: rate.optional(),
      data: z.json().optional(),
    }).optional(),
    durationMs: rate.optional(),
    endTurn: z.boolean().optional(),
  }),
  obj({
    role: z.literal('toolResult'),
    timestamp: uint,
    toolCallId,
    toolName: str,
    content: z.array(txt),
    details: z.json().optional(),
    usage: usage.optional(),
    nestedCalls: obj({
      complete: z.boolean(),
      calls: z.array(
        obj({
          id: toolCallId,
          name: str,
          arguments: json.optional(),
          argumentsBytes: uint.optional(),
          status: z.enum(['ok', 'error', 'unfinished']),
          durationMs: rate.optional(),
          error: str.optional(),
        }),
      ),
    }).optional(),
    isError: z.boolean(),
    durationMs: rate.optional(),
  }),
]);
const base = { id, parentId: id.nullable(), timestamp: date };
const summary = {
  summary: str,
  details: obj({
    readFiles: z.array(str),
    modifiedFiles: z.array(str),
  }).optional(),
  usage: usage.optional(),
  fromHook: z.literal(false).optional(),
};
const entry = z.discriminatedUnion('type', [
  obj({ ...base, type: z.literal('message'), message: msg }),
  obj({
    ...base,
    type: z.literal('thinking_level_change'),
    thinkingLevel: z.enum([
      'off',
      'minimal',
      'low',
      'medium',
      'high',
      'xhigh',
      'max',
    ]),
  }),
  obj({ ...base, type: z.literal('model_change'), provider: id, modelId: id }),
  obj({
    ...base,
    type: z.literal('usage'),
    kind: str,
    provider: str,
    model: str,
    usage,
    note: str.optional(),
  }),
  obj({
    ...base,
    type: z.literal('compaction'),
    ...summary,
    firstKeptEntryId: id,
    tokensBefore: rate,
    systemMessage: system.optional(),
  }),
  obj({ ...base, type: z.literal('branch_summary'), ...summary, fromId: id }),
  obj({
    ...base,
    type: z.literal('label'),
    targetId: id,
    label: str.optional(),
  }),
  obj({ ...base, type: z.literal('session_info'), name: str.optional() }),
  obj({
    ...base,
    type: z.literal('context_edit'),
    targetId: id,
    replacement: obj({ content: z.union([str, parts]) }).nullable(),
  }),
  obj({
    ...base,
    type: z.literal('custom'),
    customType: str,
    data: z.json().optional(),
  }),
  obj({
    ...base,
    type: z.literal('custom_message'),
    customType: str,
    content,
    details: z.json().optional(),
    display: z.boolean(),
  }),
]);
type Entry = z.infer<typeof entry>;
const identity = obj({
  nativeId: uuid,
  session: id,
  provider: z.literal('ptah-pi'),
  profile: z.literal('pi'),
  workspace: id,
  root: str,
  source: z.enum(['unsloth-local', 'anthropic']),
  connection: id,
  model: id,
  modelRevision: id,
});
export type PiHistoryBinding = z.infer<typeof identity>;
type Anchor = Parameters<
  NonNullable<PiChatRuntimePort['branches']>['rewind']
>[1];
type Owner = Pick<
  PiHistoryBinding,
  'nativeId' | 'session' | 'workspace' | 'root'
>;
function verifyBinding(
  expected: PiHistoryBinding,
  stored: PiHistoryBinding | undefined,
  approvedPreviousRevision?: string,
) {
  if (
    !stored ||
    !isDeepStrictEqual(
      { ...expected, modelRevision: stored.modelRevision },
      stored,
    )
  )
    refuse('mismatch');
  if (
    expected.modelRevision !== stored.modelRevision &&
    approvedPreviousRevision !== stored.modelRevision
  )
    refuse('model-revision-changed');
}
const header = obj({
  type: z.literal('session'),
  version: z.literal(3),
  id: uuid,
  cwd: str,
  timestamp: date,
});
const purpose = z.enum(['prompt', 'continuation', 'compaction']);
const turn = { turn: id, generation: uint };
const record = z.discriminatedUnion('kind', [
  obj({
    kind: z.literal('open'),
    sdk: z.literal('1.10.0'),
    binding: identity,
    header,
  }),
  obj({
    kind: z.literal('revision'),
    previous: id,
    current: id,
    model: id.optional(),
  }),
  obj({
    kind: z.literal('recovery'),
    id: uuid,
    timestamp: date,
    damagedTail: z.literal(true).optional(),
  }),
  obj({
    kind: z.literal('begin'),
    ...turn,
    effort: z.enum(['low', 'medium', 'high', 'xhigh', 'max']).optional(),
  }),
  obj({
    kind: z.literal('entry'),
    ...turn,
    entry,
    displayText: str.optional(),
    clientMessageId: id.optional(),
    peerLabel: str.optional(),
  }),
  obj({
    kind: z.literal('end'),
    ...turn,
    status: z.enum(['completed', 'failed', 'interrupted']),
  }),
  obj({ kind: z.literal('pending'), ...turn, request: id, purpose }),
  obj({
    kind: z.literal('settle'),
    ...turn,
    request: id,
    counts: tokens.nullable(),
  }),
]);
type RecordBody = z.infer<typeof record>;
interface Turn {
  turn: string;
  generation: number;
}
export interface PiJournalReceipt extends Turn {
  request: string;
  purpose: z.infer<typeof purpose>;
  state: 'pending' | 'observed' | 'unknown';
  counts: PiTokenCounts | null;
  model: string;
  modelRevision: string;
  source: PiHistoryBinding['source'];
  connection: string;
  billingBasis: 'local' | 'api-key';
}
export interface PiDisplayEvent {
  id: string;
  turn: string;
  clientMessageId?: string;
  kind:
    | 'user'
    | 'assistant'
    | 'toolResult'
    | 'compaction'
    | 'interrupted'
    | 'custom';
  text: string;
}
const interruption = 'Turn interrupted. Side effects may have happened.';
function project(
  e: Entry,
  turnId: string,
  displayText?: string,
  clientMessageId?: string,
): PiDisplayEvent | undefined {
  const event = { id: 'entry/' + e.id, turn: turnId, clientMessageId };
  if (e.type === 'compaction' || e.type === 'branch_summary')
    return { ...event, kind: 'compaction', text: 'Conversation compacted.' };
  if (e.type === 'custom_message' && e.display)
    return {
      ...event,
      kind: 'custom',
      text:
        typeof e.content === 'string'
          ? e.content
          : e.content.map((p) => p.text).join(''),
    };
  if (e.type !== 'message' || e.message.role === 'system') return;
  const { role, content: body } = e.message;
  if (role === 'user' && displayText !== undefined)
    return { ...event, kind: role, text: displayText };
  return {
    ...event,
    kind: role,
    text:
      typeof body === 'string'
        ? body
        : body
            .map((p) =>
              p.type === 'text' ? p.text : p.type === 'toolCall' ? p.name : '',
            )
            .join(''),
  };
}
const hash = (value: string) =>
  createHash('sha256').update(value).digest('hex');
const envelope = obj({
  version: z.literal(1),
  previous: str,
  body: record,
  checksum: str,
});
/** Replay only displayable fields. SDK metadata and diagnostics stay in main. */
const partOrder = { thinking: 0, text: 1, toolCall: 2 };
const replayEvents = 5_000,
  replayChars = 2_000_000;
// Use ACP's replay budgets, counting the whole serialized event including tool inputs.
function replay(session: string, rows: RecordBody[], damaged: boolean) {
  const stream: FlatStreamEventUnion[] = [];
  let chars = 0,
    omitted = false;
  const append = (events: FlatStreamEventUnion[]) => {
    for (const event of events) {
      if (!stream.length && event.eventType !== 'message_start') continue;
      stream.push(event);
      chars += JSON.stringify(event).length + 1;
      // Reserve room for the two fixed notices. Drop whole messages, including
      // the rest of an oversized one, so a tool result never loses its start.
      while (stream.length > replayEvents - 6 || chars > replayChars - 5_000) {
        omitted = true;
        let count = 0;
        do {
          chars -= JSON.stringify(stream[count++]).length + 1;
        } while (
          count < stream.length &&
          stream[count].eventType !== 'message_start'
        );
        stream.splice(0, count);
      }
    }
  };
  let sequence = 0,
    time = 0;
  const projector = createFlatStreamProjector({
    sessionId: session,
    now: () => time,
  });
  const pending = new Map<string, string>();
  for (const row of rows) {
    if (row.kind !== 'entry' && row.kind !== 'end') continue;
    const emit = (body: ProviderSessionEventBody) => {
      append(
        projector
          .project({
            ...body,
            contextId: session,
            turnId: row.turn,
            processGeneration: row.generation,
            sequence: ++sequence,
            replayed: true,
          })
          .map((event) =>
            body.type === 'userText' &&
            event.eventType === 'message_start' &&
            row.kind === 'entry' &&
            row.peerLabel
              ? { ...event, inboundPeer: { label: row.peerLabel } }
              : event,
          ),
      );
    };
    if (row.kind === 'end') {
      for (const [toolId, toolName] of pending)
        emit({
          type: 'toolCompleted',
          toolId,
          toolName,
          status: 'cancelled',
          output: '',
        });
      pending.clear();
      if (row.status === 'interrupted')
        emit({ type: 'textDelta', itemId: 'interrupted', delta: interruption });
      emit({ type: 'terminal', status: row.status, disposition: 'reusable' });
      continue;
    }
    const entry = row.entry;
    time = Date.parse(entry.timestamp);
    const display = project(
      entry,
      row.turn,
      row.displayText,
      row.clientMessageId,
    );
    if (!display) continue;
    if (entry.type === 'message' && entry.message.role === 'assistant') {
      const parts = [...entry.message.content].sort(
        (a, b) => partOrder[a.type] - partOrder[b.type],
      );
      for (const [index, part] of parts.entries()) {
        const itemId = display.id + '/' + index;
        if (part.type === 'text')
          emit({ type: 'textDelta', itemId, delta: part.text });
        else if (part.type === 'thinking') {
          if (!part.redacted)
            emit({
              type: 'reasoning',
              itemId,
              text: part.thinking,
              phase: 'delta',
            });
        } else {
          const serialized = JSON.stringify(part.arguments);
          pending.set(part.id, part.name);
          emit({
            type: 'toolStarted',
            toolId: part.id,
            toolName: part.name,
            ...(part.name === 'Agent' && { isTaskTool: true }),
            input:
              Buffer.byteLength(serialized) <= PI_CHUNK_BYTES
                ? part.arguments
                : { truncated: true, preview: serialized.slice(0, 4096) },
          });
        }
      }
    } else if (
      entry.type === 'message' &&
      entry.message.role === 'toolResult'
    ) {
      const { toolCallId: toolId, toolName, isError } = entry.message;
      pending.delete(toolId);
      emit({
        type: 'toolCompleted',
        toolId,
        toolName,
        status: isError ? 'failed' : 'completed',
        output: display.text.slice(0, 65536),
      });
    } else if (display.kind === 'user')
      emit({ type: 'userText', itemId: display.id, text: display.text });
    else emit({ type: 'textDelta', itemId: display.id, delta: display.text });
  }
  function notice(
    id: string,
    delta: string,
    timestamp: number,
  ): FlatStreamEventUnion[] {
    const base = {
      sessionId: session,
      timestamp,
      messageId: id,
      source: 'history' as const,
    };
    return [
      {
        ...base,
        id: id + '/start',
        eventType: 'message_start',
        role: 'assistant',
      },
      {
        ...base,
        id: id + '/text',
        eventType: 'text_delta',
        blockIndex: 0,
        delta,
      },
      { ...base, id: id + '/end', eventType: 'message_complete' },
    ];
  }
  if (omitted)
    stream.unshift(
      ...notice(
        'pi/omitted',
        'Earlier messages were omitted from this view.',
        stream[0]?.timestamp ?? time,
      ),
    );
  if (damaged)
    stream.push(
      ...notice(
        'pi/damaged',
        'The last saved entry was damaged and is not shown.',
        time,
      ),
    );
  return stream;
}
class JournalState {
  effort?: string;
  binding?: PiHistoryBinding;
  header?: z.infer<typeof header>;
  active?: Turn;
  readonly turns = new Set<string>();
  readonly receipts = new Map<string, PiJournalReceipt>();
  private pendingReceipt?: PiJournalReceipt;
  readonly events: PiDisplayEvent[] = [];
  readonly entries: Entry[] = [];
  readonly ids = new Set<string>();
  corruptTail = false;
  needsNotice = false;
  cursor = 0;
  seq = 0;
  checksum = '';
  capacity() {
    const remainingBytes = MAX_FILE - this.cursor;
    const remainingRecords = MAX_RECORDS - this.seq;
    return {
      remainingBytes,
      remainingRecords,
      turnReserveBytes: TURN_BYTES,
      turnReserveRecords: TURN_RECORDS,
      canBeginTurn:
        remainingBytes >= TURN_BYTES && remainingRecords >= TURN_RECORDS,
    };
  }
  apply(row: RecordBody) {
    if (row.kind === 'open') {
      if (
        this.binding ||
        row.header.id !== row.binding.nativeId ||
        row.header.cwd !== row.binding.root
      )
        refuse('corrupt');
      this.binding = row.binding;
      this.header = row.header;
      return;
    }
    if (!this.binding) refuse('corrupt');
    if (row.kind === 'revision') {
      if (this.active || this.binding.modelRevision !== row.previous)
        refuse('mismatch');
      this.binding = {
        ...this.binding,
        modelRevision: row.current,
        model: row.model ?? this.binding.model,
      };
      return;
    }
    if (row.kind === 'recovery') {
      if (
        this.active ||
        (!this.needsNotice && !row.damagedTail) ||
        this.ids.has(row.id)
      )
        refuse('corrupt');
      this.entries.push({
        type: 'custom_message',
        customType: 'ptah-turn-recovery',
        id: row.id,
        parentId: this.entries.at(-1)?.id ?? null,
        timestamp: row.timestamp,
        display: false,
        content:
          'An earlier turn ended before completion. Side effects may have happened. Check the current state before continuing.',
      });
      this.ids.add(row.id);
      this.needsNotice = false;
      return;
    }
    if (row.kind === 'begin') {
      if (this.active || this.turns.has(row.turn)) refuse('invalid-turn');
      this.turns.add(row.turn);
      this.effort = row.effort;
      this.active = { turn: row.turn, generation: row.generation };
      return;
    }
    if (
      row.turn !== this.active?.turn ||
      row.generation !== this.active?.generation
    )
      refuse('invalid-turn');
    if (row.kind === 'entry') {
      const e = row.entry;
      if (
        e.type === 'message' &&
        e.message.role === 'user' &&
        Array.isArray(e.message.content)
      ) {
        const images = e.message.content.filter(
          (part) => part.type === 'image',
        );
        if (
          images.length &&
          (!acceptsImages(this.binding.source, this.binding.model) ||
            !validImages(images))
        )
          refuse('invalid-entry');
      }
      if (
        this.ids.has(e.id) ||
        e.parentId !== (this.entries.at(-1)?.id ?? null)
      )
        refuse('invalid-entry');
      const ref =
        'firstKeptEntryId' in e
          ? e.firstKeptEntryId
          : 'targetId' in e
            ? e.targetId
            : 'fromId' in e
              ? e.fromId
              : undefined;
      if (
        ref &&
        !(e.type === 'compaction' && e.firstKeptEntryId === e.id) &&
        !this.ids.has(ref)
      )
        refuse('invalid-entry');
      if (
        (e.type === 'model_change' &&
          (e.modelId !== this.binding.model || e.provider !== 'ptah-relay')) ||
        (e.type === 'message' &&
          e.message.role === 'assistant' &&
          (e.message.model !== this.binding.model ||
            e.message.provider !== 'ptah-relay' ||
            e.message.api !==
              (this.binding.source === 'anthropic'
                ? 'anthropic-messages'
                : 'openai-completions')))
      )
        refuse('mismatch');
      this.entries.push(e);
      this.ids.add(e.id);
      const display = project(
        e,
        row.turn,
        row.displayText,
        row.clientMessageId,
      );
      if (display) this.events.push(display);
      return;
    }
    if (row.kind === 'pending') {
      if (this.receipts.has(row.request) || this.pendingReceipt)
        refuse('invalid-turn');
      this.pendingReceipt = {
        turn: row.turn,
        generation: row.generation,
        request: row.request,
        purpose: row.purpose,
        model: this.binding.model,
        modelRevision: this.binding.modelRevision,
        source: this.binding.source,
        connection: this.binding.connection,
        billingBasis: piBillingBasis(this.binding.source),
        state: 'pending',
        counts: null,
      };
      this.receipts.set(row.request, this.pendingReceipt);
      return;
    }
    if (row.kind === 'settle') {
      const receipt = this.receipts.get(row.request);
      if (!receipt || receipt.turn !== row.turn || receipt.state !== 'pending')
        refuse('invalid-turn');
      receipt.state = row.counts ? 'observed' : 'unknown';
      receipt.counts = row.counts;
      this.pendingReceipt = undefined;
      return;
    }
    if (this.pendingReceipt) {
      this.pendingReceipt.state = 'unknown';
      this.pendingReceipt = undefined;
    }
    if (row.status !== 'completed') this.needsNotice = true;
    if (row.status === 'interrupted')
      this.events.push({
        kind: 'interrupted',
        turn: row.turn,
        id: 'turn/' + row.turn,
        text: interruption,
      });
    this.active = undefined;
  }
}
function parse<T>(schema: z.ZodType<T>, input: unknown, reason: Reason): T {
  const result = schema.safeParse(input);
  if (!result.success) return refuse(reason);
  return result.data;
}
function load(
  fd: number,
  allowPrefix: boolean,
  rows?: RecordBody[],
  saved?: PiHistoryBinding,
): JournalState {
  const stat = fstatSync(fd);
  if (!stat.isFile() || !isPrivateMode(stat.mode)) refuse('unsafe');
  if (stat.size > MAX_FILE) refuse('limit');
  const bytes = readFileSync(fd),
    state = new JournalState();
  while (state.cursor < bytes.length) {
    const end = bytes.indexOf(10, state.cursor);
    if (end < 0) {
      if (rows) state.corruptTail = true;
      break;
    }
    if (end - state.cursor > MAX_RECORD || state.seq >= MAX_RECORDS)
      refuse('corrupt');
    let frame: z.infer<typeof envelope>;
    try {
      const line = JSON.parse(bytes.toString('utf8', state.cursor, end));
      frame = parse(envelope, line, 'corrupt');
      const digest = hash(JSON.stringify([1, state.checksum, line.body]));
      if (frame.previous !== state.checksum || frame.checksum !== digest)
        refuse('corrupt');
    } catch {
      // degradation-audit: reported — A writable restore marks only the final complete line corrupt.
      if (state.header && (allowPrefix || end + 1 === bytes.length)) {
        state.corruptTail = true;
        break;
      }
      refuse('corrupt');
    }
    // The saved choice commits a model change. A crash before its atomic
    // replacement can leave exactly one unused revision at the journal tip.
    if (
      saved &&
      end + 1 === bytes.length &&
      frame.body.kind === 'revision' &&
      frame.body.model &&
      frame.body.model !== saved.model &&
      frame.body.previous === saved.modelRevision &&
      !state.active &&
      isDeepStrictEqual(saved, state.binding)
    )
      break;
    state.apply(frame.body);
    rows?.push(frame.body);
    state.checksum = frame.checksum;
    state.seq++;
    state.cursor = end + 1;
  }
  if (!state.header) refuse('corrupt');
  return state;
}
const readFlags =
  constants.O_RDONLY | constants.O_NONBLOCK | constants.O_NOFOLLOW;

function checkPrivateDirectory(path: string) {
  const stat = lstatSync(path);
  if (
    !stat.isDirectory() ||
    !isPrivateMode(stat.mode) ||
    realpathSync(path) !== path
  )
    refuse('unsafe');
}

function syncDir(path: string) {
  if (process.platform === 'win32') return;
  const fd = openSync(path, 'r');
  try {
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
}
interface Writer {
  fd: number;
  lock: DatabaseSync;
  state: JournalState;
  pendingModel?: PiHistoryBinding;
  checkpoints?: { user: string; seen: Set<string> };
}
function activeEntries(entries: Entry[]) {
  const compact = [...entries].reverse().find((e) => e.type === 'compaction');
  const start = compact
    ? entries.findIndex((e) => e.id === compact.firstKeptEntryId)
    : 0;
  return entries
    .slice(start)
    .filter((e) => e.type !== 'compaction' || e === compact);
}

function activeHistory(entries: Entry[]) {
  const active = activeEntries(entries);
  let images = 0;
  const text = JSON.stringify(
    active.map((entry) => {
      if (
        entry.type !== 'message' ||
        entry.message.role !== 'user' ||
        !Array.isArray(entry.message.content)
      )
        return entry;
      const content = entry.message.content.map((part) => {
        if (part.type !== 'image') return part;
        images++;
        return { type: 'image' };
      });
      return { ...entry, message: { ...entry.message, content } };
    }),
  );
  return { text, images };
}

function anchorIndex(users: PiDisplayEvent[], anchor: Anchor) {
  const { messageId } = anchor;
  if (!messageId) return refuse('message-not-found');
  const matches = users
    .map((u, index) =>
      u.clientMessageId === messageId ||
      u.id === messageId ||
      u.id === 'entry/' + messageId ||
      u.turn + ':user:' + u.id === messageId
        ? index
        : undefined,
    )
    .filter((value): value is number => value !== undefined);
  if (matches.length === 1) return matches[0];
  // A text occurrence cannot prove identity when prompts repeat or carry files.
  return refuse('message-not-found');
}

export interface PiJournalOptions {
  workspaceId(request: Request): string | undefined;
  /** Host descriptor revision covering model deployment, protocol and effective context/output limits. */
  modelRevision(request: Request): string;
  modelChange?(request: Request):
    | {
        model: string;
        modelRevision: string;
        fits(history: string, images: number): boolean;
      }
    | undefined;
  /** Main's credential filter. Replace protected values, including rotated values, with [redacted]. */
  redactText(value: string): string;
}
export class PiHistory implements RuntimeJournal {
  private readonly writers = new Map<string, Writer>();
  constructor(
    private readonly directory: string,
    private readonly mode:
      PiJournalOptions | Pick<PiJournalOptions, 'redactText'> | 'read-only',
  ) {
    boundary(() => {
      if (!isAbsolute(directory)) refuse('unsafe');
      if (mode !== 'read-only')
        mkdirSync(directory, { recursive: true, mode: 0o700 });
      if (
        realpathSync(directory) !== directory ||
        !isPrivateMode(lstatSync(directory).mode)
      )
        refuse('unsafe');
      if (mode !== 'read-only') syncDir(join(directory, '..'));
    });
  }
  private get options() {
    if (this.mode === 'read-only' || !('workspaceId' in this.mode))
      return refuse('unsafe');
    return this.mode;
  }
  private filename(nativeId: string) {
    return join(this.directory, parse(uuid, nativeId, 'foreign') + '.jsonl');
  }
  private index(session: string) {
    return join(this.directory, 'chat-' + hash(session));
  }
  binding(request: Request, nativeId: string): PiHistoryBinding {
    if (request.attach && request.attach.nativeSessionId !== nativeId)
      refuse('foreign');
    const workspace = this.options.workspaceId(request);
    if (!workspace) refuse('closed-root');
    let root: string;
    try {
      root = realpathSync(request.policy.cwd);
      if (!statSync(root).isDirectory()) refuse('closed-root');
    } catch {
      return refuse('closed-root');
    }
    const rel = relative(root, this.directory);
    if (!isAbsolute(rel) && rel !== '..' && !rel.startsWith('..' + sep))
      refuse('unsafe');
    return parse(
      identity,
      {
        nativeId,
        session: request.runId,
        provider: 'ptah-pi',
        profile: request.profile,
        workspace,
        root,
        source: request.source.sourceId,
        connection: request.source.connectionId,
        model: request.model,
        modelRevision: this.options.modelRevision(request),
      },
      'mismatch',
    );
  }
  private lock(nativeId: string) {
    if (this.mode === 'read-only') return refuse('unsafe');
    const path = this.filename(nativeId) + '.lock';
    const fd = openSync(
      path,
      constants.O_CREAT | constants.O_RDWR | constants.O_NOFOLLOW,
      0o600,
    );
    closeSync(fd);
    const db = new DatabaseSync(path);
    try {
      db.exec('BEGIN IMMEDIATE');
      return db;
    } catch {
      db.close();
      return refuse('busy');
    }
  }
  private screen(value: string) {
    if (
      this.mode === 'read-only' ||
      this.mode.redactText(value) !== value ||
      /\b(?:authorization|proxy-authorization|x-api-key|api[_-]?key|access[_-]?token|cookie|set-cookie|headers?|errorMessage|rawError|errorBody|fullOutputError)"?\s*[:=]|\bBearer\s+\S|\b[a-z][a-z0-9+.-]{0,31}:\/\/[^/\s"]+@|[?&](?:token|key|signature)=|\bsk-(?:ant-)?[a-z0-9_-]{8,}/i.test(
        value,
      )
    )
      refuse('unsafe');
  }
  private storedEntry(raw: WireEntry): Entry {
    const redact = (value: unknown, depth: number): unknown => {
      if (depth > 48) refuse('limit');
      if (typeof value === 'string') {
        if (value.length > MAX_RECORD) refuse('limit');
        return this.options.redactText(value);
      }
      if (Array.isArray(value)) return value.map((v) => redact(v, depth + 1));
      if (value && typeof value === 'object') {
        const result: Record<string, unknown> = Object.create(null);
        for (const [key, child] of Object.entries(value)) {
          const clean = this.options.redactText(key);
          let unique = clean;
          let suffix = 1;
          while (unique === '__proto__' || Object.hasOwn(result, unique))
            unique = clean + '-' + suffix++;
          result[unique] = redact(child, depth + 1);
        }
        return result;
      }
      return value;
    };
    const clean = redact(raw, 0);
    if (Buffer.byteLength(JSON.stringify(clean)) > MAX_RECORD) refuse('limit');
    const e = parse(entry, clean, 'invalid-entry');
    if (e.type === 'message') {
      const m = e.message;
      if (m.role === 'assistant') {
        // A deferred provider handle can contain a token and is never resumed here.
        delete m.deferred;
        delete m.errorMessage;
        delete m.diagnostics;
        delete m.rawStopReason;
        for (const part of m.content)
          if (part.type === 'toolCall') delete part.argumentsError;
      }
      if (m.role === 'toolResult')
        for (const call of m.nestedCalls?.calls ?? []) delete call.error;
    }
    return e;
  }
  private commit(writer: Writer, input: RecordBody) {
    const body = parse(record, input, 'invalid-entry');
    this.screen(
      JSON.stringify(
        body.kind === 'open'
          ? [body.binding, body.header]
          : body.kind === 'entry'
            ? [body.turn, body.generation]
            : body,
      ),
    );
    const state = writer.state;
    const checksum = hash(JSON.stringify([1, state.checksum, body]));
    const line =
      JSON.stringify({ version: 1, previous: state.checksum, body, checksum }) +
      '\n';
    const size = Buffer.byteLength(line);
    const reservedRecords =
      body.kind === 'recovery' ? 0 : body.kind === 'end' ? 1 : 2;
    if (
      size > MAX_RECORD ||
      state.cursor + size > MAX_FILE - reservedRecords * 2048 ||
      state.seq >= MAX_RECORDS - reservedRecords
    )
      refuse('limit');
    state.apply(body);
    try {
      const bytes = Buffer.from(line);
      for (let sent = 0; sent < size;)
        sent += writeSync(
          writer.fd,
          bytes,
          sent,
          size - sent,
          state.cursor + sent,
        );
      fsyncSync(writer.fd);
    } catch {
      if (state.binding) this.close(state.binding.nativeId);
      return refuse('io');
    }
    state.checksum = checksum;
    state.cursor += size;
    state.seq++;
  }
  create(request: Request, nativeId: string) {
    return boundary(() => {
      if (request.attach) refuse('mismatch');
      return this.createBound(this.binding(request, nativeId), []);
    });
  }
  private createBound(binding: PiHistoryBinding, rows: RecordBody[]) {
    return boundary(() => {
      const nativeId = binding.nativeId,
        path = this.filename(nativeId),
        index = this.index(binding.session);
      const lock = this.lock(nativeId);
      let fd: number | undefined,
        linked = false;
      try {
        if (existsSync(path) || existsSync(index)) refuse('foreign');
        fd = openSync(path, 'wx+', 0o600);
        const writer = { fd, lock, state: new JournalState() };
        this.commit(writer, {
          kind: 'open',
          sdk: '1.10.0',
          binding,
          header: {
            type: 'session',
            version: 3,
            id: nativeId,
            cwd: binding.root,
            timestamp: new Date().toISOString(),
          },
        });
        for (const row of rows) this.commit(writer, row);
        linkSync(path, index);
        linked = true;
        syncDir(this.directory);
        this.writers.set(nativeId, writer);
        return binding;
      } catch (error) {
        if (linked) unlinkSync(index);
        if (fd !== undefined) {
          closeSync(fd);
          unlinkSync(path);
        }
        lock.close();
        throw error;
      }
    });
  }
  private openBound(
    binding: PiHistoryBinding | Owner,
    writable: boolean,
    approvedPreviousRevision?: string,
    rows?: RecordBody[],
    directory = this.directory,
    writer?: Writer,
  ) {
    const path = join(directory, basename(this.filename(binding.nativeId)));
    const index = join(directory, basename(this.index(binding.session)));
    if (!rows && !existsSync(path)) refuse('missing');
    if (!rows && !existsSync(index)) refuse('foreign');
    const fd = openSync(
      path,
      writable
        ? // Not O_APPEND: Windows cannot truncate a damaged end in that mode.
          constants.O_RDWR | constants.O_NOFOLLOW
        : readFlags,
    );
    try {
      const a = fstatSync(fd),
        b = lstatSync(index);
      if (!a.isFile() || !isPrivateMode(a.mode)) refuse('unsafe');
      if (a.ino !== b.ino || a.dev !== b.dev || !b.isFile()) refuse('foreign');
      if (writer) {
        const live = fstatSync(writer.fd);
        if (live.ino !== a.ino || live.dev !== a.dev) refuse('busy');
      }
      // Display accepts a damaged end, as a restore does, but not a damaged middle.
      const saved =
        writable && 'modelRevision' in binding ? binding : undefined;
      const state = load(fd, !writable && !rows, rows, saved);
      if (writer && writer.state.checksum !== state.checksum) refuse('busy');
      if ('modelRevision' in binding)
        verifyBinding(binding, state.binding, approvedPreviousRevision);
      else if (
        writable ||
        !rows ||
        !state.binding ||
        binding.session !== state.binding.session ||
        binding.nativeId !== state.binding.nativeId ||
        binding.workspace !== state.binding.workspace ||
        binding.root !== state.binding.root
      )
        refuse('mismatch');
      if (writable && state.cursor !== a.size) {
        ftruncateSync(fd, state.cursor);
        fsyncSync(fd);
      }
      return { fd, state };
    } catch (error) {
      closeSync(fd);
      throw error;
    }
  }
  restore(
    request: Request,
    approval?: { previousRevision: string; newRevision: string },
  ): WireEntry[] {
    const native = request.attach?.nativeSessionId;
    if (native === undefined) {
      if (existsSync(this.index(request.runId))) refuse('mismatch');
      return [];
    }
    return boundary(() => {
      const binding = this.binding(request, native);
      if (!existsSync(this.filename(native))) refuse('missing');
      const lock = this.lock(native);
      let opened: ReturnType<PiHistory['openBound']> | undefined;
      try {
        const change = this.options.modelChange?.(request);
        const previous = change
          ? {
              ...binding,
              model: change.model,
              modelRevision: change.modelRevision,
            }
          : binding;
        opened = this.openBound(
          previous,
          true,
          !change && approval?.newRevision === binding.modelRevision
            ? approval.previousRevision
            : undefined,
        );
        const { state } = opened;
        if (change) {
          const { text, images } = activeHistory(state.entries);
          if (!change.fits(text, images)) refuse('limit');
        }
        if (state.active)
          this.commit(
            { ...opened, lock },
            { kind: 'end', ...state.active, status: 'interrupted' },
          );
        if (state.needsNotice || state.corruptTail)
          this.commit(
            { ...opened, lock },
            {
              kind: 'recovery',
              ...(state.corruptTail ? { damagedTail: true as const } : {}),
              id: randomUUID(),
              timestamp: new Date().toISOString(),
            },
          );
        if (
          state.binding &&
          !change &&
          state.binding.modelRevision !== binding.modelRevision
        )
          this.commit(
            { ...opened, lock },
            {
              kind: 'revision',
              previous: state.binding.modelRevision,
              current: binding.modelRevision,
            },
          );
        if (!state.header) refuse('corrupt');
        const history = structuredClone([
          state.header,
          ...state.entries,
        ]) as WireEntry[];
        this.writers.set(native, {
          ...opened,
          lock,
          pendingModel: change ? binding : undefined,
        });
        return history;
      } catch (error) {
        if (opened) closeSync(opened.fd);
        lock.close();
        throw error;
      }
    });
  }
  /** A failed worker start must leave the saved chat and journal on the previous model. */
  acceptModel(native: string) {
    const writer = this.writers.get(native);
    const binding = writer?.pendingModel;
    const previous = writer?.state.binding;
    if (!writer || !binding || !previous) return refuse('mismatch');
    this.commit(writer, {
      kind: 'revision',
      previous: previous.modelRevision,
      current: binding.modelRevision,
      model: binding.model,
    });
    writer.pendingModel = undefined;
  }
  private writer(op: PiOperation) {
    const w = this.writers.get(op.nativeId);
    if (!w) refuse('missing');
    verifyBinding(this.binding(op.request, op.nativeId), w.state.binding);
    return w;
  }
  /**
   * The writer for the records that close started work. `beginTurn` and
   * `pending` checked the binding, and the state accepts only the active turn.
   * Do not read the live consent again: a removed model or a close ends it
   * before the turn ends.
   */
  private closingWriter(op: PiOperation) {
    const w = this.writers.get(op.nativeId);
    if (!w) refuse('missing');
    if (w.state.binding?.session !== op.request.runId) refuse('mismatch');
    return w;
  }
  /** The binding of a journal that this process writes. */
  openBinding(nativeId: string) {
    return this.writers.get(nativeId)?.state.binding;
  }
  activeImageBytes(nativeId: string) {
    let bytes = 0;
    for (const entry of activeEntries(
      this.writers.get(nativeId)?.state.entries ?? [],
    )) {
      if (
        entry.type !== 'message' ||
        entry.message.role !== 'user' ||
        !Array.isArray(entry.message.content)
      )
        continue;
      for (const part of entry.message.content)
        if (part.type === 'image') bytes += part.data.length;
    }
    return bytes;
  }
  lastEffort(nativeId: string) {
    return this.writers.get(nativeId)?.state.effort;
  }
  capacity(op: PiOperation) {
    return this.writer(op).state.capacity();
  }
  beginTurn(op: PiOperation) {
    if (op.signal.aborted) refuse('invalid-turn');
    const writer = this.writer(op);
    if (!writer.state.capacity().canBeginTurn) refuse('limit');
    this.commit(writer, {
      kind: 'begin',
      ...(op.effort ? { effort: op.effort } : {}),
      turn: op.turnId,
      generation: op.processGeneration,
    });
  }
  async append(
    op: PiOperation,
    raw: WireEntry,
    displayText?: string,
    identity?: { clientMessageId?: string; peerLabel?: string },
  ) {
    const w = this.writer(op);
    this.commit(w, {
      kind: 'entry',
      turn: op.turnId,
      generation: op.processGeneration,
      entry: this.storedEntry(raw),
      ...(displayText === undefined
        ? {}
        : { displayText: this.options.redactText(displayText) }),
      ...(identity?.clientMessageId && {
        clientMessageId: identity.clientMessageId,
      }),
      ...(identity?.peerLabel && { peerLabel: identity.peerLabel }),
    });
  }
  endTurn(op: PiOperation, status: 'completed' | 'interrupted' | 'failed') {
    this.commit(this.closingWriter(op), {
      kind: 'end',
      turn: op.turnId,
      generation: op.processGeneration,
      status,
    });
  }
  pending(op: PiOperation, request: string, why: z.infer<typeof purpose>) {
    if (op.signal.aborted) refuse('invalid-turn');
    this.commit(this.writer(op), {
      kind: 'pending',
      turn: op.turnId,
      generation: op.processGeneration,
      request,
      purpose: why,
    });
  }
  settle(op: PiOperation, request: string, counts: PiTokenCounts | null) {
    this.commit(this.closingWriter(op), {
      kind: 'settle',
      turn: op.turnId,
      generation: op.processGeneration,
      request,
      counts,
    });
  }
  private checkpoints(native: string) {
    return this.filename(native) + '.checkpoints';
  }
  checkpoint(op: PiOperation, input: PiCheckpoint) {
    boundary(() => {
      op.signal.throwIfAborted();
      const writer = this.writer(op);
      const state = writer.state;
      if (
        state.active?.turn !== op.turnId ||
        state.active.generation !== op.processGeneration
      )
        refuse('invalid-turn');
      const user = state.events
        .slice()
        .reverse()
        .find((e) => e.kind === 'user');
      if (!user) refuse('invalid-turn');
      checkPrivateDirectory(this.directory);
      if (writer.checkpoints?.user !== user.id)
        writer.checkpoints = { user: user.id, seen: new Set() };
      const { redactText } = this.options;
      const protectedText =
        (input.original !== null &&
          redactText(input.original) !== input.original) ||
        redactText(input.after) !== input.after;
      recordPiCheckpoint(
        this.checkpoints(op.nativeId),
        user.id,
        protectedText ? { protectedTarget: input.target } : input,
        writer.checkpoints.seen,
      );
    });
  }
  private withSource<T>(
    owner: Owner,
    action: (
      binding: PiHistoryBinding,
      rows: RecordBody[],
      users: PiDisplayEvent[],
    ) => T,
  ) {
    return boundary(() => {
      if (this.mode === 'read-only') refuse('unsafe');
      checkPrivateDirectory(this.directory);
      const writer = this.writers.get(owner.nativeId);
      const lock = writer ? undefined : this.lock(owner.nativeId);
      try {
        const rows: RecordBody[] = [];
        const { fd, state } = this.openBound(
          owner,
          false,
          undefined,
          rows,
          this.directory,
          writer,
        );
        closeSync(fd);
        if (state.active) refuse('busy');
        if (!state.binding || state.corruptTail) refuse('corrupt');
        return action(
          state.binding,
          rows,
          state.events.filter((e) => e.kind === 'user'),
        );
      } finally {
        lock?.close();
      }
    });
  }
  rewind(
    owner: Owner,
    anchor: Anchor,
    dryRun: boolean,
    approvedTargets?: readonly string[],
  ) {
    return this.withSource(owner, (binding, _rows, users) => {
      const from = anchorIndex(users, anchor);
      return rewindPiCheckpoints(
        this.checkpoints(binding.nativeId),
        binding.root,
        new Set(users.slice(from).map((u) => u.id)),
        dryRun,
        approvedTargets,
      );
    });
  }
  fork(owner: Owner, session: string, anchor?: Anchor) {
    return this.withSource(owner, (binding, rows, users) => {
      const open = rows.shift();
      if (open?.kind !== 'open') return refuse('corrupt');
      const nativeId = randomUUID();
      const initial = { ...open.binding, session, nativeId };
      let count = users.length;
      if (anchor) {
        count = anchorIndex(users, anchor);
        const end = rows.findIndex(
          (row) =>
            row.kind === 'entry' && 'entry/' + row.entry.id === users[count].id,
        );
        const last = rows[end];
        if (last?.kind !== 'entry') return refuse('message-not-found');
        // Retain later revision records so attach still uses the saved model.
        const revisions = rows
          .splice(end + 1)
          .filter((row) => row.kind === 'revision');
        rows.push(
          {
            kind: 'end',
            turn: last.turn,
            generation: last.generation,
            status: 'completed',
          },
          ...revisions,
        );
      }
      const target = { ...binding, session, nativeId };
      this.createBound(initial, rows);
      this.close(nativeId);
      try {
        copyPiCheckpoints(
          this.checkpoints(owner.nativeId),
          this.checkpoints(nativeId),
          new Set(users.slice(0, count).map((u) => u.id)),
        );
        return target;
      } catch (error) {
        this.delete(target);
        throw error;
      }
    });
  }
  read(binding: PiHistoryBinding | Owner, host?: PiHistory) {
    return boundary(() => {
      let lock: DatabaseSync | undefined;
      if (
        this.mode !== 'read-only' &&
        !existsSync(this.filename(binding.nativeId))
      )
        refuse('missing');
      try {
        if (this.mode !== 'read-only') lock = this.lock(binding.nativeId);
      } catch (error) {
        if (!(error instanceof PiHistoryError && error.reason === 'busy'))
          throw error;
      }
      try {
        const rows =
          this.mode === 'read-only' ? ([] as RecordBody[]) : undefined;
        const writer = host?.writers.get(binding.nativeId);
        const parent = dirname(this.directory);
        if (rows) {
          checkPrivateDirectory(parent);
          checkPrivateDirectory(this.directory);
        }
        const { fd, state } = rows
          ? this.openBound(
              binding,
              false,
              undefined,
              rows,
              this.directory,
              writer,
            )
          : this.openBound(binding, false);
        closeSync(fd);
        if ((lock || (rows && !writer)) && state.active) {
          const end = {
            kind: 'end',
            ...state.active,
            status: 'interrupted',
          } as const;
          state.apply(end);
          rows?.push(end);
        }
        return {
          events: state.events,
          model: state.binding?.model,
          stream: rows
            ? replay(binding.session, rows, state.corruptTail && !writer)
            : [],
          capacity: state.capacity(),
          turnCount: state.turns.size,
          receipts: Array.from(state.receipts.values()),
          openTurn: state.active?.turn,
          warning: state.corruptTail ? ('corrupt' as const) : undefined,
        };
      } finally {
        lock?.close();
      }
    });
  }
  close(nativeId: string) {
    const w = this.writers.get(nativeId);
    if (!w) return;
    this.writers.delete(nativeId);
    try {
      closeSync(w.fd);
    } finally {
      w.lock.close();
    }
  }
  /**
   * The owner index is a hard link to the journal, so it proves which chat the
   * file belongs to. Damaged content and a missing folder do not matter here.
   */
  delete(binding: PiHistoryBinding | Owner, checkOnly?: boolean) {
    boundary(() => {
      checkPrivateDirectory(this.directory);
      const file = this.filename(binding.nativeId);
      const index = this.index(binding.session);
      const entry = lstatSync(file, { throwIfNoEntry: false });
      const owner = lstatSync(index, { throwIfNoEntry: false });
      if (!entry && !owner) refuse('missing');
      if (entry && !entry.isFile()) refuse('unsafe');
      if (!owner?.isFile()) return refuse('foreign');
      // A stopped deletion can leave the index as the only name of the file.
      if (!entry && owner.nlink !== 1) refuse('foreign');
      const lock = this.lock(binding.nativeId);
      try {
        if (entry) this.proveOwner(binding);
        if (checkOnly) return;
        deletePiCheckpoints(this.checkpoints(binding.nativeId));
        if (entry) unlinkSync(file);
        unlinkSync(index);
        syncDir(this.directory);
      } finally {
        lock.close();
      }
    });
  }
  private proveOwner(binding: PiHistoryBinding | Owner) {
    try {
      const rows = 'modelRevision' in binding ? undefined : [];
      closeSync(this.openBound(binding, false, undefined, rows).fd);
    } catch (error) {
      const reason = error instanceof PiHistoryError ? error.reason : 'io';
      // openBound checks the private file and its hard link before it reads.
      if (['missing', 'foreign', 'unsafe', 'busy', 'io'].includes(reason))
        throw error;
    }
  }
}
