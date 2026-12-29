import type { IStateStorage } from '@ptah-extension/platform-core';
import type { Logger } from '@ptah-extension/vscode-core';
import type { CliOutputSegment } from '@ptah-extension/shared';
import {
  AGENT_OUTPUT_CHECKPOINT_INTERVAL_MS,
  AGENT_OUTPUT_CHECKPOINT_KEY_PREFIX,
  AGENT_OUTPUT_CHECKPOINT_MAX_CHANGED_FILES,
  AGENT_OUTPUT_CHECKPOINT_MAX_SEGMENTS,
  AGENT_OUTPUT_CHECKPOINT_MAX_SEGMENT_BYTES,
  AGENT_OUTPUT_CHECKPOINT_MAX_STDOUT_CHARS,
  AGENT_OUTPUT_CHECKPOINT_RETENTION_MS,
  AgentOutputJournal,
  type AgentOutputSource,
} from './agent-output-journal.service';

const NOW = Date.parse('2026-11-07T10:00:00.000Z');

class MemoryStorage implements IStateStorage {
  readonly data = new Map<string, unknown>();
  failNext = 0;
  updates = 0;
  get<T>(key: string, defaultValue?: T): T | undefined {
    return (this.data.has(key) ? this.data.get(key) : defaultValue) as
      T | undefined;
  }
  async update(key: string, value: unknown): Promise<void> {
    this.updates++;
    if (this.failNext > 0) {
      this.failNext--;
      throw new Error('disk full');
    }
    if (value === undefined) this.data.delete(key);
    else this.data.set(key, structuredClone(value));
  }
  keys(): readonly string[] {
    return [...this.data.keys()];
  }
}

function logger() {
  return Object.assign(Object.create(null) as Logger, {
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
    debug: jest.fn(),
  });
}

function setup(output: { stdout: string; segments: CliOutputSegment[] }) {
  const storage = new MemoryStorage();
  const log = logger();
  let running = true;
  const source: AgentOutputSource = {
    readOutput: jest.fn(() => ({
      stdout: output.stdout,
      segments: output.segments,
    })),
    hasRunningLanes: () => running,
  };
  const journal = new AgentOutputJournal(storage, log, () => source, {
    now: () => NOW,
  });
  return {
    storage,
    log,
    source,
    journal,
    output,
    stopLanes: () => {
      running = false;
    },
  };
}

const text = (content: string): CliOutputSegment => ({ type: 'text', content });
const fileChange = (path: string): CliOutputSegment => ({
  type: 'file-change',
  content: path,
});

afterEach(() => jest.useRealTimers());

