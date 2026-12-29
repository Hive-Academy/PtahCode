import { createHash, randomUUID } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import {
  chmodSync,
  constants,
  existsSync,
  linkSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
  truncateSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { PiProviderSessionOpenRequest as Request } from '@ptah-extension/provider-session-contracts';
import type { PiOperation } from './pi-runtime';
import { createPiBranches, createPiChoiceCopier } from './pi-branch';
import { PiHistory, PiHistoryError } from './pi-history';

// Windows has no Unix mode bits and restricts file links.
const unixOnly = process.platform === 'win32' ? it.skip : it;
const secret = 'synthetic-private-value-19374';
let home: string, dir: string, store: PiHistory;
const natives: string[] = [];
function journal(modelRevision = 'r1') {
  return new PiHistory(dir, {
    workspaceId: (r) => 'workspace-' + r.runId,
    modelRevision: () => modelRevision,
    redactText: (s) => s.replaceAll(secret, '[redacted]'),
  });
}
beforeEach(() => {
  home = realpathSync(mkdtempSync(join(tmpdir(), 'pi-history-')));
  dir = join(home, 'journal');
  store = journal();
});
afterEach(() => {
  for (const id of natives.splice(0)) store.close(id);
  rmSync(home, { recursive: true, force: true });
});
function chat(session = 'first', vision = false) {
  const cwd = join(home, session);
  mkdirSync(cwd);
  const request: Request = {
    profile: 'pi',
    runId: session,
    consumer: 'chat',
    policy: { cwd, permission: session === 'first' ? 'ask' : 'plan' },
    source: {
      sourceId: vision ? 'anthropic' : 'unsloth-local',
      connectionId: 'local',
      keyRevision: 1,
      consentRevision: 1,
    },
    model: vision ? 'claude-sonnet-4-6' : 'model-' + session,
    toolProfile: 'coding',
    approvals: { request: jest.fn() },
  };
  const nativeId = randomUUID();
  natives.push(nativeId);
  const binding = store.create(request, nativeId);
  const op: PiOperation = {
    request,
    nativeId,
    kind: 'prompt',
    turnId: 'first-turn',
    requestId: 'call',
    processGeneration: 1,
    signal: new AbortController().signal,
  };
  const resume: Request = {
    ...request,
    attach: { nativeSessionId: nativeId, method: 'resume', onFailure: 'error' },
  };
  return { op, binding, resume, path: join(dir, nativeId + '.jsonl') };
}
const timestamp = '2026-01-02T03:04:05.000Z';
function message(id: string, parentId: string | null, content: string) {
  return {
    type: 'message',
    id,
    parentId,
    timestamp,
    message: { role: 'user', timestamp: 1, content },
  };
}
function refused(fn: () => unknown, reason: PiHistoryError['reason']) {
  expect(fn).toThrow(expect.objectContaining({ reason }));
}
it.each(['before revision', 'after revision', 'after choice'])(
  'resumes a model switch interrupted %s',
  (point) => {
    const c = chat();
    const native = c.op.nativeId;
    store.close(native);
    const next = { ...c.resume, model: 'next' };
    const switching = new PiHistory(dir, {
      workspaceId: (r) => 'workspace-' + r.runId,
      modelRevision: () => 'r2',
      modelChange: () => ({
        model: c.resume.model,
        modelRevision: 'r1',
        fits: () => true,
      }),
      redactText: (s) => s,
    });
    switching.restore(next);
    if (point !== 'before revision') switching.acceptModel(native);
    switching.close(native);
    const committed = point === 'after choice';
    store = journal(committed ? 'r2' : 'r1');
    const saved = committed ? next : c.resume;
    store.restore(saved);
    expect(store.openBinding(native)?.model).toBe(saved.model);
    store.beginTurn({ ...c.op, request: saved });
    store.endTurn(c.op, 'completed');
    store.close(native);
    expect(() => store.restore(saved)).not.toThrow();
  },
);
it('restores host effort after a summary and ignores worker level changes', async () => {
  const c = chat('first', true);
  store.beginTurn({ ...c.op, kind: 'compact', effort: 'medium' });
  await store.append(c.op, {
    type: 'thinking_level_change',
    id: 'x',
    parentId: null,
    timestamp,
    thinkingLevel: 'max',
  });
  store.endTurn(c.op, 'completed');
  store.close(c.op.nativeId);
  store.restore(c.resume);
  expect(store.lastEffort(c.op.nativeId)).toBe('medium');
});
it('restores images once and only displays the text', async () => {
  const c = chat('first', true);
  store.beginTurn(c.op);
  const data =
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';
  const content: Record<string, string>[] = [
    { type: 'text', text: 'fixture' },
    { type: 'image', mimeType: 'image/png', data },
  ];
  expect(store.activeImageBytes(c.op.nativeId)).toBe(0);
  const row = message('one', null, '');
  await store.append(c.op, { ...row, message: { ...row.message, content } });
  expect(store.activeImageBytes(c.op.nativeId)).toBe(data.length);
  store.endTurn(c.op, 'completed');
  store.close(c.op.nativeId);
  expect(readFileSync(c.path, 'utf8').split(data)).toHaveLength(2);
  expect(store.read(c.binding).events[0].text).toBe('fixture');
  expect(store.restore(c.resume)[1]).toMatchObject({ message: { content } });
});
it('replays the typed command and restores its expanded model input', async () => {
  const c = chat();
  store.beginTurn(c.op);
  await store.append(c.op, message('one', null, 'expanded'), '/fixture');
  store.endTurn(c.op, 'completed');
  store.close(c.op.nativeId);
  expect(store.read(c.binding).events[0].text).toBe('/fixture');
  expect(store.restore(c.resume)[1]).toMatchObject({
    message: { content: 'expanded' },
  });
});
it('isolates two writers and chats, persists independent host accounting and deletes one binding', async () => {
  const a = chat(),
    b = chat('second'),
    other = journal();
  // A different OS process must also see the writer lease.
  const lockProbe = `
    const {DatabaseSync}=require('node:sqlite');
    const lock=new DatabaseSync(process.argv[1]);
    try {lock.exec('BEGIN IMMEDIATE');process.stdout.write('acquired');}
    catch(error){process.stdout.write(String(error.errcode));}
    finally{lock.close();}`;
  const probe = () =>
    execFileSync(process.execPath, ['-e', lockProbe, a.path + '.lock'], {
      encoding: 'utf8',
      env: { HOME: home },
    });
  expect(probe()).toBe('5'); // SQLITE_BUSY
  refused(() => other.restore(a.resume), 'busy');
  const failedId = randomUUID();
  refused(() => other.create(a.op.request, failedId), 'foreign');
  expect(statSync(join(dir, failedId + '.jsonl.lock')).isFile()).toBe(true);
  const lockInode = statSync(a.path + '.lock').ino;
  for (const c of [a, b]) {
    store.beginTurn(c.op);
    store.pending(c.op, 'req', 'prompt');
  }
  await Promise.all(
    [a, b].map((c) =>
      store.append(c.op, message('abc', null, c.op.request.model)),
    ),
  );
  const counts = {
    input: 2,
    output: 3,
    cacheRead: 4,
    cacheWrite: 5,
    cacheWrite1h: 1,
  };
  store.settle(a.op, 'req', counts);
  store.pending(a.op, 'req2', 'continuation');
  store.settle(a.op, 'req2', null);
  store.endTurn(a.op, 'completed');
  store.close(a.op.nativeId);
  expect(
    other.read(a.binding).receipts.map((r) => [r.state, r.counts]),
  ).toEqual([
    ['observed', counts],
    ['unknown', null],
  ]);
  expect(other.read(b.binding).events[0].text).toBe(b.binding.model);
  expect(other.read(b.binding).receipts[0].state).toBe('pending');
  expect(other.restore(a.resume)).toHaveLength(2);
  other.close(a.binding.nativeId);
  expect(other.read(a.binding)).toEqual(store.read(a.binding));
  other.delete(a.binding);
  expect(statSync(a.path + '.lock').ino).toBe(lockInode);
  refused(() => store.restore(a.resume), 'missing');
  expect(store.read(b.binding).events).toHaveLength(1);
});
it('ends started work after the consent is gone, and starts nothing new', async () => {
  let consent = true;
  store = new PiHistory(dir, {
    workspaceId: (r) => 'workspace-' + r.runId,
    modelRevision: () => {
      if (!consent) throw new Error('no-consent');
      return 'r1';
    },
    redactText: (s) => s,
  });
  const c = chat();
  store.beginTurn(c.op);
  store.pending(c.op, 'req', 'prompt');
  consent = false;
  expect(() => store.pending(c.op, 'req2', 'continuation')).toThrow();
  await expect(
    store.append(c.op, message('abc', null, 'late')),
  ).rejects.toThrow();
  const foreign = { ...c.op, request: { ...c.op.request, runId: 'second' } };
  refused(() => store.settle(foreign, 'req', null), 'mismatch');
  refused(() => store.endTurn(foreign, 'interrupted'), 'mismatch');
  store.settle(c.op, 'req', null);
  store.endTurn(c.op, 'interrupted');
  expect(() => store.beginTurn({ ...c.op, turnId: 'next' })).toThrow();
  const last = readFileSync(c.path, 'utf8').trimEnd().split('\n').at(-1) ?? '';
  expect(JSON.parse(last).body).toMatchObject({
    kind: 'end',
    status: 'interrupted',
  });
});
it('keeps an owned turn open and interrupts it only after release', async () => {
  const c = chat();
  store.beginTurn(c.op);
  await store.append(c.op, {
    ...message('a', null, ''),
    message: {
      role: 'assistant',
      timestamp: 1,
      provider: 'ptah-relay',
      api: 'openai-completions',
      model: c.binding.model,
      stopReason: 'toolUse',
      usage: null,
      content: [
        { type: 'toolCall', id: 'pending', name: 'read', arguments: {} },
      ],
    },
  });
  const reader = new PiHistory(dir, 'read-only');
  const live = () => reader.read(c.binding, store);
  const saved = readFileSync(c.path, 'utf8');
  writeFileSync(c.path, saved + '{');
  expect(live().stream).toHaveLength(2);
  writeFileSync(
    c.path,
    saved.slice(0, saved.lastIndexOf('\n', saved.length - 2) + 1),
  );
  refused(live, 'busy');
  writeFileSync(c.path, saved);
  expect(live().openTurn).toBe(c.op.turnId);
  expect(live().stream.map((e) => e.eventType)).toEqual([
    'message_start',
    'tool_start',
  ]);
  store.close(c.op.nativeId);
  expect(live().stream.map((e) => e.eventType)).toEqual([
    'message_start',
    'tool_start',
    'tool_result',
    'text_delta',
    'message_complete',
  ]);
});

it('caps event expansion even for a small journal and keeps the next message', async () => {
  const c = chat();
  store.beginTurn(c.op);
  await store.append(c.op, {
    ...message('a', null, ''),
    message: {
      role: 'assistant',
      timestamp: 1,
      provider: 'ptah-relay',
      api: 'openai-completions',
      model: c.binding.model,
      stopReason: 'stop',
      usage: null,
      content: Array.from({ length: 5100 }, () => ({
        type: 'text',
        text: 'x',
      })),
    },
  });
  store.endTurn(c.op, 'completed');
  const next = { ...c.op, turnId: 'next' };
  store.beginTurn(next);
  await store.append(next, message('b', 'a', 'tail'));
  store.endTurn(next, 'completed');
  store.close(c.op.nativeId);
  const events = new PiHistory(dir, 'read-only').read(c.binding).stream;
  expect(events.length).toBeLessThanOrEqual(5000);
  expect(events.at(-2)).toMatchObject({ delta: 'tail' });
});

it('limits replay to recent messages and leaves restore complete', async () => {
  const c = chat();
  store.beginTurn(c.op);
  for (let i = 0; i < 3; i++)
    await store.append(
      c.op,
      message('m' + i, i ? 'm' + (i - 1) : null, 'x'.repeat(700000)),
    );
  await store.append(c.op, message('last', 'm2', 'tail'));
  store.endTurn(c.op, 'completed');
  store.close(c.op.nativeId);
  const events = new PiHistory(dir, 'read-only').read(c.binding).stream;
  expect(JSON.stringify(events).length).toBeLessThanOrEqual(2_000_000);
  expect(events[1]).toMatchObject({
    delta: 'Earlier messages were omitted from this view.',
  });
  expect(events.at(-2)).toMatchObject({ delta: 'tail' });
  expect(store.restore(c.resume)).toHaveLength(5);
});

unixOnly(
  'rejects a replaced or public parent and linked or nonregular journals',
  () => {
    const c = chat();
    store.close(c.op.nativeId);
    const reader = new PiHistory(dir, 'read-only');
    chmodSync(home, 0o755);
    refused(() => reader.read(c.binding), 'unsafe');
    chmodSync(home, 0o700);
    const moved = home + '-moved';
    renameSync(home, moved);
    try {
      symlinkSync(moved, home);
      expect(() => reader.read(c.binding)).toThrow(PiHistoryError);
    } finally {
      rmSync(home, { force: true });
      renameSync(moved, home);
    }
    renameSync(c.path, c.path + '.old');
    symlinkSync(c.path + '.old', c.path);
    expect(() => reader.read(c.binding)).toThrow(PiHistoryError);
    rmSync(c.path);
    mkdirSync(c.path);
    expect(() => reader.read(c.binding)).toThrow(PiHistoryError);
  },
);

unixOnly(
  'opens the offline journal without following links or waiting for a writer',
  () => {
    const c = chat();
    store.close(c.op.nativeId);
    const spy = jest.spyOn(
      jest.requireActual<typeof import('node:fs')>('node:fs'),
      'openSync',
    );
    try {
      new PiHistory(dir, 'read-only').read(c.binding);
      const flags = constants.O_NONBLOCK | constants.O_NOFOLLOW;
      expect(
        spy.mock.calls.filter(([, mode]) => (Number(mode) & flags) === flags),
      ).toHaveLength(1);
    } finally {
      spy.mockRestore();
    }
  },
);

it('restores TodoWrite input and result for the todo view after resume', async () => {
  const c = chat();
  const { nativeId, session, root, workspace } = c.binding;
  const input = {
    todos: [{ content: 'Check', status: 'completed', activeForm: 'Checking' }],
  };
  store.beginTurn(c.op);
  await store.append(c.op, {
    ...message('a', null, ''),
    message: {
      role: 'assistant',
      timestamp: 1,
      provider: 'ptah-relay',
      api: 'openai-completions',
      model: c.binding.model,
      stopReason: 'toolUse',
      usage: null,
      content: [
        { type: 'toolCall', id: 'todo', name: 'TodoWrite', arguments: input },
      ],
    },
  });
  await store.append(c.op, {
    ...message('b', 'a', ''),
    message: {
      role: 'toolResult',
      timestamp: 2,
      toolCallId: 'todo',
      toolName: 'TodoWrite',
      content: [{ type: 'text', text: 'Todo list updated.' }],
      isError: false,
    },
  });
  store.endTurn(c.op, 'completed');
  store.close(nativeId);
  const replay = new PiHistory(dir, 'read-only').read({
    nativeId,
    session,
    root,
    workspace,
  });
  expect(replay.stream).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        eventType: 'tool_start',
        toolName: 'TodoWrite',
        toolInput: input,
      }),
      expect.objectContaining({
        eventType: 'tool_result',
        toolCallId: 'todo',
        isError: false,
      }),
    ]),
  );
});

