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

function fixture(lines: string[]) {
  let bytes = new TextEncoder().encode(`${lines.join('\n')}\n`);
  let modified = 1;
  let ino = 1;
  const files = {
    lstat: jest.fn(async () => ({
      type: FileType.File,
      ctime: modified,
      mtime: modified,
      size: bytes.length,
      ino,
    })),
    readFileRangeNoFollow: jest.fn(
      async (_path: string, offset: number, maxBytes: number) => ({
        bytes: bytes.subarray(offset, offset + maxBytes),
        truncated: offset + maxBytes < bytes.length,
      }),
    ),
  };
  return {
    collector: new CodexRolloutUsageCollector(files),
    files,
    append(linesToAdd: string[]) {
      const next = new TextEncoder().encode(`${linesToAdd.join('\n')}\n`);
      const joined = new Uint8Array(bytes.length + next.length);
      joined.set(bytes);
      joined.set(next, bytes.length);
      bytes = joined;
      modified++;
    },
    rewrite(lines: string[], { newFile }: { newFile: boolean }) {
      bytes = new TextEncoder().encode(`${lines.join('\n')}\n`);
      modified++;
      if (newFile) ino++;
    },
  };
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
    const first = await replay.collector.collect(file, null, 4096);
    replay.append([count(20, 4)]);
    const second = await replay.collector.collect(file, first.next, 4096);
    expect(second.events[0].models[0].modelId).toBe('gpt-5');

    replay.append([
      JSON.stringify({
        type: 'turn_context',
        payload: { model: 'gpt-5-codex', text: 'x'.repeat(256 * 1024) },
      }),
    ]);
    const context = await replay.collector.collect(file, second.next, 4096);
    replay.append([count(30, 6)]);
    const third = await replay.collector.collect(file, context.next, 4096);
    expect(third.events[0].models[0].modelId).toBe('gpt-5-codex');
  });

  it('carries the model across a resumed read', async () => {
    const replay = fixture([meta, turnContext('gpt-5')]);
    const first = await replay.collector.collect(file, null, 4096);
    const prior = [
      turnContext('gpt-5-codex'),
      JSON.stringify({
        type: 'response_item',
        text: 'x'.repeat(5 * 1024 * 1024),
      }),
      count(10, 2, 0, 0),
    ];
    replay.append([...prior, count(13, 4)]);
    const second = await replay.collector.collect(
      file,
      {
        ...first.next,
        byteOffset:
          first.next.byteOffset + Buffer.byteLength(`${prior.join('\n')}\n`),
      },
      4096,
    );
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
    while (more) {
      // A new collector has no remembered state, as after a restart.
      const collector = fresh
        ? new CodexRolloutUsageCollector(replay.files)
        : replay.collector;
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

  it('keeps the model across an unreadable record that cannot name one', async () => {
    const lines = [
      meta,
      turnContext('gpt-5'),
      count(10, 2),
      oversized('response_item'),
      '{"type":"response_item","payload":{"text":"to',
      '',
      count(20, 4),
    ];
    const expected = [billed('gpt-5'), billed('gpt-5')];
    expect((await collectAll(fixture(lines))).events).toMatchObject(expected);
    expect((await collectAll(fixture(lines), null, true)).events).toMatchObject(
      expected,
    );
  });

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

  it('derives the totals again after a truncated rollout regrows behind the same prefix', async () => {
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
    expect(second.next.fingerprint).toBe(first.next.fingerprint);
    expect(second.events.map((event) => event.models[0])).toMatchObject([
      { modelId: 'gpt-4', inputTokens: 500, outputTokens: 90 },
      { modelId: 'gpt-4', inputTokens: 10, outputTokens: 2 },
    ]);
  });

  it('does not reuse the state of a replaced file whose bytes before the offset are equal', async () => {
    const lines = (model: string) => [
      meta,
      turnContext(model),
      JSON.stringify({ type: 'response_item', text: 'x'.repeat(8192) }),
      count(10, 2),
    ];
    const replay = fixture(lines('gpt-5'));
    const { cursor } = await collectAll(replay);
    replay.rewrite(lines('gpt-4'), { newFile: true });
    replay.append([count(20, 4)]);
    expect((await collectAll(replay, cursor)).events).toMatchObject([
      billed('gpt-4'),
      billed('gpt-4'),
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

  it('does not bill a rollout whose first line is incomplete at the 1 MiB cap', async () => {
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
      { billable: false, missingReason: 'unmatched-provider-event' },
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
    'does not bill a rollout whose complete session_meta line %s',
    async (_name, line) => {
      const replay = fixture([line, count(1, 1)]);
      const result = await replay.collector.collect(file, null, 4096);
      expect(result.events[0]).toMatchObject({
        billable: false,
        missingReason: 'unmatched-provider-event',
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
