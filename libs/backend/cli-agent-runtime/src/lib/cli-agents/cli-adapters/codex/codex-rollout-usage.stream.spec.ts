import {
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { FileType } from '@ptah-extension/platform-core';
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
  const files = {
    lstat: jest.fn(async () => ({
      type: FileType.File,
      ctime: modified,
      mtime: modified,
      size: bytes.length,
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
    ]);
    const result = await replay.collector.collect(file, null, 4096);
    expect(result.events.map((event) => event.models[0])).toMatchObject([
      { inputTokens: 50, cacheReadTokens: 30, cacheCreationTokens: 20 },
      { inputTokens: 30, cacheReadTokens: 10, cacheCreationTokens: 10 },
    ]);
  });

  it('carries the model across a resumed read', async () => {
    const replay = fixture([meta, turnContext('gpt-5'), count(10, 2)]);
    const first = await replay.collector.collect(file, null, 4096);
    replay.append([count(13, 4)]);
    const second = await replay.collector.collect(file, first.next, 4096);
    expect(second.events[0].models[0]).toMatchObject({
      modelId: 'gpt-5',
      cacheCreationTokens: 0,
    });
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