it('projects a verified journal offline and refuses mismatched or damaged history without creating files', async () => {
  const c = chat();
  const { nativeId, session, root, workspace } = c.binding;
  const owner = { nativeId, session, root, workspace };
  store.beginTurn(c.op);
  await store.append(c.op, message('a', null, 'question'));
  await store.append(c.op, {
    ...message('b', 'a', ''),
    message: {
      role: 'assistant',
      timestamp: 1,
      provider: 'ptah-relay',
      api: 'openai-completions',
      model: c.binding.model,
      stopReason: 'toolUse',
      usage: null,
      content: [
        {
          type: 'toolCall',
          id: 'call',
          name: 'write',
          arguments: { path: 'target' },
        },
        { type: 'text', text: 'answer' },
        { type: 'thinking', thinking: 'plan' },
      ],
    },
  });
  await store.append(c.op, {
    ...message('c', 'b', ''),
    message: {
      role: 'toolResult',
      timestamp: 2,
      toolCallId: 'call',
      toolName: 'write',
      content: [{ type: 'text', text: 'The user denied this action' }],
      isError: true,
    },
  });
  store.endTurn(c.op, 'interrupted');
  store.close(nativeId);
  rmSync(c.path + '.lock');
  const files = readdirSync(dir);
  const reader = new PiHistory(dir, 'read-only');
  expect(
    reader
      .read(owner)
      .stream.slice(5, 8)
      .map((event) => event.eventType),
  ).toEqual(['thinking_delta', 'text_delta', 'tool_start']);
  expect(reader.read(owner).stream).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ eventType: 'text_delta', delta: 'question' }),
      expect.objectContaining({ eventType: 'thinking_delta', delta: 'plan' }),
      expect.objectContaining({ eventType: 'text_delta', delta: 'answer' }),
      expect.objectContaining({
        eventType: 'tool_start',
        toolCallId: 'call',
        toolInput: { path: 'target' },
      }),
      expect.objectContaining({
        eventType: 'tool_result',
        toolCallId: 'call',
        isError: true,
        output: 'The user denied this action',
      }),
      expect.objectContaining({
        eventType: 'message_complete',
        stopReason: 'interrupted',
      }),
    ]),
  );
  for (const patch of [
    { nativeId: '../other' },
    { session: 'other' },
    { root: home },
    { workspace: 'other' },
    { nativeId: randomUUID() },
  ])
    expect(() => reader.read({ ...owner, ...patch })).toThrow(PiHistoryError);
  const saved = readFileSync(c.path, 'utf8');
  const shown = reader.read(owner).stream;
  for (const tail of ['{"torn', '{broken}\n']) {
    writeFileSync(c.path, saved + tail);
    const recovered = reader.read(owner).stream;
    expect(recovered.slice(0, -3)).toEqual(shown);
    expect(recovered.at(-2)).toMatchObject({
      eventType: 'text_delta',
      delta: 'The last saved entry was damaged and is not shown.',
    });
    expect(readFileSync(c.path, 'utf8')).toBe(saved + tail);
  }
  writeFileSync(c.path, saved.replace('answer', 'forged'));
  expect(() => reader.read(owner)).toThrow(PiHistoryError);
  expect(readdirSync(dir)).toEqual(files);
  expect(() => new PiHistory(join(home, 'absent'), 'read-only')).toThrow(
    PiHistoryError,
  );
  expect(readdirSync(home)).not.toContain('absent');
});
it('recovers every byte prefix of a torn commit without replaying a partial turn', async () => {
  const c = chat();
  store.beginTurn(c.op);
  await store.append(c.op, message('stable', null, 'verified'));
  store.endTurn(c.op, 'completed');
  const op = { ...c.op, turnId: 'interrupted' };
  store.beginTurn(op);
  store.pending(op, 'summary', 'compaction');
  await store.append(op, message('partial', 'stable', 'side effect'));
  const prefix = statSync(c.path).size;
  store.endTurn(op, 'completed');
  store.close(c.binding.nativeId);
  const bytes = readFileSync(c.path);
  for (let n = prefix; n < bytes.length; n++) {
    writeFileSync(c.path, bytes.subarray(0, n));
    const recovered = store.restore(c.resume);
    expect(recovered.slice(0, -1).map((e) => e['id'])).toEqual([
      c.binding.nativeId,
      'stable',
      'partial',
    ]);
    expect(recovered.at(-1)?.['content']).toContain(
      'Side effects may have happened',
    );
    const display = store.read(c.binding);
    expect(display.events.at(-1)?.text).toContain(
      'Side effects may have happened',
    );
    expect(display.receipts[0].state).toBe('unknown');
    refused(() => store.beginTurn(op), 'invalid-turn');
    store.close(c.binding.nativeId);
  }
  writeFileSync(c.path, bytes);
  expect(store.restore(c.resume)).toHaveLength(3);
});
it.each(['entry', 'begin'])(
  'repairs a damaged final %s once and continues from the recovery notice',
  async (kind) => {
    const c = chat();
    store.beginTurn(c.op);
    await store.append(c.op, message('good', null, 'verified'));
    if (kind === 'entry') {
      await store.append(c.op, message('bad', 'good', 'damaged'));
    } else {
      store.endTurn(c.op, 'completed');
      store.beginTurn({ ...c.op, turnId: 'damaged' });
    }
    store.close(c.op.nativeId);
    const bytes = readFileSync(c.path, 'utf8');
    const prefix = bytes.slice(
      0,
      bytes.lastIndexOf('\n', bytes.length - 2) + 1,
    );
    const damaged =
      kind === 'entry'
        ? bytes.replace('damaged', 'altered')
        : prefix + '{broken}\n';
    writeFileSync(c.path, damaged);
    expect(store.read(c.binding).warning).toBe('corrupt');
    refused(() => store.restore({ ...c.resume, model: 'foreign' }), 'mismatch');
    expect(readFileSync(c.path, 'utf8')).toBe(damaged);
    const restored = store.restore(c.resume);
    expect(restored).toHaveLength(3);
    expect(restored[2]).toMatchObject({
      parentId: 'good',
      customType: 'ptah-turn-recovery',
    });
    expect(readFileSync(c.path, 'utf8').startsWith(prefix)).toBe(true);
    const next = { ...c.op, turnId: 'next' };
    store.beginTurn(next);
    const continued = message(
      'continued',
      String(restored[2]['id']),
      'next prompt',
    );
    await store.append(next, continued);
    store.endTurn(next, 'completed');
    store.close(next.nativeId);
    expect(store.restore(c.resume)).toEqual([...restored, continued]);
    expect(store.read(c.binding).warning).toBeUndefined();
  },
);
unixOnly(
  'restores the SDK session ID, leaf and compacted context while offline display retains old text',
  async () => {
    const c = chat();
    const sdkEnv = {
      HOME: home,
      PI_CODING_AGENT_DIR: home,
      PATH: process.env['PATH'],
    };
    const generate = `
    import {SessionManager} from '@earendil-works/pi-coding-agent';
    const m=SessionManager.inMemory(process.argv[1],{id:process.argv[2]});
    m.appendMessage({role:'user',content:'original detail',timestamp:1});
    const keep=m.appendMessage({role:'user',content:'recent',timestamp:2});
    m.appendCompaction('planted fact violet',keep,99);
    console.log(JSON.stringify(m.getEntries()));`;
    const entries: Parameters<PiHistory['append']>[1][] = JSON.parse(
      execFileSync(
        process.execPath,
        [
          '--input-type=module',
          '-e',
          generate,
          c.binding.root,
          c.binding.nativeId,
        ],
        { encoding: 'utf8', env: sdkEnv },
      ),
    );
    store.beginTurn(c.op);
    for (const e of entries) await store.append(c.op, e);
    store.endTurn(c.op, 'completed');
    store.close(c.binding.nativeId);
    const restored = store.restore(c.resume);
    expect(restored.slice(1)).toEqual(entries);
    const script = `
    import {SessionManager} from '@earendil-works/pi-coding-agent';
    import {readFileSync} from 'node:fs';
    const entries=JSON.parse(readFileSync(0,'utf8'));
    const h=entries[0], m=SessionManager.inMemory(h.cwd,{id:h.id},entries);
    console.log(JSON.stringify({id:m.getSessionId(),leaf:m.getLeafId(),context:m.buildSessionContext()}));`;
    const sdk = JSON.parse(
      execFileSync(process.execPath, ['--input-type=module', '-e', script], {
        input: JSON.stringify(restored),
        encoding: 'utf8',
        env: {
          HOME: home,
          PI_CODING_AGENT_DIR: home,
          PATH: process.env['PATH'],
        },
      }),
    );
    expect(sdk.id).toBe(c.binding.nativeId);
    expect(sdk.leaf).toBe(entries.at(-1)?.['id']);
    expect(JSON.stringify(sdk.context)).toContain('planted fact violet');
    expect(JSON.stringify(sdk.context)).not.toContain('original detail');
    expect(
      journal()
        .read(c.binding)
        .events.map((e) => e.text),
    ).toEqual(['original detail', 'recent', 'Conversation compacted.']);
  },
);
unixOnly(
  'refuses invalid entries, foreign identity, damaged records, unsafe rights and closed roots',
  async () => {
    const c = chat();
    store.beginTurn(c.op);
    const e = message('a', null, 'hello');
    for (const raw of [
      { ...e, parentId: 'absent' },
      { ...e, type: 'unsupported' },
      { ...e, message: { role: 'assistant' } },
      { ...e, headers: { authorization: secret } },
      message('bad', null, 'x'.repeat(1024 * 1024)),
    ]) {
      await expect(store.append(c.op, raw)).rejects.toBeInstanceOf(
        PiHistoryError,
      );
    }
    await store.append(c.op, e);
    await expect(
      store.append(
        { ...c.op, processGeneration: 2 },
        message('next', 'a', 'stale'),
      ),
    ).rejects.toMatchObject({ reason: 'invalid-turn' });
    await expect(store.append(c.op, e)).rejects.toMatchObject({
      reason: 'invalid-entry',
    });
    await store.append(c.op, message('later', 'a', 'retain this record'));
    expect(statSync(dir).mode & 0o777).toBe(0o700);
    expect(statSync(c.path).mode & 0o777).toBe(0o600);
    for (const f of readdirSync(dir))
      expect(readFileSync(join(dir, f)).includes(secret)).toBe(false);
    store.close(c.op.nativeId);
    refused(
      () => store.restore({ ...c.resume, model: 'different' }),
      'mismatch',
    );
    refused(() => store.restore({ ...c.resume, runId: 'foreign' }), 'foreign');
    refused(
      () =>
        store.restore({
          ...c.resume,
          attach: {
            method: 'resume',
            onFailure: 'error',
            nativeSessionId: randomUUID(),
          },
        }),
      'missing',
    );
    refused(
      () =>
        store.restore({
          ...c.resume,
          source: { ...c.resume.source, connectionId: 'other' },
        }),
      'mismatch',
    );
    chmodSync(c.path, 0o644);
    refused(() => store.restore(c.resume), 'unsafe');
    chmodSync(c.path, 0o600);
    const bytes = readFileSync(c.path);
    writeFileSync(c.path, bytes.toString().replace('hello', 'hullo'));
    refused(() => store.restore(c.resume), 'corrupt');
    expect(readFileSync(c.path, 'utf8')).toBe(
      bytes.toString().replace('hello', 'hullo'),
    );
    expect(store.read(c.binding).warning).toBe('corrupt');
    expect(
      store.read(c.binding).events.some((event) => event.text === 'hullo'),
    ).toBe(false);
    writeFileSync(c.path, bytes);
    rmSync(c.binding.root, { recursive: true });
    refused(() => store.restore(c.resume), 'closed-root');
    expect(journal().read(c.binding).events.at(-1)?.kind).toBe('interrupted');
  },
);