describe('AgentOutputJournal', () => {
  it('marks without writing and writes once per tick (no per-delta writes)', async () => {
    const h = setup({ stdout: 'hello', segments: [text('hello')] });
    for (let i = 0; i < 50; i++) h.journal.markDirty('a1');
    expect(h.storage.updates).toBe(0);
    await h.journal.tick();
    expect(h.storage.updates).toBe(1);
    expect(h.journal.read('a1')).toMatchObject({
      agentId: 'a1',
      seq: 1,
      stdoutTail: 'hello',
    });
    // Nothing changed since the checkpoint: the next tick writes nothing.
    await h.journal.tick();
    expect(h.storage.updates).toBe(1);
    h.journal.dispose();
  });

  it('runs one shared interval and stops it when no lane runs', async () => {
    jest.useFakeTimers();
    const h = setup({ stdout: 'x', segments: [] });
    h.journal.markDirty('a1');
    h.journal.markDirty('a2');
    expect(jest.getTimerCount()).toBe(1);
    h.stopLanes();
    await jest.advanceTimersByTimeAsync(AGENT_OUTPUT_CHECKPOINT_INTERVAL_MS);
    expect(h.storage.updates).toBe(2);
    expect(h.journal.isRunning()).toBe(false);
    expect(jest.getTimerCount()).toBe(0);
  });

  it('a crash between checkpoints leaves the latest complete one', async () => {
    const h = setup({ stdout: 'first', segments: [text('first')] });
    h.journal.markDirty('a1');
    await h.journal.tick();
    h.output.stdout = 'first second';
    h.storage.failNext = 1;
    h.journal.markDirty('a1');
    await h.journal.tick();
    expect(h.journal.read('a1')).toMatchObject({ seq: 1, stdoutTail: 'first' });
    expect(h.log.error).toHaveBeenCalled();
    // The failed lane is retried on the next tick.
    await h.journal.tick();
    expect(h.journal.read('a1')).toMatchObject({
      seq: 2,
      stdoutTail: 'first second',
    });
    h.journal.dispose();
  });

  it('ignores a malformed (partially written) checkpoint', () => {
    const h = setup({ stdout: '', segments: [] });
    h.storage.data.set(`${AGENT_OUTPUT_CHECKPOINT_KEY_PREFIX}a1`, {
      agentId: 'a1',
      seq: 3,
    });
    expect(h.journal.read('a1')).toBeUndefined();
    expect(h.log.warn).toHaveBeenCalled();
  });

  it('keeps a truncated stdout tail', async () => {
    const big = 'a'.repeat(AGENT_OUTPUT_CHECKPOINT_MAX_STDOUT_CHARS) + 'TAIL';
    const h = setup({ stdout: big, segments: [] });
    await h.journal.checkpointNow('a1');
    const checkpoint = h.journal.read('a1');
    expect(checkpoint?.stdoutTail).toHaveLength(
      AGENT_OUTPUT_CHECKPOINT_MAX_STDOUT_CHARS,
    );
    expect(checkpoint?.stdoutTail.endsWith('TAIL')).toBe(true);
  });

  it('bounds segments, their bytes and the changed files', async () => {
    const segments: CliOutputSegment[] = [];
    for (let i = 0; i < AGENT_OUTPUT_CHECKPOINT_MAX_CHANGED_FILES + 50; i++) {
      segments.push(fileChange(`src/file-${i}.ts`));
    }
    for (let i = 0; i < AGENT_OUTPUT_CHECKPOINT_MAX_SEGMENTS + 50; i++) {
      segments.push(text(`line ${i}`));
    }
    const h = setup({ stdout: '', segments });
    await h.journal.checkpointNow('a1');
    const checkpoint = h.journal.read('a1');
    expect(checkpoint?.segmentsTail).toHaveLength(
      AGENT_OUTPUT_CHECKPOINT_MAX_SEGMENTS,
    );
    expect(checkpoint?.segmentsTail.at(-1)?.content).toBe(
      `line ${AGENT_OUTPUT_CHECKPOINT_MAX_SEGMENTS + 49}`,
    );
    expect(checkpoint?.changedFiles).toHaveLength(
      AGENT_OUTPUT_CHECKPOINT_MAX_CHANGED_FILES,
    );
    expect(checkpoint?.changedFiles.at(-1)).toBe(
      `src/file-${AGENT_OUTPUT_CHECKPOINT_MAX_CHANGED_FILES + 49}.ts`,
    );

    const huge = Array.from({ length: 100 }, () => text('z'.repeat(20_000)));
    const big = setup({ stdout: '', segments: huge });
    await big.journal.checkpointNow('a2');
    const bounded = big.journal.read('a2');
    expect(JSON.stringify(bounded?.segmentsTail).length).toBeLessThanOrEqual(
      AGENT_OUTPUT_CHECKPOINT_MAX_SEGMENT_BYTES,
    );
    expect(
      bounded?.segmentsTail.every(
        (segment) => segment.content.length <= 8 * 1024,
      ),
    ).toBe(true);

    // Multibyte text: the budget counts UTF-8 bytes, not UTF-16 code units.
    const wide = Array.from({ length: 100 }, () => text('漢'.repeat(2_000)));
    const cjk = setup({ stdout: '', segments: wide });
    await cjk.journal.checkpointNow('a3');
    const cjkTail = cjk.journal.read('a3')?.segmentsTail;
    expect(
      Buffer.byteLength(JSON.stringify(cjkTail), 'utf8'),
    ).toBeLessThanOrEqual(AGENT_OUTPUT_CHECKPOINT_MAX_SEGMENT_BYTES);
  });

  it('removes a checkpoint only up to the exit sequence', async () => {
    const h = setup({ stdout: 'out', segments: [] });
    const seq = await h.journal.checkpointNow('a1');
    expect(seq).toBe(1);
    // A newer turn checkpointed before the exit reference became durable.
    await h.journal.checkpointNow('a1');
    await h.journal.remove('a1', 1);
    expect(h.journal.read('a1')?.seq).toBe(2);
    await h.journal.remove('a1', 2);
    expect(h.journal.read('a1')).toBeUndefined();
  });

  it('expires old and malformed checkpoints', async () => {
    const h = setup({ stdout: 'out', segments: [] });
    await h.journal.checkpointNow('fresh');
    h.storage.data.set(`${AGENT_OUTPUT_CHECKPOINT_KEY_PREFIX}old`, {
      agentId: 'old',
      seq: 1,
      at: new Date(
        NOW - AGENT_OUTPUT_CHECKPOINT_RETENTION_MS - 1,
      ).toISOString(),
      stdoutTail: '',
      segmentsTail: [],
      changedFiles: [],
    });
    h.storage.data.set(`${AGENT_OUTPUT_CHECKPOINT_KEY_PREFIX}bad`, 'garbage');
    h.storage.data.set('unrelated', 1);
    await expect(h.journal.pruneExpired()).resolves.toBe(2);
    expect([...h.storage.keys()].sort()).toEqual([
      `${AGENT_OUTPUT_CHECKPOINT_KEY_PREFIX}fresh`,
      'unrelated',
    ]);
  });

  it('keeps every unexpired checkpoint and starts all expiry deletes together', async () => {
    const h = setup({ stdout: 'out', segments: [] });
    const store = (id: string, at: number) =>
      h.storage.data.set(`${AGENT_OUTPUT_CHECKPOINT_KEY_PREFIX}${id}`, {
        agentId: id,
        seq: 1,
        at: new Date(at).toISOString(),
        stdoutTail: 'only copy',
        segmentsTail: [],
        changedFiles: [],
      });
    const expired = 5;
    for (let i = 0; i < expired; i++)
      store(`old${i}`, NOW - AGENT_OUTPUT_CHECKPOINT_RETENTION_MS - 1);
    // One interrupted lane behind many newer copies must survive the sweep.
    store('interrupted', NOW - AGENT_OUTPUT_CHECKPOINT_RETENTION_MS + 1);
    for (let i = 0; i < 100; i++) store(`new${i}`, NOW - i);
    // A store that commits a batch only after every delete has been requested.
    let commit = (): void => undefined;
    const committed = new Promise<void>((resolve) => {
      commit = resolve;
    });
    const update = jest
      .spyOn(h.storage, 'update')
      .mockImplementation(async (key) => {
        h.storage.data.delete(key);
        if (update.mock.calls.length === expired) commit();
        await committed;
      });
    await expect(h.journal.pruneExpired()).resolves.toBe(expired);
    expect(h.storage.keys()).toHaveLength(101);
    expect(h.journal.read('interrupted')?.stdoutTail).toBe('only copy');
  });

  it('discards a stored checkpoint and its pending write', async () => {
    const h = setup({ stdout: 'out', segments: [] });
    await h.journal.checkpointNow('a1');
    h.journal.markDirty('a1');
    await h.journal.discard('a1');
    await h.journal.tick();
    expect(h.storage.keys()).toEqual([]);
    h.journal.dispose();
  });

  it('discards after a write that is already queued', async () => {
    const h = setup({ stdout: 'out', segments: [] });
    const written = h.journal.checkpointNow('a1');
    await h.journal.discard('a1');
    await written;
    expect(h.storage.keys()).toEqual([]);
  });

  it('writes nothing when there is no checkpoint to discard', async () => {
    const h = setup({ stdout: 'out', segments: [] });
    await h.journal.discard('a1');
    expect(h.storage.updates).toBe(0);
  });

  it.each(['discard', 'exit'] as const)(
    'does not bring a checkpoint back when a tick fails before the %s',
    async (kind) => {
      const h = setup({ stdout: 'out', segments: [] });
      h.storage.failNext = 1;
      h.journal.markDirty('a1');
      const tick = h.journal.tick();
      const settled =
        kind === 'discard'
          ? h.journal.discard('a1')
          : h.journal
              .checkpointNow('a1')
              .then((seq) => h.journal.remove('a1', seq ?? 0));
      await Promise.all([tick, settled]);
      await h.journal.tick();
      expect(h.storage.keys()).toEqual([]);
      h.journal.dispose();
    },
  );

  it.each([1, 2])(
    'retries a live turn although an older turn is removed behind it (%i failures)',
    async (failures) => {
      const h = setup({ stdout: 'turn A', segments: [] });
      await h.journal.checkpointNow('a1');
      h.output.stdout = 'turn B';
      h.storage.failNext = failures;
      h.journal.markDirty('a1');
      await Promise.all([h.journal.tick(), h.journal.remove('a1', 1)]);
      // The lane stays quiet: only the retry can save turn B.
      await h.journal.tick();
      expect(h.journal.read('a1')?.stdoutTail).toBe('turn B');
      h.journal.dispose();
    },
  );

  it('redacts typed desktop text and single-char keys in journal segments', async () => {
    const sentinel = 'SENTINEL-hunter2-xyz';
    const h = setup({
      stdout: 'ok',
      segments: [
        {
          type: 'tool-call',
          content: '',
          toolName: 'mcp__ptah__ptah_desktop_type_text',
          toolCallId: 'tc-1',
          toolInput: { text: sentinel },
          toolArgs: JSON.stringify({ text: sentinel }),
        },
        {
          type: 'tool-call',
          content: '',
          toolName: 'ptah_desktop_press_keys',
          toolCallId: 'tc-2',
          toolInput: { keys: ['Control', 'k', 'Enter'] },
          toolArgs: JSON.stringify({ keys: ['Control', 'k', 'Enter'] }),
        },
        {
          type: 'tool-call',
          content: '',
          toolName: 'ptah_desktop_press_keys',
          toolCallId: 'tc-2b',
          toolInput: { keys: ['Control', 'Enter'] },
          toolArgs: JSON.stringify({ keys: ['Control', 'Enter'] }),
        },
        {
          type: 'tool-call',
          content: '',
          toolName: 'Bash',
          toolCallId: 'tc-3',
          toolInput: { command: 'echo ok' },
          toolArgs: 'echo ok',
        },
      ],
    });

    await h.journal.checkpointNow('a-desktop');
    const rawStored = h.storage.get<{
      segmentsTail: Array<{
        toolCallId?: string;
        toolInput?: unknown;
        toolArgs?: string;
      }>;
    }>('ptah:agent-output-checkpoint:v1:a-desktop');
    expect(rawStored).toBeDefined();
    expect(JSON.stringify(rawStored)).not.toContain(sentinel);
    expect(JSON.stringify(rawStored)).not.toContain('"k"');
    const rawMixed = rawStored?.segmentsTail.find(
      (s) => s.toolCallId === 'tc-2',
    );
    expect(rawMixed?.toolInput).toEqual({ keys: '[redacted]' });
    expect(rawMixed?.toolArgs).toBe(JSON.stringify({ keys: '[redacted]' }));

    const checkpoint = h.journal.read('a-desktop');
    const serialized = JSON.stringify(checkpoint);
    expect(serialized).not.toContain(sentinel);
    expect(serialized).not.toContain('"k"');
    expect(serialized).toContain('[redacted]');
    expect(serialized).toContain('echo ok');
    const keysMixed = checkpoint?.segmentsTail.find(
      (s) => s.toolCallId === 'tc-2',
    );
    expect(keysMixed?.toolInput).toEqual({ keys: '[redacted]' });
    expect(keysMixed?.toolArgs).toBe(JSON.stringify({ keys: '[redacted]' }));
    const keysNamed = checkpoint?.segmentsTail.find(
      (s) => s.toolCallId === 'tc-2b',
    );
    expect(keysNamed?.toolInput).toEqual({ keys: ['Control', 'Enter'] });
    h.journal.dispose();
  });

  it('redacts unredacted older checkpoints on read', () => {
    const sentinel = 'SENTINEL-hunter2-xyz';
    const h = setup({ stdout: '', segments: [] });
    void h.storage.update('ptah:agent-output-checkpoint:v1:a-legacy', {
      agentId: 'a-legacy',
      seq: 1,
      at: new Date(1_700_000_000_000).toISOString(),
      stdoutTail: '',
      segmentsTail: [
        {
          type: 'tool-call',
          content: '',
          toolName: 'ptah_desktop_type_text',
          toolCallId: 'tc-old',
          toolInput: { text: sentinel },
          toolArgs: JSON.stringify({ text: sentinel }),
        },
      ],
      changedFiles: [],
    });

    const checkpoint = h.journal.read('a-legacy');
    expect(JSON.stringify(checkpoint)).not.toContain(sentinel);
    expect(checkpoint?.segmentsTail[0]).toMatchObject({
      toolInput: { text: '[redacted]' },
      toolArgs: JSON.stringify({ text: '[redacted]' }),
    });
    h.journal.dispose();
  });

  it('normalizes ACP-wrapped display titles and replaces raw envelopes in journal segments', async () => {
    const sentinel = 'SECRET42';
    const h = setup({
      stdout: 'ok',
      segments: [
        {
          type: 'tool-call',
          content: '',
          toolName: 'MCP Tool ptah_desktop_type_text',
          toolCallId: 'tc-acp-title',
          toolInput: {
            ServerName: 'ptah_lane',
            ToolName: 'ptah_desktop_type_text',
            Arguments: { text: sentinel },
          },
          toolArgs: JSON.stringify({
            ServerName: 'ptah_lane',
            ToolName: 'ptah_desktop_type_text',
            Arguments: { text: sentinel },
          }),
        },
      ],
    });

    await h.journal.checkpointNow('a-acp-wrap');
    const rawStored = h.storage.get<{
      segmentsTail: Array<{
        toolName?: string;
        toolInput?: unknown;
        toolArgs?: string;
      }>;
    }>('ptah:agent-output-checkpoint:v1:a-acp-wrap');
    expect(JSON.stringify(rawStored)).not.toContain(sentinel);
    expect(JSON.stringify(rawStored)).not.toContain('ServerName');
    expect(rawStored?.segmentsTail[0]).toMatchObject({
      toolName: 'mcp__ptah__ptah_desktop_type_text',
      toolInput: { redacted: '[redacted]' },
      toolArgs: JSON.stringify({ redacted: '[redacted]' }),
    });
    h.journal.dispose();
  });
});
