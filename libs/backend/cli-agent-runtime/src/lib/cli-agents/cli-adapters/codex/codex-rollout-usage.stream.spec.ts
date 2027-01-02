import {
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { FileType } from '@ptah-extension/platform-core';
import { UNATTRIBUTED_MODEL_ID } from '@ptah-extension/shared';
import {
  CodexRolloutUsageCollector,
  listCodexRolloutFiles,
  selectedCodexUsageRoots,
} from './codex-rollout-usage.reader';

const thread = '11111111-1111-4111-8111-111111111111';
const file = `rollout-2026-01-01T00-00-00-${thread}.jsonl`;
const meta = JSON.stringify({ type: 'session_meta', payload: { id: thread } });
function count(
  input: number,
  output: number,
  cache = 0,
  cacheWrite?: number,
): string {
  return JSON.stringify({
    type: 'event_msg',
    timestamp: '2026-01-01T00:00:00Z',
    payload: {
      type: 'token_count',
      info: {
        total_token_usage: {
          input_tokens: input,
          output_tokens: output,
          cached_input_tokens: cache,
          ...(cacheWrite === undefined
            ? {}
            : { cache_write_input_tokens: cacheWrite }),
        },
      },
    },
  });
}
const turnContext = (model: string): string =>
  JSON.stringify({ type: 'turn_context', payload: { model } });

function fixture(lines: string[], weakInode?: { ino: number | undefined }) {
  let bytes = new TextEncoder().encode(`${lines.join('\n')}\n`);
  let modified = 1;
  let ino = weakInode ? weakInode.ino : 1;
  let swap: { afterReads: number; apply: () => void } | null = null;
  const files = {
    lstat: jest.fn(async () => ({
      type: FileType.File,
      ctime: modified,
      mtime: modified,
      size: bytes.length,
      ino,
    })),
    readFileRangeNoFollow: jest.fn(
      async (_path: string, offset: number, maxBytes: number) => {
        if (swap && swap.afterReads-- === 0) {
          swap.apply();
          swap = null;
        }
        return {
          bytes: bytes.subarray(offset, offset + maxBytes),
          truncated: offset + maxBytes < bytes.length,
        };
      },
    ),
  };
  const rewrite = (lines: string[], { newFile }: { newFile: boolean }) => {
    bytes = new TextEncoder().encode(`${lines.join('\n')}\n`);
    modified++;
    if (newFile && !weakInode) ino = (ino ?? 0) + 1;
  };
  const append = (linesToAdd: string[]) => {
    const next = new TextEncoder().encode(`${linesToAdd.join('\n')}\n`);
    const joined = new Uint8Array(bytes.length + next.length);
    joined.set(bytes);
    joined.set(next, bytes.length);
    bytes = joined;
    modified++;
  };
  return {
    collector: new CodexRolloutUsageCollector(files),
    files,
    append,
    rewrite,
    /** Another file takes the path once `afterReads` more ranges were read. */
    swapAfter(afterReads: number, lines: string[]) {
      swap = { afterReads, apply: () => rewrite(lines, { newFile: true }) };
    },
    /** The writer appends while a collection is reading. */
    appendAfter(afterReads: number, linesToAdd: string[]) {
      swap = { afterReads, apply: () => append(linesToAdd) };
    },
  };
}

async function bytesRead(replay: ReturnType<typeof fixture>): Promise<number> {
  let total = 0;
  for (const result of replay.files.readFileRangeNoFollow.mock.results) {
    if (result.type !== 'return') throw new Error('Incomplete range read');
    total += (await result.value).bytes.length;
  }
  return total;
}

describe('CodexRolloutUsageCollector', () => {
  it('attributes a standalone rollout to session metadata cwd', async () => {
    const cwd = join(tmpdir(), 'codex-worktree');
    const replay = fixture([
      JSON.stringify({ type: 'session_meta', payload: { id: thread, cwd } }),
      count(1, 1),
    ]);
    const result = await replay.collector.collect(file, null, 4096);
    // The raw path: the ledger derives its own key and keeps POSIX case.
    expect(result.events[0]).toMatchObject({
      worktreePath: cwd,
      workspaceKey: cwd,
    });
  });
  it('deltas cumulative counts and keeps native thread ownership', async () => {
    const replay = fixture([meta, count(10, 2, 3), count(18, 5, 7)]);
    const result = await replay.collector.collect(file, null, 4096);
    expect(result.events.map((event) => event.models[0])).toMatchObject([
      { inputTokens: 7, outputTokens: 2, cacheReadTokens: 3 },
      { inputTokens: 4, outputTokens: 3, cacheReadTokens: 4 },
    ]);
    expect(result.events[0]).toMatchObject({
      nativeThreadId: thread,
      sessionId: thread,
      billable: true,
    });
    expect(result.next.byteOffset).toBeGreaterThan(0);
  });

  it('stores the turn_context model and a zero cache-write count when the rollout reports none', async () => {
    const replay = fixture([
      meta,
      turnContext('gpt-5'),
      count(10, 2, 3),
      turnContext('gpt-5-codex'),
      count(18, 5, 7),
    ]);
    const result = await replay.collector.collect(file, null, 4096);
    expect(result.events.map((event) => event.models[0])).toMatchObject([
      {
        modelId: 'gpt-5',
        inputTokens: 7,
        cacheReadTokens: 3,
        cacheCreationTokens: 0,
      },
      {
        modelId: 'gpt-5-codex',
        inputTokens: 4,
        cacheReadTokens: 4,
        cacheCreationTokens: 0,
      },
    ]);
  });

  it('keeps the model unattributed before any turn_context names one', async () => {
    const replay = fixture([meta, count(10, 2)]);
    const result = await replay.collector.collect(file, null, 4096);
    expect(result.events[0].models[0]).toMatchObject({
      modelId: null,
      cacheCreationTokens: 0,
    });
  });

  it('saves the reported cache reads even when they exceed the input delta', async () => {
    // Main saves the cached delta as reported and never clamps it to the input delta.
    const replay = fixture([meta, count(10, 2, 0), count(10, 2, 7)]);
    const { events } = await collectAll(replay);
    expect(events.map(({ models }) => models[0])).toMatchObject([
      { inputTokens: 10, outputTokens: 2, cacheReadTokens: 0 },
      { inputTokens: 0, outputTokens: 0, cacheReadTokens: 7 },
    ]);
  });

  it('splits cache writes out of the uncached input', async () => {
    const replay = fixture([
      meta,
      turnContext('gpt-5'),
      count(100, 2, 30, 20),
      count(150, 4, 40, 30),
      count(250, 6, 130, 50),
    ]);
    const result = await replay.collector.collect(file, null, 4096);
    expect(result.events.map((event) => event.models[0])).toMatchObject([
      { inputTokens: 50, cacheReadTokens: 30, cacheCreationTokens: 20 },
      { inputTokens: 30, cacheReadTokens: 10, cacheCreationTokens: 10 },
      { inputTokens: 0, cacheReadTokens: 90, cacheCreationTokens: 10 },
    ]);
  });

  it.each([[null], [0.5], ['7'], [-1], [Number.MAX_SAFE_INTEGER + 1]])(
    'reads an unusable cache-write count of %p as not reported',
    async (writes) => {
      const plain = [meta, turnContext('gpt-5'), count(10, 2, 3)];
      const unusable = plain.map((line) =>
        line.replace(
          '"cached_input_tokens"',
          `"cache_write_input_tokens":${JSON.stringify(writes)},"cached_input_tokens"`,
        ),
      );
      expect(unusable[2]).not.toBe(plain[2]);
      const models = async (lines: string[]) =>
        (await fixture(lines).collector.collect(file, null, 4096)).events.map(
          (event) => event.models,
        );
      expect(await models(unusable)).toEqual(await models(plain));
      expect(await models(unusable)).toMatchObject([
        [{ inputTokens: 7, outputTokens: 2, cacheCreationTokens: 0 }],
      ]);
    },
  );

  it('keeps the tokens of a token_count whose model is not a string', async () => {
    const numeric = JSON.parse(count(20, 4));
    numeric.payload.model = 5;
    const replay = fixture([
      meta,
      turnContext('gpt-5'),
      count(10, 2),
      JSON.stringify(numeric),
    ]);
    const { events } = await collectAll(replay);
    expect(events).toMatchObject([billed('gpt-5'), billed('gpt-5')]);
  });

  it('does not reset the totals when only cache writes decrease', async () => {
    const replay = fixture([
      meta,
      count(100, 10, 0, 20),
      count(110, 12, 0, 0),
      count(130, 13, 0, 5),
    ]);
    const { events } = await collectAll(replay);
    expect(events.map((event) => event.models[0])).toMatchObject([
      { inputTokens: 80, outputTokens: 10, cacheCreationTokens: 20 },
      { inputTokens: 10, outputTokens: 2, cacheCreationTokens: 0 },
      { inputTokens: 15, outputTokens: 1, cacheCreationTokens: 5 },
    ]);
  });

  it('retains cumulative writes across an omission and a resume', async () => {
    const replay = fixture([
      meta,
      count(100, 2, 0, 20),
      turnContext('gpt-5'),
      count(150, 4),
    ]);
    const first = await replay.collector.collect(file, null, 4096);
    expect(first.events[1].models[0]).toMatchObject({
      inputTokens: 50,
      outputTokens: 2,
      cacheCreationTokens: 0,
    });
    replay.append([count(160, 5), count(200, 6, 0, 25)]);
    const next = await replay.collector.collect(file, first.next, 4096);
    expect(next.events[1].models[0]).toMatchObject({
      inputTokens: 35,
      cacheCreationTokens: 5,
    });
  });

  it('recovers both a first-line model and a later model spanning reverse chunks', async () => {
    const replay = fixture([
      JSON.stringify({
        type: 'session_meta',
        payload: { id: thread, model: 'gpt-5' },
      }),
      count(10, 2),
    ]);
    const { cursor } = await collectAll(replay);
    replay.append([count(20, 4)]);
    const second = await collectAll(replay, cursor, true);
    expect(second.events).toMatchObject([billed('gpt-5')]);

    replay.append([
      JSON.stringify({
        type: 'turn_context',
        payload: { model: 'gpt-5-codex', text: 'x'.repeat(256 * 1024) },
      }),
    ]);
    const context = await collectAll(replay, second.cursor, true);
    replay.append([count(30, 6)]);
    const third = await collectAll(replay, context.cursor, true);
    expect(third.events).toMatchObject([billed('gpt-5-codex')]);

    replay.append([turnContext('unknown'), count(40, 8)]);
    const withdrawn = await collectAll(replay, third.cursor, true);
    expect(withdrawn.events).toMatchObject([billed(null)]);

    replay.append([turnContext('gpt-5'), count(50, 10)]);
    const restored = await collectAll(replay, withdrawn.cursor, true);
    expect(restored.events).toMatchObject([billed('gpt-5')]);
    replay.append([count(60, 12)]);
    const after = await collectAll(replay, restored.cursor, true);
    expect(after.events).toMatchObject([billed('gpt-5')]);
  });

  it('carries the model across a resumed read', async () => {
    const replay = fixture([meta, turnContext('gpt-5')]);
    const first = await replay.collector.collect(file, null, 4096);
    const prior = [
      turnContext('gpt-5-codex'),
      JSON.stringify({
        type: 'response_item',
        text: 'x'.repeat(700 * 1024),
      }),
      count(10, 2, 0, 0),
    ];
    replay.append([...prior, count(13, 4)]);
    const second = await collectAll(replay, {
      ...first.next,
      byteOffset:
        first.next.byteOffset + Buffer.byteLength(`${prior.join('\n')}\n`),
    });
    expect(second.events[0].models[0]).toMatchObject({
      modelId: 'gpt-5-codex',
      inputTokens: 3,
      cacheCreationTokens: 0,
    });
  });

  const oversized = (type: string, model?: string): string =>
    JSON.stringify({
      timestamp: '2026-01-01T00:00:00Z',
      ordinal: 7,
      type,
      payload: { text: 'x'.repeat(1_600_000), model },
    });
  const noModel: [string, string][] = [
    [
      'a null model',
      JSON.stringify({ type: 'turn_context', payload: { model: null } }),
    ],
    ['no model', JSON.stringify({ type: 'turn_context', payload: {} })],
    ['no payload', JSON.stringify({ type: 'turn_context' })],
    ['an "unknown" model', turnContext('unknown')],
    ['a sentinel model', turnContext(UNATTRIBUTED_MODEL_ID)],
    [
      'an invalid model type',
      JSON.stringify({ type: 'turn_context', payload: { model: 5 } }),
    ],
    ['malformed JSON', '{"type":"turn_context","payload":{"model":"gpt-5-co'],
    [
      'a torn record before it',
      `{"type":"response_item","payl${turnContext('gpt-5-codex')}`,
    ],
    ['more than 1 MiB', oversized('turn_context', 'gpt-5-codex')],
  ];

  async function collectAll(
    replay: ReturnType<typeof fixture>,
    cursor: Parameters<CodexRolloutUsageCollector['collect']>[1] = null,
    fresh = false,
  ) {
    const events = [];
    let more = true;
    let collector = replay.collector;
    while (more) {
      // A new collector has no remembered model, as after a restart.
      if (fresh) collector = new CodexRolloutUsageCollector(replay.files);
      const result = await collector.collect(file, cursor, 256 * 1024);
      events.push(...result.events);
      cursor = result.next;
      more = result.more;
    }
    return { cursor, events };
  }

  /** A billed request of 10 input and 2 output tokens, the step between the counts below. */
  const billed = (modelId: string | null) => ({
    billable: true,
    missingReason: null,
    models: [
      {
        modelId,
        inputTokens: 10,
        outputTokens: 2,
        cacheReadTokens: 0,
        cacheCreationTokens: 0,
      },
    ],
  });

  it.each(noModel)(
    'does not bill the earlier model after a turn_context with %s',
    async (_name, context) => {
      const lines = [
        meta,
        turnContext('gpt-5'),
        count(10, 2),
        context,
        count(20, 4),
        turnContext('gpt-5-codex'),
        count(30, 6),
      ];
      const expected = [billed('gpt-5'), billed(null), billed('gpt-5-codex')];
      expect((await collectAll(fixture(lines))).events).toMatchObject(expected);
      expect(
        (await collectAll(fixture(lines), null, true)).events,
      ).toMatchObject(expected);
    },
  );

  it.each(noModel)(
    'stops the backward model search at a turn_context with %s',
    async (_name, context) => {
      const replay = fixture([
        meta,
        turnContext('gpt-5'),
        count(10, 2),
        context,
        count(20, 4),
      ]);
      const { cursor } = await collectAll(replay);
      replay.append([count(30, 6)]);
      expect((await collectAll(replay, cursor, true)).events).toMatchObject([
        billed(null),
      ]);
    },
  );

  it.each<[string, number, string]>([
    ['past the head', 4096, turnContext('gpt-4')],
    ['across the first discarded MiB', 1024 * 1024 - 10, meta],
    ['in a second discarded MiB', 1_200_000, turnContext('gpt-4')],
    ['in the tail before the newline', 2_100_000, meta],
  ])(
    'withdraws the model when a torn response hides a model record %s',
    async (_name, at, marker) => {
      const replay = fixture([meta, turnContext('gpt-5'), count(10, 2)]);
      const { cursor } = await collectAll(replay);
      const torn = '{"type":"response_item","text":"'.padEnd(at, 'x') + marker;
      replay.append([torn.padEnd(2_200_000, 'x'), count(20, 4)]);
      expect((await collectAll(replay, cursor)).events).toMatchObject([
        billed(null),
      ]);
    },
  );

  it('keeps the model across an unreadable record that cannot name one', async () => {
    const lines = [
      meta,
      turnContext('gpt-5'),
      count(10, 2),
      '{"type":"response_item","payload":{"text":"to',
      '',
      count(20, 4),
    ];
    const expected = [billed('gpt-5'), billed('gpt-5')];
    const { cursor, events } = await collectAll(fixture(lines));
    expect(events).toMatchObject(expected);
    const replay = fixture(lines);
    replay.append([count(30, 6)]);
    expect((await collectAll(replay, cursor, true)).events).toMatchObject([
      billed('gpt-5'),
    ]);
    // Reading forward also passes an oversized record.
    lines.splice(3, 0, oversized('response_item'));
    expect((await collectAll(fixture(lines))).events).toMatchObject(expected);
  });

  it.each([
    ['a model', turnContext('gpt-5')],
    ['no model', meta],
  ])(
    'saves a count at once when %s lies further back than the search bound',
    async (_name, record) => {
      const filler = JSON.stringify({
        type: 'response_item',
        payload: { text: 'x'.repeat(300_000) },
      });
      const replay = fixture([
        meta,
        record,
        ...Array<string>(5).fill(filler),
        count(10, 2),
      ]);
      const { cursor } = await collectAll(replay);
      replay.append([count(20, 4)]);
      const restarted = new CodexRolloutUsageCollector(replay.files);
      replay.files.readFileRangeNoFollow.mockClear();
      const result = await restarted.collect(file, cursor, 4096);
      expect(result.events).toMatchObject([billed(null)]);
      expect(result.more).toBe(false);
      // The search stops at its bound and never reaches the start of the file.
      const forward = Buffer.byteLength(count(20, 4)) + 1;
      expect(result.consumedBytes).toBe(forward + 1024 * 1024 + 68 * 1024);
      expect(result.consumedBytes).toBe(await bytesRead(replay));
    },
  );

  it.each([false, true])(
    'bounds backward reads on a token-free pass (restarted: %s)',
    async (restarted) => {
      const filler = JSON.stringify({
        type: 'response_item',
        payload: { text: 'x'.repeat(32_000) },
      });
      const replay = fixture([meta, ...Array<string>(50).fill(filler)]);
      const { cursor } = await collectAll(replay);
      const collector = restarted
        ? new CodexRolloutUsageCollector(replay.files)
        : replay.collector;
      replay.append([filler]);
      replay.files.readFileRangeNoFollow.mockClear();
      const result = await collector.collect(file, cursor, 64 * 1024);
      expect(result.events).toEqual([]);
      expect(result.more).toBe(false);
      const forward = Buffer.byteLength(filler) + 1;
      const modelSearch = restarted ? 1024 * 1024 : 0;
      expect(result.consumedBytes).toBe(forward + modelSearch + 68 * 1024);
      expect(result.consumedBytes).toBe(await bytesRead(replay));
      // Allow the 64 KiB first-line identity check and 4 KiB cursor tail.
      const requested = replay.files.readFileRangeNoFollow.mock.calls.reduce(
        (sum, [, , length]) => sum + length,
        0,
      );
      expect(requested).toBeLessThanOrEqual(forward + modelSearch + 68 * 1024);
    },
  );

  it('reads far back for the totals, which have no search bound', async () => {
    const filler = JSON.stringify({
      type: 'response_item',
      payload: { text: 'x'.repeat(300_000) },
    });
    const replay = fixture([
      meta,
      turnContext('gpt-5'),
      count(10, 2),
      ...Array<string>(8).fill(filler),
    ]);
    const { cursor } = await collectAll(replay);
    replay.append([count(20, 4)]);
    expect((await collectAll(replay, cursor, true)).events).toMatchObject([
      billed(null),
    ]);
    // The warm collector knows the model, and the same totals come from the file.
    expect((await collectAll(replay, cursor)).events).toMatchObject([
      billed('gpt-5'),
    ]);
  });

  it('never keeps the remembered model of a replaced file when the search finds none', async () => {
    const lines = (model: string) => [
      meta,
      turnContext(model),
      ...Array<string>(5).fill(
        JSON.stringify({ type: 'response_item', text: 'x'.repeat(300_000) }),
      ),
      count(10, 2),
    ];
    const replay = fixture(lines('gpt-5'));
    const { cursor } = await collectAll(replay);
    replay.rewrite(lines('gpt-4'), { newFile: true });
    replay.append([count(20, 4)]);
    expect((await collectAll(replay, cursor)).events).toMatchObject([
      billed(null),
    ]);
  });

  it.each([false, true])(
    'takes the previous totals from the file, not from memory (restarted: %p)',
    async (fresh) => {
      const lines = (input: number) => [
        meta,
        turnContext('gpt-5'),
        count(input, 2),
        JSON.stringify({ type: 'response_item', text: 'x'.repeat(8192) }),
      ];
      const replay = fixture(lines(500));
      const { cursor } = await collectAll(replay);
      // The same inode, first line, length and bytes before the cursor.
      replay.rewrite(lines(100), { newFile: false });
      replay.append([count(110, 4)]);
      expect((await collectAll(replay, cursor, fresh)).events).toMatchObject([
        billed('gpt-5'),
      ]);
    },
  );

  it('counts each append to a long rollout without a model once after a restart', async () => {
    const filler = JSON.stringify({
      type: 'response_item',
      payload: { text: 'x'.repeat(300_000) },
    });
    const replay = fixture([meta, filler, filler, filler, count(10, 2)]);
    const { cursor } = await collectAll(replay);
    const restarted = new CodexRolloutUsageCollector(replay.files);
    const unchanged = await restarted.collect(file, cursor, 256 * 1024);
    expect(unchanged).toMatchObject({ events: [], more: false, next: cursor });
    replay.append([count(20, 4)]);
    const first = await restarted.collect(file, unchanged.next, 256 * 1024);
    expect(first.events).toMatchObject([billed(null)]);
    replay.append([count(30, 6)]);
    const second = await restarted.collect(file, first.next, 256 * 1024);
    expect(second.events).toMatchObject([billed(null)]);
  });

  it('keeps the offset of a rewritten rollout and bills later records against its totals', async () => {
    const replay = fixture([meta, turnContext('gpt-5'), count(100, 20)]);
    const first = await replay.collector.collect(file, null, 4096);
    // Records of equal length, so the old offset is still a record boundary.
    const regrown = [meta, turnContext('gpt-4'), count(500, 90)];
    replay.rewrite(regrown, { newFile: false });
    replay.append([count(510, 92)]);
    expect(Buffer.byteLength(`${regrown.join('\n')}\n`)).toBe(
      first.next.byteOffset,
    );
    const second = await replay.collector.collect(file, first.next, 4096);
    expect(second.events).toMatchObject([billed('gpt-4')]);
    expect(second.events).toHaveLength(1);
  });

  it.each([
    ['is shorter than the cursor', [meta, count(5, 1)], [[5, 1]]],
    [
      'has another first line',
      [
        JSON.stringify({
          type: 'session_meta',
          payload: { id: thread, cwd: '/x' },
        }),
        turnContext('gpt-4'),
        count(500, 90),
        count(510, 92),
      ],
      [
        [500, 90],
        [10, 2],
      ],
    ],
  ])(
    'replays a replaced rollout that %s from its start',
    async (_name, lines, expected) => {
      for (const fresh of [false, true]) {
        const replay = fixture([meta, turnContext('gpt-5'), count(100, 20)]);
        const { cursor } = await collectAll(replay);
        replay.rewrite(lines, { newFile: true });
        const { events } = await collectAll(replay, cursor, fresh);
        expect(
          events.map(({ models }) => [
            models[0].inputTokens,
            models[0].outputTokens,
          ]),
        ).toEqual(expected);
      }
    },
  );

  const longHistory = (model: string) => [
    meta,
    turnContext(model),
    JSON.stringify({ type: 'response_item', text: 'x'.repeat(8192) }),
    count(10, 2),
  ];

  it('emits nothing for a replaced file of equal size and drops the remembered model', async () => {
    const replay = fixture(longHistory('gpt-5'));
    const { cursor } = await collectAll(replay);
    replay.rewrite(longHistory('gpt-4'), { newFile: true });
    const swapped = await replay.collector.collect(file, cursor, 4096);
    expect(swapped).toMatchObject({ events: [], more: false });
    expect(swapped.next.byteOffset).toBe(cursor?.byteOffset);
    replay.append([count(20, 4)]);
    expect((await collectAll(replay, swapped.next)).events).toMatchObject([
      billed('gpt-4'),
    ]);
  });

  it.each([
    ['inode', longHistory, true],
    [
      'content before the offset',
      (model: string) => [meta, turnContext(model), count(10, 2)],
      false,
    ],
  ])(
    'takes the model from the file when only its %s changed',
    async (_name, lines, newFile) => {
      const replay = fixture(lines('gpt-5'));
      const { cursor } = await collectAll(replay);
      replay.rewrite(lines('gpt-4'), { newFile });
      replay.append([count(20, 4)]);
      const { events } = await collectAll(replay, cursor);
      expect(events).toHaveLength(1);
      expect(events).toMatchObject([billed('gpt-4')]);
    },
  );

  it('saves a count of a replaced file in one call, however small the budget', async () => {
    const replay = fixture(longHistory('gpt-5'));
    const { cursor } = await collectAll(replay);
    replay.rewrite(longHistory('gpt-4'), { newFile: true });
    replay.append([count(20, 4)]);
    const result = await replay.collector.collect(file, cursor, 4096);
    expect(result.events).toMatchObject([billed('gpt-4')]);
    expect(result.more).toBe(false);
  });

  it.each([0, undefined])(
    'does not keep the model of a replaced file when the inode is %s',
    async (ino) => {
      const lines = (model: string) => [
        meta,
        turnContext(model),
        JSON.stringify({ type: 'response_item', text: 'x'.repeat(8192) }),
        count(10, 2),
      ];
      const replay = fixture(lines('gpt-5'), { ino });
      const { cursor } = await collectAll(replay);
      replay.rewrite(lines('gpt-4'), { newFile: true });
      replay.append([count(20, 4)]);
      expect((await collectAll(replay, cursor)).events).toMatchObject([
        billed('gpt-4'),
      ]);
    },
  );

  describe('file changes within one collection time slice', () => {
    beforeEach(() => {
      // These cases schedule changes by range count. A slow runner may otherwise
      // end the collection's 20 ms slice before reaching the scheduled range.
      jest.spyOn(Date, 'now').mockReturnValue(0);
    });

    afterEach(() => {
      jest.restoreAllMocks();
    });

    it.each([1, 2])(
      'rejects a file that is swapped after %i range reads',
      async (afterReads) => {
        const rollout = (id: string) => [
          JSON.stringify({ type: 'session_meta', payload: { id } }),
          turnContext('gpt-5'),
          // Longer than one range, so the records take more than one read.
          JSON.stringify({ type: 'response_item', text: 'x'.repeat(300_000) }),
          count(20, 4),
        ];
        const replay = fixture(rollout(thread));
        replay.swapAfter(
          afterReads,
          rollout('22222222-2222-4222-8222-222222222222'),
        );
        await expect(
          replay.collector.collect(file, null, 1024 * 1024),
        ).rejects.toThrow('File changed');
        // The retry reads one file and sees that another thread owns it.
        expect(
          (await replay.collector.collect(file, null, 1024 * 1024)).events,
        ).toMatchObject([
          { billable: false, missingReason: 'unmatched-provider-event' },
        ]);
      },
    );

    it('accepts a writer that appends while a collection is reading', async () => {
      const replay = fixture([
        JSON.stringify({ type: 'session_meta', payload: { id: thread } }),
        turnContext('gpt-5'),
        JSON.stringify({ type: 'response_item', text: 'x'.repeat(300_000) }),
        count(20, 4),
      ]);
      replay.appendAfter(1, [count(30, 6)]);
      const first = await replay.collector.collect(file, null, 1024 * 1024);
      const totals = (
        events: readonly {
          models: readonly {
            modelId: string | null;
            inputTokens: number | null;
            outputTokens: number | null;
          }[];
        }[],
      ) =>
        events.map(({ models }) => [
          models[0].modelId,
          models[0].inputTokens,
          models[0].outputTokens,
        ]);
      expect(totals(first.events)).toEqual([['gpt-5', 20, 4]]);
      expect(totals((await collectAll(replay, first.next)).events)).toEqual([
        ['gpt-5', 10, 2],
      ]);
    });
  });

  it('counts the full identity reads on an unchanged file with a long first line', async () => {
    const replay = fixture([
      JSON.stringify({
        type: 'session_meta',
        payload: { id: thread, text: 'x'.repeat(90_000) },
      }),
      count(10, 2),
    ]);
    const { cursor } = await collectAll(replay);
    replay.files.readFileRangeNoFollow.mockClear();
    const result = await replay.collector.collect(file, cursor, 4096);
    expect(result.events).toEqual([]);
    expect(result.consumedBytes).toBe(result.next.byteOffset + 4096);
    expect(result.consumedBytes).toBe(await bytesRead(replay));
  });

  it.each([false, true])(
    'reuses the cursor tail for recent totals (count crosses tail boundary: %s)',
    async (crossesTail) => {
      const recent = count(10, 2);
      const replay = fixture([
        meta,
        turnContext('gpt-5'),
        JSON.stringify({ type: 'response_item', text: 'x'.repeat(300_000) }),
        crossesTail ? recent.padEnd(4200) : recent,
      ]);
      const { cursor } = await collectAll(replay);
      const forward = 256 * 1024;
      const next = count(20, 4);
      replay.append([
        '{"type":"response_item"}'.padEnd(forward - next.length - 2),
        next,
      ]);
      replay.files.readFileRangeNoFollow.mockClear();
      const result = await replay.collector.collect(file, cursor, forward);
      expect(result.events).toMatchObject([billed('gpt-5')]);
      expect(result.more).toBe(false);
      // Only a split count requires an earlier range beyond the identity reads.
      const recovery = crossesTail ? 256 * 1024 : 0;
      expect(result.consumedBytes).toBe(forward + 68 * 1024 + recovery);
      expect(result.consumedBytes).toBe(await bytesRead(replay));
    },
  );

  it('reports the bytes of the backward search as consumed', async () => {
    const replay = fixture([
      meta,
      turnContext('gpt-5'),
      JSON.stringify({ type: 'response_item', text: 'x'.repeat(40_000) }),
      count(10, 2),
    ]);
    const { cursor } = await collectAll(replay);
    replay.append([count(20, 4)]);
    const appended = Buffer.byteLength(`${count(20, 4)}\n`);
    const restarted = new CodexRolloutUsageCollector(replay.files);
    replay.files.readFileRangeNoFollow.mockClear();
    const result = await restarted.collect(file, cursor, 4096);
    expect(result.events).toMatchObject([billed('gpt-5')]);
    const identity = result.next.byteOffset + 4096;
    expect(result.consumedBytes).toBe(
      identity + (cursor?.byteOffset ?? 0) - 1 + appended,
    );
    expect(result.consumedBytes).toBe(await bytesRead(replay));
  });

  it.each([
    ['within the model bound', 20, 100, 5, 35],
    ['beyond the model bound', 1200, 100, 5, 35],
    ['beyond a cumulative reset', 1200, 300, 25, 15],
  ])(
    'recovers an omitted cache-write baseline %s in the same call',
    async (_name, fillers, previousInput, writes, input) => {
      const filler = JSON.stringify({
        type: 'response_item',
        payload: { text: 'x'.repeat(1000) },
      });
      const replay = fixture([
        meta,
        count(previousInput, 2, 0, 20),
        ...Array<string>(fillers).fill(filler),
        turnContext('gpt-5'),
        count(150, 4),
      ]);
      const { cursor } = await collectAll(replay);
      replay.append([count(160, 5), count(200, 6, 0, 25)]);
      const restarted = new CodexRolloutUsageCollector(replay.files);
      const result = await restarted.collect(file, cursor, 4096);
      expect(result.events.map((event) => event.models[0])).toMatchObject([
        { modelId: 'gpt-5', inputTokens: 10, cacheCreationTokens: 0 },
        { modelId: 'gpt-5', inputTokens: input, cacheCreationTokens: writes },
      ]);
    },
  );

  it.each([false, true])(
    'uses a cut count as the baseline in the same pass (restarted: %s)',
    async (restarted) => {
      const replay = fixture([meta, turnContext('gpt-5'), count(10, 2)]);
      const { next } = await replay.collector.collect(file, null, 4096);
      replay.append([count(20, 4), count(30, 6)]);
      const inside = { ...next, byteOffset: next.byteOffset + 10 };
      const collector = restarted
        ? new CodexRolloutUsageCollector(replay.files)
        : replay.collector;
      replay.files.readFileRangeNoFollow.mockClear();
      const result = await collector.collect(file, inside, 4096);
      expect(result.events).toMatchObject([billed('gpt-5')]);
      expect(result.more).toBe(false);
      expect(result.next.byteOffset).toBe((await replay.files.lstat()).size);
      expect(result.consumedBytes).toBe(await bytesRead(replay));
    },
  );

  it('does not inherit writes from before a reset in a cut count', async () => {
    const replay = fixture([meta, turnContext('gpt-5'), count(100, 2, 0, 20)]);
    const { next } = await replay.collector.collect(file, null, 4096);
    replay.append([count(20, 4), count(30, 6, 0, 5)]);
    const inside = { ...next, byteOffset: next.byteOffset + 10 };
    const result = await replay.collector.collect(file, inside, 4096);
    expect(result.events.map((event) => event.models[0])).toMatchObject([
      {
        modelId: 'gpt-5',
        inputTokens: 5,
        outputTokens: 2,
        cacheCreationTokens: 5,
      },
    ]);
  });

  it('bills no record that the cursor cuts, and uses it as the next baseline', async () => {
    const before = [meta, turnContext('gpt-5'), count(10, 2)];
    for (const fresh of [false, true]) {
      const replay = fixture([...before, count(20, 4)]);
      const { cursor } = await collectAll(fixture(before));
      if (!cursor) throw new Error('Missing cursor');
      const inside = { ...cursor, byteOffset: cursor.byteOffset + 10 };
      const cutRecord = await collectAll(replay, inside, fresh);
      expect(cutRecord.events).toEqual([]);
      replay.append([count(30, 6)]);
      expect(
        (await collectAll(replay, cutRecord.cursor, fresh)).events,
      ).toMatchObject([billed('gpt-5')]);
    }
  });

  it('does not judge a cut record by the record after it', async () => {
    const before = [meta, turnContext('gpt-5'), count(10, 2)];
    const replay = fixture([
      ...before,
      JSON.stringify({ type: 'response_item', payload: {} }),
      count(20, 4),
      turnContext('gpt-4'),
    ]);
    const { cursor } = await collectAll(fixture(before));
    if (!cursor) throw new Error('Missing cursor');
    const inside = { ...cursor, byteOffset: cursor.byteOffset + 10 };
    expect((await collectAll(replay, inside, true)).events).toMatchObject([
      billed('gpt-5'),
    ]);
  });

  it('resumes an appended thread without replaying old records', async () => {
    const replay = fixture([meta, count(10, 2)]);
    const first = await replay.collector.collect(file, null, 4096);
    replay.append([count(13, 4)]);
    const second = await replay.collector.collect(file, first.next, 4096);
    expect(second.events).toHaveLength(1);
    expect(second.events[0].models[0]).toMatchObject({
      inputTokens: 3,
      outputTokens: 2,
    });
    expect(second.next.fingerprint).toBe(first.next.fingerprint);
    expect(second.next.byteOffset).toBeGreaterThan(first.next.byteOffset);
  });

  it('reads a record longer than the budget in one call and resumes after it', async () => {
    const large = JSON.stringify({
      type: 'response_item',
      payload: { text: 'x'.repeat(300_000) },
    });
    const replay = fixture([meta, count(10, 2), large, count(13, 4)]);
    const first = await replay.collector.collect(file, null, 256 * 1024);
    expect(first.events.map((event) => event.models[0])).toMatchObject([
      { inputTokens: 10, outputTokens: 2 },
    ]);
    expect(first.more).toBe(true);
    // The next call starts at the large record, which alone exceeds the budget.
    const second = await replay.collector.collect(file, first.next, 256 * 1024);
    expect(second.next.byteOffset).toBeGreaterThan(
      first.next.byteOffset + 300_000,
    );
    expect(second.events.map((event) => event.models[0])).toMatchObject([
      { inputTokens: 3, outputTokens: 2 },
    ]);
    expect(second.more).toBe(false);
  });

  it('handles a cumulative reset as a new epoch', async () => {
    const replay = fixture([meta, count(10, 2), count(3, 1)]);
    const result = await replay.collector.collect(file, null, 4096);
    expect(result.events[1].models[0]).toMatchObject({
      inputTokens: 3,
      outputTokens: 1,
    });
  });

  it('rejects a path without a native UUID filename', async () => {
    const replay = fixture([meta, count(1, 1)]);
    await expect(
      replay.collector.collect('rollout-bad.jsonl', null, 4096),
    ).rejects.toThrow('Invalid Codex rollout filename');
  });

  it('checks thread ownership even when the metadata model is null', async () => {
    const replay = fixture([
      JSON.stringify({
        type: 'session_meta',
        payload: { id: 'another-thread', model: null },
      }),
      count(1, 1),
    ]);
    const result = await replay.collector.collect(file, null, 4096);
    expect(result.events[0]).toMatchObject({
      billable: false,
      missingReason: 'unmatched-provider-event',
    });
  });

  it('does not bill a rollout whose session_meta names another native thread', async () => {
    const replay = fixture([
      JSON.stringify({
        type: 'session_meta',
        payload: {
          id: '22222222-2222-4222-8222-222222222222',
        },
      }),
      count(1, 1),
    ]);
    const result = await replay.collector.collect(file, null, 4096);
    expect(result.events[0]).toMatchObject({
      billable: false,
      missingReason: 'unmatched-provider-event',
    });
  });

  it.each([5_000, 200_000])(
    'checks ownership in a session_meta line longer than %i bytes',
    async (padding) => {
      const cwd = join(tmpdir(), 'codex-worktree');
      const long = (id: string) =>
        JSON.stringify({
          type: 'session_meta',
          payload: { base_instructions: 'x'.repeat(padding), id, cwd },
        });
      const foreign = fixture([
        long('22222222-2222-4222-8222-222222222222'),
        count(1, 1),
      ]);
      expect(
        (await foreign.collector.collect(file, null, 4096)).events[0],
      ).toMatchObject({
        billable: false,
        missingReason: 'unmatched-provider-event',
      });
      const own = fixture([long(thread), count(1, 1)]);
      expect(
        (await own.collector.collect(file, null, 4096)).events[0],
      ).toMatchObject({
        billable: true,
        missingReason: null,
        worktreePath: cwd,
      });
    },
  );

  it('still bills a rollout whose first line is incomplete at the 1 MiB cap', async () => {
    const replay = fixture([
      JSON.stringify({
        type: 'session_meta',
        payload: { id: thread, text: 'x'.repeat(1024 * 1024) },
      }),
      count(1, 1),
    ]);
    // The first call spends its whole budget on the capped line.
    const first = await replay.collector.collect(file, null, 1024 * 1024);
    expect(first).toMatchObject({ events: [], more: true });
    const second = await replay.collector.collect(
      file,
      first.next,
      1024 * 1024,
    );
    expect(second.events).toMatchObject([
      { billable: true, missingReason: null },
    ]);
    expect(second.more).toBe(false);
  });

  it.each([
    [
      'fails validation',
      JSON.stringify({
        type: 'session_meta',
        payload: { id: '22222222-2222-4222-8222-222222222222', cwd: 5 },
      }),
    ],
    ['is malformed', '{"type":"session_meta","payload":{"id":"2222'],
  ])(
    'still bills a rollout whose complete session_meta line %s',
    async (_name, line) => {
      const replay = fixture([line, count(1, 1)]);
      const result = await replay.collector.collect(file, null, 4096);
      expect(result.events[0]).toMatchObject({
        billable: true,
        missingReason: null,
      });
    },
  );

  it('keeps the stored cursor fingerprint of a long first line', async () => {
    const long = JSON.stringify({
      type: 'session_meta',
      payload: { id: thread, text: 'x'.repeat(20_000) },
    });
    const replay = fixture([long, count(1, 1)]);
    const result = await replay.collector.collect(file, null, 4096);
    expect(result.next.fingerprint).toBe(
      createHash('sha256')
        .update(long.slice(0, 4096))
        .digest('hex')
        .slice(0, 32),
    );
  });
});

describe('Codex rollout discovery', () => {
  it('does not discover a rollout symlink outside the selected tree', async () => {
    const root = mkdtempSync(join(tmpdir(), 'codex-symlink-'));
    try {
      const day = join(root, 'sessions', '2026', '01', '01');
      mkdirSync(day, { recursive: true });
      const external = join(root, file);
      writeFileSync(external, `${meta}\n`);
      try {
        symlinkSync(external, join(day, file), 'file');
      } catch (error: unknown) {
        if (
          typeof error === 'object' &&
          error !== null &&
          'code' in error &&
          error.code === 'EPERM'
        )
          return;
        throw error;
      }
      const found: string[] = [];
      for await (const candidate of listCodexRolloutFiles(
        join(root, 'sessions'),
      ))
        found.push(candidate);
      expect(found).toEqual([]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('scans date partitions newest first', async () => {
    const root = mkdtempSync(join(tmpdir(), 'codex-stream-'));
    try {
      for (const date of ['2025/12/31', '2026/01/01']) {
        const dir = join(root, ...date.split('/'));
        mkdirSync(dir, { recursive: true });
        writeFileSync(join(dir, file), `${meta}\n`);
      }
      const found: string[] = [];
      for await (const path of listCodexRolloutFiles(root)) found.push(path);
      expect(found).toHaveLength(2);
      expect(found[0]).toContain(join('2026', '01', '01'));
      const resumed: string[] = [];
      for await (const path of listCodexRolloutFiles(root, found[0]))
        resumed.push(path);
      expect(resumed).toEqual([found[1]]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('uses the selected non-default CODEX_HOME', () => {
    const prior = process.env['CODEX_HOME'];
    try {
      process.env['CODEX_HOME'] = join(tmpdir(), 'selected-codex-home');
      expect(selectedCodexUsageRoots()).toEqual([
        join(process.env['CODEX_HOME'], 'sessions'),
      ]);
    } finally {
      if (prior === undefined) delete process.env['CODEX_HOME'];
      else process.env['CODEX_HOME'] = prior;
    }
  });
});