type StoredEntry = Parameters<PiHistory['append']>[1];
function runSdk<T>(script: string, input: unknown): T {
  const preamble = `
    import {SessionManager} from '@earendil-works/pi-coding-agent';
    import {readFileSync} from 'node:fs';
    const input=JSON.parse(readFileSync(0,'utf8'));`;
  return JSON.parse(
    execFileSync(
      process.execPath,
      ['--input-type=module', '-e', preamble + script],
      {
        input: JSON.stringify(input),
        encoding: 'utf8',
        env: { HOME: home, PI_CODING_AGENT_DIR: home },
      },
    ),
  );
}

it('round-trips SDK thinking, tool errors, abort, compaction and deferred completion', async () => {
  const c = chat();
  const entries = runSdk<StoredEntry[]>(
    `
    const {runAgentLoop}=await import('@earendil-works/pi-agent-core');
    const {createFauxCore,fauxAssistantMessage,fauxToolCall,fauxThinking}=await import(new URL('./providers/faux.js',import.meta.resolve('@earendil-works/pi-ai')));
    const core=createFauxCore({api:'openai-completions',provider:'ptah-relay',models:[{id:input.model}]});
    const model=core.getModel();
    const m=SessionManager.inMemory(input.root,{id:input.nativeId});
    m.appendModelChange(model.provider, model.id);
    m.appendThinkingLevelChange('max');
    const ids=['functions.name:0','call|1','a+b=','💡'.repeat(64)];
    core.setResponses([
      fauxAssistantMessage([fauxThinking('planning'),...ids.map(id=>fauxToolCall('missing tool+1',{path:'one'},{id}))],{stopReason:'toolUse'}),
      fauxAssistantMessage('cut short',{stopReason:'length'}),
      fauxAssistantMessage('cancel me'),
      fauxAssistantMessage('later')
    ]);
    await runAgentLoop([{role:'user',timestamp:1,content:'inspect'}],
      {messages:[],tools:[]},{model,convertToLlm:messages=>messages,reasoning:'max'},
      event=>{if(event.type==='message_end')m.appendMessage(event.message)},undefined,core.stream);
    const stream=options=>core.stream(model,{messages:[]},options).result();
    m.appendMessage({role:'user',timestamp:2,content:'cancel'});
    const aborted=await stream({signal:AbortSignal.abort()});
    m.appendMessage(aborted);
    m.appendUsage('cache warm', model.provider, model.id, aborted.usage);
    m.appendSessionInfo('local chat');
    m.appendCustomEntry('custom data',{value:1});
    const target=m.appendCustomMessageEntry('custom notice','hello',true);
    m.appendLabelChange(target,'label');
    m.appendContextEdit(target,{content:'edited'});
    m.branchWithSummary(m.getLeafId(),'branch summary');
    m.appendCompaction('summary after cancellation',undefined,11.5,{readFiles:[],modifiedFiles:[]},false);
    m.appendMessage(await stream({deferred:true}));
    m.appendMessage({...aborted,stopReason:'stop',content:[{type:'text',text:'after compaction'}]});
    console.log(JSON.stringify(m.getEntries()));`,
    c.binding,
  );
  await expect(store.append(c.op, entries[0])).rejects.toMatchObject({
    reason: 'invalid-turn',
  });
  store.beginTurn(c.op);
  for (const e of entries) await store.append(c.op, e);
  store.endTurn(c.op, 'completed');
  store.close(c.op.nativeId);
  const replay = JSON.stringify(
    new PiHistory(dir, 'read-only').read(c.binding).stream,
  );
  expect(replay).toContain('Conversation compacted.');
  expect(replay).not.toContain('summary after cancellation');
  expect(replay).not.toContain('branch summary');
  expect(replay.indexOf('after compaction')).toBeGreaterThan(
    replay.indexOf('Conversation compacted.'),
  );
  const history = store.restore(c.resume);
  const branch = runSdk<StoredEntry[]>(
    `
    const m=SessionManager.inMemory(input[0].cwd,{id:input[0].id},input);
    console.log(JSON.stringify(m.getBranch()));`,
    history,
  );
  expect(branch.map((e) => e['id'])).toEqual(entries.map((e) => e['id']));
  expect(branch).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        message: expect.objectContaining({
          content: expect.arrayContaining([
            { type: 'thinking', thinking: 'planning' },
          ]),
        }),
      }),
      ...['length', 'aborted', 'deferred'].map((stopReason) =>
        expect.objectContaining({
          message: expect.objectContaining({ stopReason }),
        }),
      ),
      expect.objectContaining({
        type: 'compaction',
        summary: 'summary after cancellation',
      }),
    ]),
  );
  for (const toolCallId of [
    'functions.name:0',
    'call|1',
    'a+b=',
    '💡'.repeat(64),
  ])
    expect(branch).toContainEqual(
      expect.objectContaining({
        message: expect.objectContaining({
          role: 'toolResult',
          toolCallId,
          isError: true,
        }),
      }),
    );
  expect(branch.at(-1)?.['message']).not.toHaveProperty('deferred');
  expect(readFileSync(c.path, 'utf8')).not.toContain('deferred:');
});

it('rejects invalid call IDs and pending messages while preserving strict host IDs', async () => {
  const c = chat();
  refused(
    () => store.beginTurn({ ...c.op, turnId: 'turn|1' }),
    'invalid-entry',
  );
  store.beginTurn(c.op);
  refused(() => store.pending(c.op, 'a+b=', 'prompt'), 'invalid-entry');
  const e = message('a', null, '');
  const assistant = {
    role: 'assistant',
    timestamp: 1,
    provider: 'ptah-relay',
    api: 'openai-completions',
    model: c.binding.model,
    stopReason: 'toolUse',
    content: [],
    usage: null,
  };
  await expect(
    store.append(c.op, {
      ...e,
      message: { ...assistant, stopReason: 'pending' },
    }),
  ).rejects.toMatchObject({ reason: 'invalid-entry' });
  for (const id of [
    '',
    'x'.repeat(129),
    '💡'.repeat(65),
    'a\n',
    'a\u0000b',
    'a\u007f',
    '\u0085',
  ]) {
    const messages: StoredEntry[] = [
      {
        ...assistant,
        content: [{ type: 'toolCall', id, name: 'read', arguments: {} }],
      },
      {
        role: 'toolResult',
        timestamp: 2,
        toolCallId: id,
        toolName: 'read',
        content: [],
        isError: true,
      },
    ];
    for (const msg of messages)
      await expect(
        store.append(c.op, { ...e, message: msg }),
      ).rejects.toMatchObject({ reason: 'invalid-entry' });
  }
});

it('keeps odd SDK usage, normalizes unusable usage and still validates host counts', async () => {
  const c = chat();
  store.beginTurn(c.op);
  const usage = {
    input: 0.5,
    output: 2,
    cacheRead: 0,
    cacheWrite: 1,
    cacheWrite1h: 5,
    reasoning: 8,
    totalTokens: 1e20,
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
  };
  const assistant = {
    role: 'assistant',
    timestamp: 1,
    provider: 'ptah-relay',
    api: 'openai-completions',
    model: c.binding.model,
    stopReason: 'stop',
    content: [{ type: 'text', text: 'retain me' }],
  };
  await store.append(c.op, {
    ...message('a', null, ''),
    message: { ...assistant, usage },
  });
  await store.append(c.op, {
    ...message('b', 'a', ''),
    message: { ...assistant, usage: { ...usage, input: -1 } },
  });
  store.pending(c.op, 'receipt', 'prompt');
  refused(
    () =>
      store.settle(c.op, 'receipt', {
        input: 1,
        output: 1,
        cacheRead: 0,
        cacheWrite: 1,
        cacheWrite1h: 2,
      }),
    'invalid-entry',
  );
  store.endTurn(c.op, 'completed');
  store.close(c.op.nativeId);
  const history = store.restore(c.resume);
  expect(history[1]['message']).toEqual({ ...assistant, usage });
  expect(history[2]['message']).toMatchObject({
    ...assistant,
    usage: { input: 0, totalTokens: 0 },
  });
  expect(store.read(c.binding).receipts[0].state).toBe('unknown');
});

it.each(['aborted', 'error'] as const)(
  'continues the live SDK chain after %s and restores its entries and warning',
  async (reason) => {
    const c = chat();
    const sourceCode =
      'const headers = {Authorization: "example"}; cookie = "sample"; api_key=example; https://user@host/?key=example; -----BEGIN PRIVATE KEY----- example';
    const entries = runSdk<StoredEntry[]>(
      `
    const {createFauxCore,fauxAssistantMessage,fauxToolCall}=await import(new URL('./providers/faux.js',import.meta.resolve('@earendil-works/pi-ai')));
    const core=createFauxCore({api:'openai-completions',provider:'ptah-relay',models:[{id:input.model}]});
    const m=SessionManager.inMemory(input.root,{id:input.nativeId});
    const stream=async(options={})=>core.stream(core.getModel(),{messages:[]},options).result();
    m.appendMessage({role:'user',content:'inspect file',timestamp:1});
    const args={constructor:'valid',prototype:'also valid',headers:'examples',[input.secret]:'value',
      '__proto__-1':'original',['__proto__']:{example:'data'}};
    core.setResponses([fauxAssistantMessage([fauxToolCall('read',args,{id:'call1'}),fauxToolCall('read',{path:'second'},{id:'pending'})],{stopReason:'toolUse'})]);
    m.appendMessage(await stream());
    m.appendMessage({role:'toolResult',toolCallId:'call1',toolName:'read',content:[{type:'text',text:input.sourceCode+' '+input.secret}],isError:false,timestamp:2});
    core.setResponses([input.reason==='aborted'?fauxAssistantMessage('working'):()=>{throw Error('synthetic raw server error')}]);
    const stopped=await stream(input.reason==='aborted'?{signal:AbortSignal.abort()}:{});
    if(stopped.stopReason!==input.reason||!stopped.errorMessage)throw Error('SDK did not produce terminal error');
    stopped.diagnostics=[{type:'request',timestamp:3,error:{message:'synthetic raw diagnostic'}}];
    m.appendMessage(stopped);
    m.appendMessage({role:'user',content:'second turn',timestamp:4});
    console.log(JSON.stringify(m.getEntries()));`,
      { ...c.binding, reason, sourceCode, secret },
    );
    store.beginTurn(c.op);
    for (const e of entries.slice(0, -2)) await store.append(c.op, e);
    const terminalOp =
      reason === 'aborted' ? { ...c.op, signal: AbortSignal.abort() } : c.op;
    await store.append(terminalOp, entries[entries.length - 2]);
    store.endTurn(c.op, reason === 'aborted' ? 'interrupted' : 'failed');
    const next = { ...c.op, turnId: 'next' };
    store.beginTurn(next);
    await store.append(next, entries[entries.length - 1]);
    store.endTurn(next, 'completed');
    store.close(c.binding.nativeId);
    const disk = readFileSync(c.path, 'utf8');
    for (const privateText of [
      secret,
      'synthetic raw diagnostic',
      'synthetic raw server error',
      'Request was aborted',
    ])
      expect(disk).not.toContain(privateText);
    expect(disk).toContain('[redacted]');
    expect(
      store.read(c.binding).events.find((e) => e.kind === 'toolResult')?.text,
    ).toBe(sourceCode + ' [redacted]');
    const history = store.restore(c.resume);
    const projection = runSdk<{ branch: StoredEntry[]; context: string }>(
      `
    const m=SessionManager.inMemory(input[0].cwd,{id:input[0].id},input);
    console.log(JSON.stringify({branch:m.getBranch(),context:JSON.stringify(m.buildSessionContext())}));`,
      history,
    );
    expect(projection.branch).toEqual(history.slice(1));
    expect(projection.branch.slice(0, -1).map((e) => e['id'])).toEqual(
      entries.map((e) => e['id']),
    );
    expect(projection.context).toContain('Side effects may have happened');
    expect(projection.context).toContain('second turn');
    expect(projection.branch[1]).toMatchObject({
      message: {
        content: [
          {
            arguments: {
              constructor: 'valid',
              prototype: 'also valid',
              headers: 'examples',
              '[redacted]': 'value',
              '__proto__-1': 'original',
              '__proto__-2': { example: 'data' },
            },
          },
          { id: 'pending' },
        ],
      },
    });
    store.close(c.binding.nativeId);
    expect(store.restore(c.resume)).toEqual(history);
  },
);

it('refuses admission before another send when the turn reserve is exhausted', async () => {
  const c = chat();
  store.beginTurn(c.op);
  let parent: string | null = null;
  while (store.capacity(c.op).canBeginTurn) {
    const id = randomUUID();
    await store.append(c.op, message(id, parent, 'x'.repeat(800_000)));
    parent = id;
  }
  store.endTurn(c.op, 'completed');
  const before = statSync(c.path).size;
  const next = { ...c.op, turnId: 'another' };
  refused(() => store.beginTurn(next), 'limit');
  refused(() => store.pending(next, 'no-send', 'prompt'), 'invalid-turn');
  expect(statSync(c.path).size).toBe(before);
  const view = store.read(c.binding);
  expect(view.capacity.remainingBytes).toBeLessThan(
    view.capacity.turnReserveBytes,
  );
  expect(view.capacity.remainingRecords).toBeGreaterThan(0);
  expect(view.events.length).toBeGreaterThan(1);
});

it.each([
  [{ kind: 'revision', previous: 'stale', current: 'r2' }, 'mismatch'],
  [
    { kind: 'end', turn: 'absent', generation: 1, status: 'completed' },
    'invalid-turn',
  ],
] as const)('preserves a checksum-valid refused tail %j', (body, reason) => {
  const c = chat();
  store.close(c.op.nativeId);
  const header = readFileSync(c.path, 'utf8');
  const previous: string = JSON.parse(header).checksum;
  const checksum = createHash('sha256')
    .update(JSON.stringify([1, previous, body]))
    .digest('hex');
  const bytes = Buffer.from(
    header + JSON.stringify({ version: 1, previous, body, checksum }) + '\n',
  );
  writeFileSync(c.path, bytes);
  refused(() => store.restore(c.resume), reason);
  expect(readFileSync(c.path)).toEqual(bytes);
});

it('requires explicit approval of the exact model revision change', () => {
  const c = chat(),
    changed = journal('r2');
  store.close(c.binding.nativeId);
  refused(() => changed.restore(c.resume), 'model-revision-changed');
  refused(
    () =>
      changed.restore(c.resume, { previousRevision: 'r1', newRevision: 'r3' }),
    'model-revision-changed',
  );
  try {
    expect(
      changed.restore(c.resume, { previousRevision: 'r1', newRevision: 'r2' }),
    ).toHaveLength(1);
  } finally {
    changed.close(c.binding.nativeId);
  }
  expect(changed.read({ ...c.binding, modelRevision: 'r2' }).events).toEqual(
    [],
  );
});

describe('Pi branching and file rewind', () => {
  const anchor = { messageId: 'first-turn:user:entry/u1' };
  async function setup() {
    const c = chat();
    store.beginTurn(c.op);
    await store.append(c.op, message('u1', null, 'one'));
    return c;
  }
  it('binds live client ids to the exact user entry, including repeated text and attachments', async () => {
    const c = chat();
    store.beginTurn(c.op);
    await store.append(c.op, message('u1', null, 'fix this'), undefined, {
      clientMessageId: 'client-first',
    });
    store.endTurn(c.op, 'completed');
    const second = { ...c.op, turnId: 'second-turn' };
    store.beginTurn(second);
    await store.append(
      second,
      message('u2', 'u1', 'fix this\nfile:///tmp/a'),
      undefined,
      {
        clientMessageId: 'client-second',
      },
    );
    store.endTurn(second, 'completed');
    const third = { ...c.op, turnId: 'third-turn' };
    store.beginTurn(third);
    await store.append(
      third,
      message('u3', 'u2', 'review this\nfile:///tmp/b'),
      undefined,
      { clientMessageId: 'client-unique' },
    );
    store.endTurn(third, 'completed');
    const selected = { messageId: 'client-second', hint: { text: 'fix this' } };
    const fork = store.fork(c.binding, 'selected', selected);
    expect(store.read(fork).events.map((event) => event.id)).toEqual([
      'entry/u1',
      'entry/u2',
    ]);
    const unique = store.fork(c.binding, 'unique', {
      messageId: 'client-unique',
      hint: { text: 'review this' },
    });
    expect(store.read(unique).events.map((event) => event.id)).toEqual([
      'entry/u1',
      'entry/u2',
      'entry/u3',
    ]);
    refused(
      () =>
        store.rewind(
          c.binding,
          { messageId: 'unbound', hint: { text: 'fix this' } },
          false,
        ),
      'message-not-found',
    );
    refused(
      () =>
        store.fork(c.binding, 'unbound', {
          messageId: 'unbound',
          hint: { text: 'fix this' },
        }),
      'message-not-found',
    );
    refused(
      () =>
        store.fork(c.binding, 'unbound-unique', {
          messageId: 'unbound-unique',
          hint: { text: 'review this' },
        }),
      'message-not-found',
    );
  });
  it('replays peer labels after reload and on a fork', async () => {
    const c = chat();
    store.beginTurn(c.op);
    await store.append(
      c.op,
      message('peer', null, 'Please review'),
      undefined,
      {
        peerLabel: 'reviewer',
      },
    );
    store.endTurn(c.op, 'completed');
    const child = { ...c.op, turnId: 'child-turn' };
    store.beginTurn(child);
    await store.append(
      child,
      message('child', 'peer', 'Task complete'),
      undefined,
      {
        peerLabel: 'child agent',
      },
    );
    store.endTurn(child, 'completed');
    const reader = new PiHistory(dir, 'read-only');
    const labels = (binding: typeof c.binding) =>
      reader
        .read(binding)
        .stream.filter(
          (event) =>
            event.eventType === 'message_start' && 'inboundPeer' in event,
        )
        .map((event) =>
          'inboundPeer' in event ? event.inboundPeer : undefined,
        );
    expect(labels(c.binding)).toEqual([
      { label: 'reviewer' },
      { label: 'child agent' },
    ]);
    expect(labels(store.fork(c.binding, 'peer-fork'))).toEqual(
      labels(c.binding),
    );
  });
  it('copies the selected prefix and attaches with the same workspace without changing the source', async () => {
    const c = await setup();
    refused(() => store.fork(c.binding, 'busy'), 'busy');
    await store.append(c.op, message('u2', 'u1', 'two'));
    store.endTurn(c.op, 'completed');
    const bytes = readFileSync(c.path);
    const fork = store.fork(c.binding, 'branch', anchor);
    expect(fork.nativeId).not.toBe(c.binding.nativeId);
    expect(store.read(fork).events.map((e) => e.id)).toEqual(['entry/u1']);
    const full = store.fork(c.binding, 'full');
    expect(store.read(full).events).toEqual(store.read(c.binding).events);
    expect(readFileSync(c.path)).toEqual(bytes);
    const attached = new PiHistory(dir, {
      workspaceId: () => fork.workspace,
      modelRevision: () => fork.modelRevision,
      redactText: (s) => s,
    });
    const request = {
      ...c.resume,
      runId: fork.session,
      attach: {
        ...c.resume.attach,
        nativeSessionId: fork.nativeId,
        method: 'resume' as const,
        onFailure: 'error' as const,
      },
    };
    try {
      attached.restore(request);
      const next = {
        ...c.op,
        request,
        nativeId: fork.nativeId,
        turnId: 'continued',
      };
      attached.beginTurn(next);
      await attached.append(next, message('u3', 'u1', 'three'));
      attached.endTurn(next, 'completed');
    } finally {
      attached.close(fork.nativeId);
    }
    expect(store.read(fork).events.map((e) => e.id)).toEqual([
      'entry/u1',
      'entry/u3',
    ]);
  });
  it('rejects unknown messages, aborted approvals and truncated journals', async () => {
    const c = await setup();
    expect(() =>
      store.checkpoint(
        { ...c.op, signal: AbortSignal.abort() },
        {
          tool: 'write',
          target: join(c.binding.root, 'aborted'),
          original: null,
          after: 'new',
        },
      ),
    ).toThrow();
    store.endTurn(c.op, 'completed');
    refused(
      () => store.fork(c.binding, 'bad', { messageId: 'missing' }),
      'message-not-found',
    );
    store.close(c.binding.nativeId);
    writeFileSync(c.path, '{', { flag: 'a' });
    refused(() => store.fork(c.binding, 'bad'), 'corrupt');
    refused(() => store.rewind(c.binding, anchor, true), 'corrupt');
  });
  it('never saves or restores a protected preimage', async () => {
    const c = await setup();
    const target = join(c.binding.root, 'protected');
    store.checkpoint(c.op, {
      tool: 'edit',
      target,
      original: secret,
      after: 'public',
    });
    writeFileSync(target, 'public');
    store.endTurn(c.op, 'completed');
    expect(readFileSync(c.path + '.checkpoints', 'utf8')).not.toContain(secret);
    const result = store.rewind(c.binding, anchor, false);
    expect(result.error).toContain('protected values');
    expect(result.error).toContain(target);
    expect(readFileSync(target, 'utf8')).toBe('public');
  });
  it('previews, checks every preimage, restores exact bytes and removes creations and private checkpoints', async () => {
    const c = await setup();
    const target = join(c.binding.root, 'existing');
    const created = join(c.binding.root, 'created');
    const original = '\uFEFFbefore\r\n';
    writeFileSync(target, original);
    store.checkpoint(c.op, {
      tool: 'edit',
      target,
      original,
      after: 'middle\n',
    });
    writeFileSync(target, '\uFEFFmiddle\r\n');
    store.checkpoint(c.op, {
      tool: 'write',
      target,
      original: readFileSync(target, 'utf8'),
      after: 'last',
    });
    writeFileSync(target, 'last');
    store.checkpoint(c.op, {
      tool: 'write',
      target: created,
      original: null,
      after: 'new',
    });
    writeFileSync(created, 'new');
    store.endTurn(c.op, 'completed');
    store.close(c.binding.nativeId);
    const path = c.path + '.checkpoints';
    if (process.platform !== 'win32')
      expect(statSync(path).mode & 0o777).toBe(0o600);
    expect(store.rewind(c.binding, anchor, true)).toMatchObject({
      canRewind: true,
      filesChanged: [target, created],
      error: expect.stringMatching(/shell commands and other tools/),
    });
    expect(readFileSync(target, 'utf8')).toBe('last');
    writeFileSync(created, 'other');
    expect(store.rewind(c.binding, anchor, false)).toMatchObject({
      canRewind: false,
      error: expect.stringContaining(created),
    });
    expect(readFileSync(target, 'utf8')).toBe('last');
    writeFileSync(created, 'new');
    expect(store.rewind(c.binding, anchor, false).canRewind).toBe(true);
    expect(readFileSync(target, 'utf8')).toBe(original);
    expect(readdirSync(c.binding.root)).not.toContain('created');
    store.delete(c.binding);
    expect(() => statSync(path)).toThrow();
  });
  it('keeps only checkpoints before the chosen user row in a fork', async () => {
    const c = await setup();
    const target = join(c.binding.root, 'file');
    store.checkpoint(c.op, {
      tool: 'write',
      target,
      original: null,
      after: 'first',
    });
    writeFileSync(target, 'first');
    store.endTurn(c.op, 'completed');
    const next = { ...c.op, turnId: 'second-turn' };
    store.beginTurn(next);
    await store.append(next, message('u2', 'u1', 'two'));
    store.checkpoint(next, {
      tool: 'write',
      target,
      original: 'first',
      after: 'second',
    });
    writeFileSync(target, 'second');
    store.endTurn(next, 'completed');
    const second = { messageId: 'entry/u2' };
    const fork = store.fork(c.binding, 'branch', second);
    expect(store.rewind(fork, second, true).canRewind).toBe(false);
    expect(store.rewind(c.binding, second, false).canRewind).toBe(true);
    expect(readFileSync(target, 'utf8')).toBe('first');
    expect(store.rewind(fork, anchor, true).filesChanged).toEqual([target]);
  });

  unixOnly(
    'refuses a symlink replacement even when the content matches',
    async () => {
      const c = await setup();
      const target = join(c.binding.root, 'file');
      const outside = join(home, 'external');
      store.checkpoint(c.op, {
        tool: 'write',
        target,
        original: 'before',
        after: 'after',
      });
      store.endTurn(c.op, 'completed');
      writeFileSync(outside, 'after');
      symlinkSync(outside, target);
      expect(store.rewind(c.binding, anchor, false).canRewind).toBe(false);
      expect(readFileSync(outside, 'utf8')).toBe('after');
    },
  );

  it('refuses paths outside the journal workspace', async () => {
    const c = await setup();
    const target = join(home, 'outside');
    writeFileSync(target, 'new');
    store.checkpoint(c.op, {
      tool: 'write',
      target,
      original: null,
      after: 'new',
    });
    store.endTurn(c.op, 'completed');
    expect(store.rewind(c.binding, anchor, false).canRewind).toBe(false);
    expect(readFileSync(target, 'utf8')).toBe('new');
  });
});

it('branches a closed chat despite an unavailable sibling root and rolls back changed destinations', () => {
  const hash = (text: string) =>
    createHash('sha256').update(text).digest('hex');
  const protocol = 'openai-completions' as const;
  store = new PiHistory(dir, {
    workspaceId: (r) => hash(r.policy.cwd),
    modelRevision: () => hash(JSON.stringify([protocol, 8192, 1024, 1])),
    redactText: (s) => s,
  });
  const { binding } = chat();
  store.close(binding.nativeId);
  const source = {
    session: binding.session,
    nativeId: binding.nativeId,
    workspacePath: binding.root,
  };
  const choice = {
    model: binding.model,
    connectionId: binding.connection,
    promptProfile: 'small',
  };
  const saved = { owner: binding.session, choice };
  const write = jest.fn();
  let endpointRevision = 1;
  const copyChoice = createPiChoiceCopier({
    disk: {
      read: (name) => (name === source.nativeId ? saved : undefined),
      write,
    },
    filename: (id) => id,
    ownerId: ({ runId }) => runId,
    savedChat: { parse: () => saved },
    resolve: () => ({
      binding: {
        ...choice,
        sourceId: 'unsloth-local',
        protocol,
        contextWindow: 8192,
        maxOutput: 1024,
        endpointRevision,
        keyRevision: 17,
        consentRevision: 23,
      },
    }),
  });
  const forget = jest.fn();
  const branches = createPiBranches(() => ({
    historyDirectory: dir,
    roots: [join(dir, 'unavailable-root'), binding.root],
    busy: false,
    redactText: (s) => s,
    copyChoice,
    forget,
  }));
  const fork = branches.fork(source, 'branch');
  expect(write).toHaveBeenCalledWith(fork.nativeId, {
    version: 1,
    owner: 'branch',
    choice,
  });
  fork.discard();
  expect(forget).toHaveBeenCalledWith(fork.nativeId);
  endpointRevision++;
  refused(() => branches.fork(source, 'mismatch'), 'mismatch');
  expect(write).toHaveBeenCalledTimes(1);
  expect(readdirSync(dir).filter((file) => file.endsWith('.jsonl'))).toEqual([
    binding.nativeId + '.jsonl',
  ]);
});

it('removes a bound journal after its workspace disappears, including a retry', () => {
  store = new PiHistory(dir, {
    workspaceId: (r) => createHash('sha256').update(r.policy.cwd).digest('hex'),
    modelRevision: () => 'r1',
    redactText: (s) => s,
  });
  const { binding, path } = chat();
  store.close(binding.nativeId);
  rmSync(binding.root, { recursive: true });
  const branches = createPiBranches(() => ({
    historyDirectory: dir,
    roots: [binding.root],
    busy: false,
    redactText: (s) => s,
    copyChoice: jest.fn(),
    forget: jest.fn(),
  }));
  const owner = {
    session: binding.session,
    nativeId: binding.nativeId,
    workspacePath: binding.root,
  };
  // Another chat cannot delete it, also when it names the same folder.
  refused(() => branches.remove({ ...owner, session: 'other' }), 'foreign');
  expect(statSync(path).isFile()).toBe(true);
  refused(
    () => branches.remove({ ...owner, session: 'other' }, true),
    'foreign',
  );
  branches.remove(owner, true);
  expect(statSync(path).isFile()).toBe(true);
  branches.remove(owner);
  expect(() => statSync(path)).toThrow(
    expect.objectContaining({ code: 'ENOENT' }),
  );
  branches.remove(owner);
});

unixOnly('removes a journal whose workspace was opened through a link', () => {
  store = new PiHistory(dir, {
    workspaceId: (r) => createHash('sha256').update(r.policy.cwd).digest('hex'),
    modelRevision: () => 'r1',
    redactText: (s) => s,
  });
  const { binding, path } = chat();
  store.close(binding.nativeId);
  const link = join(home, 'linked-workspace');
  symlinkSync(binding.root, link);
  createPiBranches(() => ({
    historyDirectory: dir,
    roots: [link],
    busy: false,
    redactText: (s) => s,
    copyChoice: jest.fn(),
    forget: jest.fn(),
  })).remove({
    session: binding.session,
    nativeId: binding.nativeId,
    workspacePath: link,
  });
  expect(() => statSync(path)).toThrow(
    expect.objectContaining({ code: 'ENOENT' }),
  );
});

it('finishes a deletion that stopped after the journal was removed', () => {
  const { binding, path } = chat();
  store.close(binding.nativeId);
  const index = join(
    dir,
    'chat-' + createHash('sha256').update(binding.session).digest('hex'),
  );
  // The second name of the file belongs to somebody else: not this deletion.
  const copy = join(home, 'other-name');
  linkSync(path, copy);
  rmSync(path);
  refused(() => store.delete(binding), 'foreign');
  rmSync(copy);
  store.delete(binding);
  expect(existsSync(index)).toBe(false);
  refused(() => store.delete(binding), 'missing');
});

it('deletes the journal of a chat whose folder has another path now', () => {
  const { binding, path } = chat();
  store.close(binding.nativeId);
  const { session, nativeId } = binding;
  store.delete({ session, nativeId, root: '/gone', workspace: 'other' });
  expect(existsSync(path)).toBe(false);
});

unixOnly('refuses a dangling journal symlink during deletion', () => {
  const { binding, path } = chat();
  store.close(binding.nativeId);
  rmSync(path);
  symlinkSync(join(home, 'missing'), path);
  refused(() => store.delete(binding), 'unsafe');
});

it.each(['a damaged first record', 'an oversized file'])(
  'deletes a proved journal and checkpoints with %s',
  (damage) => {
    const { binding, path } = chat();
    const index = join(
      dir,
      'chat-' + createHash('sha256').update(binding.session).digest('hex'),
    );
    const checkpoints = path + '.checkpoints';
    writeFileSync(checkpoints, 'private checkpoint', { mode: 0o600 });
    if (damage === 'an oversized file')
      truncateSync(path, 16 * 1024 * 1024 + 1);
    else writeFileSync(path, 'broken header\n');
    refused(() => journal().delete(binding), 'busy');
    store.close(binding.nativeId);
    const foreign = chat('foreign');
    store.close(foreign.binding.nativeId);
    refused(
      () => store.delete({ ...binding, session: foreign.binding.session }),
      'foreign',
    );
    expect(readFileSync(checkpoints, 'utf8')).toBe('private checkpoint');
    store.delete(binding);
    for (const item of [path, checkpoints, index]) {
      expect(() => statSync(item)).toThrow(
        expect.objectContaining({ code: 'ENOENT' }),
      );
    }
    expect(statSync(foreign.path).isFile()).toBe(true);
  },
);

unixOnly(
  'refuses a symlink owner index even when it points at the damaged journal',
  () => {
    const { binding, path } = chat();
    store.close(binding.nativeId);
    const index = join(
      dir,
      'chat-' + createHash('sha256').update(binding.session).digest('hex'),
    );
    rmSync(index);
    symlinkSync(path, index);
    writeFileSync(path, 'broken header\n');
    refused(() => store.delete(binding), 'foreign');
    expect(readFileSync(path, 'utf8')).toBe('broken header\n');
  },
);
