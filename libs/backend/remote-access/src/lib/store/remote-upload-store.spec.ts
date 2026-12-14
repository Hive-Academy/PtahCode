import { randomUUID } from 'node:crypto';
import {
  mkdir,
  mkdtemp,
  readFile,
  rename,
  rm,
  stat,
  symlink,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import {
  SessionId,
  type AgentMessageEnvelopeState,
  type QueuedFollowUpState,
  type SessionTurnPhase,
  type TurnStateEvent,
} from '@ptah-extension/shared';
import type { Clock } from '../ports';
import {
  RemoteUploadStore,
  UPLOAD_LIMITS,
  UploadPathRefused,
  type ClaimAdmission,
  type UploadFiles,
  type UploadLimits,
} from './remote-upload-store';

const MiB = 1024 * 1024;
const ROOT = join('/data', 'remote-access', 'uploads');
// Same projection as remote-redactions.ts (Batch 9).
const PROJECTION =
  /(?:^|[\\/])uploads[\\/][A-Za-z0-9_-]+[\\/]([0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12})(?:\.[A-Za-z0-9]+)?$/i;

const clock: Clock = {
  now: () => Date.now(),
  setTimeout: (cb, ms) => setTimeout(cb, ms),
  clearTimeout: (t) => clearTimeout(t),
  setInterval: (cb, ms) => setInterval(cb, ms),
  clearInterval: (t) => clearInterval(t),
};

let files: { removeFile: jest.Mock; removeTree: jest.Mock } & UploadFiles;
let log: { event: jest.Mock };
let store: RemoteUploadStore;
let device: string;
let other: string;

function open(limits?: Partial<UploadLimits>) {
  return new RemoteUploadStore('/data', clock, log, { files, limits });
}

beforeEach(() => {
  jest.useFakeTimers({ now: 1_000_000 });
  files = {
    removeFile: jest.fn(async () => undefined),
    removeTree: jest.fn(async () => undefined),
  };
  log = { event: jest.fn() };
  store = open();
  device = store.deviceRef('device-a');
  other = store.deviceRef('device-b');
});
afterEach(() => {
  store.stop();
  jest.useRealTimers();
});

/** Reserves and publishes one upload of `size` bytes. */
function upload(kind: 'image' | 'file', size = 100, ref = device) {
  const reserved = store.reserve(ref, {
    kind,
    contentLength: size,
    ext: kind === 'image' ? 'png' : 'txt',
  });
  if (!reserved.ok) throw Error('reserve refused: ' + reserved.reason);
  const published = store.publish(reserved.uploadId, {
    size,
    ...(kind === 'image' ? { mediaType: 'image/png' } : {}),
  });
  if (!published.ok) throw Error('publish refused: ' + published.reason);
  return { id: reserved.uploadId, path: reserved.path };
}

function claim(fileIds: string[], imageIds: string[] = [], ref = device) {
  const result = store.claimMessage(ref, { files: fileIds, images: imageIds });
  if (!result.ok) throw Error('claim refused: ' + result.reason);
  return result.claimId;
}

const S = SessionId.create();
const TAB = 'tab-1';
const continueB: ClaimAdmission = {
  method: 'chat:continue',
  tabId: TAB,
  sessionId: S,
  clientMessageId: 'msg-B',
};
const START_ID = randomUUID();
const startB: ClaimAdmission = {
  method: 'chat:start',
  tabId: TAB,
  clientMessageId: START_ID,
};
const laneB: ClaimAdmission = { method: 'agent:sendMessage' };
const ENVELOPE = randomUUID();

function turn(
  phase: SessionTurnPhase,
  extra: Partial<TurnStateEvent> = {},
): TurnStateEvent {
  return {
    id: 'evt-' + Date.now(),
    eventType: 'turn_state',
    messageId: 'turn-state-' + S,
    sessionId: S,
    timestamp: Date.now(),
    phase,
    revision: 1,
    backgroundTasks: [],
    sessionCrons: [],
    terminalReason: null,
    ...extra,
  };
}
function observe(event: TurnStateEvent, sessionId: string | undefined = S) {
  store.observeTurnState({ tabId: TAB, sessionId, event });
}
function queue(state: QueuedFollowUpState, clientMessageId = 'msg-B') {
  store.observeQueueState({ sessionId: S, clientMessageId, state });
}
function removals(path: string) {
  return files.removeFile.mock.calls.filter(([p]) => p === path).length;
}

/** A chat:continue message B holding one file upload. */
function admittedB(admission: ClaimAdmission = continueB) {
  const file = upload('file', 1000);
  const claimId = claim([file.id]);
  expect(store.admit(claimId, admission)).toBe(true);
  return { claimId, path: file.path };
}
function expectKept(b: { claimId: string; path: string }) {
  expect(store.claimSnapshot(b.claimId)).toBeDefined();
  expect(removals(b.path)).toBe(0);
  expect(store.usage(device)).toEqual({ files: 1, bytes: 1000 });
}
/** Released, quota freed once and file deleted once; later triggers are no-ops. */
function expectReleasedOnce(b: { claimId: string; path: string }) {
  expect(store.claimSnapshot(b.claimId)).toBeUndefined();
  expect(store.usage(device)).toEqual({ files: 0, bytes: 0 });
  expect(removals(b.path)).toBe(1);
  store.observeDispatch(b.claimId, { kind: 'failed' });
  store.observeDispatch(b.claimId, { kind: 'replied', settled: true });
  store.releaseClaim(b.claimId);
  observe(turn('idle', { consumedClientMessageId: 'msg-B' }));
  queue('withdrawn');
  store.observeTurnFailed({ sessionId: S, timestamp: Date.now() + 1 });
  expect(removals(b.path)).toBe(1);
  expect(store.usage(device)).toEqual({ files: 0, bytes: 0 });
}

describe('reservation (P2-D23)', () => {
  it('reserves the slot and min(Content-Length, kind limit) synchronously, before any byte', () => {
    const reserved = store.reserve(device, {
      kind: 'file',
      contentLength: 3 * MiB,
    });
    expect(reserved).toMatchObject({ ok: true, reservedBytes: 3 * MiB });
    expect(store.usage(device)).toEqual({ files: 1, bytes: 3 * MiB });
    expect(store.reserve(device, { kind: 'image' })).toMatchObject({
      ok: true,
      reservedBytes: UPLOAD_LIMITS.imageBytes,
    });
    expect(store.usage(device)).toEqual({
      files: 2,
      bytes: 3 * MiB + UPLOAD_LIMITS.imageBytes,
    });
  });

  it('names the file uploads/<deviceRef>/<uuid>[.<ext>] under the uploads root', () => {
    const withExt = store.reserve(device, { kind: 'file', ext: 'md' });
    const bare = store.reserve(device, { kind: 'file', contentLength: 1 });
    if (!withExt.ok || !bare.ok) throw Error('refused');
    expect(withExt.dir).toBe(join(ROOT, device));
    expect(withExt.path).toBe(join(ROOT, device, withExt.uploadId + '.md'));
    expect(bare.path).toBe(join(ROOT, device, bare.uploadId));
    expect(PROJECTION.exec(withExt.path)?.[1]).toBe(withExt.uploadId);
    expect(PROJECTION.exec(bare.path)?.[1]).toBe(bare.uploadId);
    expect(device).not.toContain('device-a');
  });

  it('refuses invalid input, an oversized Content-Length and a full quota with nothing changed', () => {
    expect(store.reserve('device-a', { kind: 'file' })).toEqual({
      ok: false,
      reason: 'invalid',
    });
    expect(store.reserve(device, { kind: 'file', ext: '../x' })).toEqual({
      ok: false,
      reason: 'invalid',
    });
    expect(store.reserve(device, { kind: 'file', contentLength: -1 })).toEqual({
      ok: false,
      reason: 'invalid',
    });
    expect(
      store.reserve(device, {
        kind: 'image',
        contentLength: UPLOAD_LIMITS.imageBytes + 1,
      }),
    ).toEqual({ ok: false, reason: 'too-large' });
    for (let i = 0; i < 10; i++)
      expect(store.reserve(device, { kind: 'file', contentLength: 1 }).ok).toBe(
        true,
      );
    expect(store.reserve(device, { kind: 'file', contentLength: 1 })).toEqual({
      ok: false,
      reason: 'quota',
    });
    expect(store.usage(device)).toEqual({ files: 10, bytes: 10 });
    expect(store.reserve(other, { kind: 'file', contentLength: 1 }).ok).toBe(
      true,
    );
  });

  it('lets only one of two concurrent uploads that together exceed the byte quota reserve', () => {
    expect(store.reserve(device, { kind: 'file' }).ok).toBe(true);
    expect(
      store.reserve(device, { kind: 'file', contentLength: 20 * MiB }).ok,
    ).toBe(true);
    expect(
      store.reserve(device, { kind: 'file', contentLength: 5 * MiB + 1 }),
    ).toEqual({ ok: false, reason: 'quota' });
    expect(store.usage(device)).toEqual({ files: 2, bytes: 45 * MiB });
  });

  it('grows the reservation while streaming, or stops the read at the kind limit or quota', () => {
    const small = store.reserve(device, { kind: 'file', contentLength: 10 });
    const big = store.reserve(device, {
      kind: 'file',
      contentLength: 24 * MiB,
    });
    if (!small.ok || !big.ok) throw Error('refused');
    expect(store.extend(small.uploadId, 5)).toEqual({ ok: true });
    expect(store.usage(device).bytes).toBe(24 * MiB + 10);
    expect(store.extend(small.uploadId, 20 * MiB)).toEqual({ ok: true });
    expect(store.usage(device).bytes).toBe(44 * MiB);
    expect(store.extend(small.uploadId, 25 * MiB + 1)).toEqual({
      ok: false,
      reason: 'too-large',
    });
    expect(store.extend(small.uploadId, 25 * MiB)).toEqual({ ok: true });
    expect(store.extend(big.uploadId, 25 * MiB + 1)).toEqual({
      ok: false,
      reason: 'too-large',
    });
    expect(
      store.reserve(device, { kind: 'file', contentLength: 1 * MiB + 1 }),
    ).toEqual({ ok: false, reason: 'quota' });
    expect(store.usage(device).bytes).toBe(49 * MiB);
  });

  it('refuses growth past the device quota', () => {
    const first = store.reserve(device, {
      kind: 'file',
      contentLength: 25 * MiB,
    });
    const second = store.reserve(device, {
      kind: 'file',
      contentLength: 20 * MiB,
    });
    if (!first.ok || !second.ok) throw Error('refused');
    expect(store.extend(second.uploadId, 25 * MiB)).toEqual({ ok: true });
    const third = store.reserve(device, { kind: 'file', contentLength: 0 });
    if (!third.ok) throw Error('refused');
    expect(store.extend(third.uploadId, 1)).toEqual({
      ok: false,
      reason: 'quota',
    });
  });

  it('publish shrinks the reservation to the actual size and records the image media type', () => {
    const reserved = store.reserve(device, { kind: 'image' });
    if (!reserved.ok) throw Error('refused');
    expect(store.publish(reserved.uploadId, { size: 10 })).toEqual({
      ok: false,
      reason: 'invalid',
    });
    expect(
      store.publish(reserved.uploadId, { size: 1234, mediaType: 'image/png' }),
    ).toEqual({
      ok: true,
      upload: {
        uploadId: reserved.uploadId,
        kind: 'image',
        size: 1234,
        mediaType: 'image/png',
      },
    });
    expect(store.usage(device)).toEqual({ files: 1, bytes: 1234 });
    expect(
      store.publish(reserved.uploadId, { size: 1, mediaType: 'image/png' }),
    ).toEqual({ ok: false, reason: 'gone' });
  });

  it('abort releases the reservation and removes the partial file once', () => {
    const reserved = store.reserve(device, { kind: 'file', contentLength: 50 });
    if (!reserved.ok) throw Error('refused');
    store.abort(reserved.uploadId, { fileCreated: true });
    store.abort(reserved.uploadId, { fileCreated: true });
    expect(store.usage(device)).toEqual({ files: 0, bytes: 0 });
    expect(removals(reserved.path)).toBe(1);
    expect(store.publish(reserved.uploadId, { size: 50 })).toEqual({
      ok: false,
      reason: 'gone',
    });
  });

  it('abort of a file this request never created frees the slot and leaves the path alone', () => {
    const reserved = store.reserve(device, { kind: 'file', contentLength: 50 });
    if (!reserved.ok) throw Error('refused');
    store.abort(reserved.uploadId, { fileCreated: false });
    expect(store.usage(device)).toEqual({ files: 0, bytes: 0 });
    expect(removals(reserved.path)).toBe(0);
    expect(store.publish(reserved.uploadId, { size: 50 })).toEqual({
      ok: false,
      reason: 'gone',
    });
  });
});

describe('revoke generation', () => {
  it('never publishes an upload that was in flight when the device was revoked', async () => {
    const reserved = store.reserve(device, { kind: 'file', contentLength: 50 });
    if (!reserved.ok) throw Error('refused');
    await store.revokeDevice(device);
    expect(files.removeTree).toHaveBeenCalledTimes(1);
    expect(files.removeTree).toHaveBeenCalledWith(join(ROOT, device));
    expect(store.usage(device)).toEqual({ files: 0, bytes: 0 });
    expect(store.extend(reserved.uploadId, 60)).toEqual({
      ok: false,
      reason: 'revoked',
    });
    expect(store.publish(reserved.uploadId, { size: 50 })).toEqual({
      ok: false,
      reason: 'revoked',
    });
    // The refused publish changed nothing: still refused, still not claimable.
    expect(store.publish(reserved.uploadId, { size: 50 })).toEqual({
      ok: false,
      reason: 'revoked',
    });
    expect(
      store.claimMessage(device, { files: [reserved.uploadId], images: [] }),
    ).toEqual({ ok: false, reason: 'missing' });
    expect(store.usage(device)).toEqual({ files: 0, bytes: 0 });
    store.abort(reserved.uploadId, { fileCreated: true });
    expect(removals(reserved.path)).toBe(1);
    expect(files.removeTree).toHaveBeenCalledTimes(1);
  });

  it('releases pending and claimed uploads of the device only, deleting its directory once', async () => {
    const mine = upload('file');
    const claimed = upload('image');
    const theirs = upload('file', 100, other);
    const claimId = claim([], [claimed.id]);
    await store.revokeDevice(device);
    expect(store.usage(device)).toEqual({ files: 0, bytes: 0 });
    expect(store.usage(other)).toEqual({ files: 1, bytes: 100 });
    expect(store.claimSnapshot(claimId)).toBeUndefined();
    store.releaseClaim(claimId);
    expect(removals(mine.path) + removals(claimed.path)).toBe(0);
    expect(
      store.claimMessage(other, { files: [theirs.id], images: [] }).ok,
    ).toBe(true);
    // A new upload after the revoke runs on the new generation.
    expect(upload('file').id).toBeDefined();
  });

  it('revokeAll bumps every known device and deletes each directory', async () => {
    const a = store.reserve(device, { kind: 'file', contentLength: 1 });
    const b = store.reserve(other, { kind: 'file', contentLength: 1 });
    if (!a.ok || !b.ok) throw Error('refused');
    await store.revokeAll();
    expect(store.publish(a.uploadId, { size: 1 })).toEqual({
      ok: false,
      reason: 'revoked',
    });
    expect(store.publish(b.uploadId, { size: 1 })).toEqual({
      ok: false,
      reason: 'revoked',
    });
    expect(files.removeTree.mock.calls.map(([p]) => p).sort()).toEqual(
      [join(ROOT, device), join(ROOT, other)].sort(),
    );
  });
});

describe('claimMessage (P2-D23)', () => {
  function expectAllPending(ids: { files: string[]; images: string[] }) {
    const result = store.claimMessage(device, ids);
    expect(result.ok).toBe(true);
  }

  it('claims the whole set under one claim id and returns host paths', () => {
    const file = upload('file', 300);
    const image = upload('image', 200);
    const result = store.claimMessage(device, {
      files: [file.id],
      images: [image.id],
    });
    if (!result.ok) throw Error(result.reason);
    expect(result.files).toEqual([
      { uploadId: file.id, path: file.path, size: 300 },
    ]);
    expect(result.images).toEqual([
      {
        uploadId: image.id,
        path: image.path,
        size: 200,
        mediaType: 'image/png',
      },
    ]);
    expect(store.claimSnapshot(result.claimId)?.uploadIds.sort()).toEqual(
      [file.id, image.id].sort(),
    );
  });

  it('refuses a foreign id (ownership) and changes nothing', () => {
    const mine = upload('file');
    const theirs = upload('file', 100, other);
    expect(
      store.claimMessage(device, { files: [mine.id, theirs.id], images: [] }),
    ).toEqual({ ok: false, reason: 'foreign' });
    expectAllPending({ files: [mine.id], images: [] });
    expect(
      store.claimMessage(other, { files: [theirs.id], images: [] }).ok,
    ).toBe(true);
  });

  it.each([
    ['duplicate ids', 'duplicate'],
    ['a missing id', 'missing'],
    ['a wrong kind', 'wrong-kind'],
    ['an empty set', 'empty'],
  ] as const)('refuses %s and changes nothing', (_case, reason) => {
    const file = upload('file');
    const image = upload('image');
    const refs = {
      duplicate: { files: [file.id], images: [image.id, image.id] },
      missing: { files: [file.id, randomUUID()], images: [image.id] },
      'wrong-kind': { files: [file.id, image.id], images: [] },
      empty: { files: [], images: [] },
    }[reason];
    expect(store.claimMessage(device, refs)).toEqual({ ok: false, reason });
    expectAllPending({ files: [file.id], images: [image.id] });
  });

  it('refuses 11 refs and changes nothing', () => {
    store = open({ deviceFiles: 20 });
    device = store.deviceRef('device-a');
    const fresh = Array.from({ length: 11 }, () => upload('image', 1).id);
    expect(store.claimMessage(device, { files: [], images: fresh })).toEqual({
      ok: false,
      reason: 'too-many',
    });
    expectAllPending({ files: [], images: fresh.slice(0, 10) });
  });

  it('refuses 50 MiB + 1 across both arrays and changes nothing', () => {
    store = open({ deviceBytes: 200 * MiB, deviceFiles: 20 });
    device = store.deviceRef('device-a');
    const f1 = upload('file', 25 * MiB);
    const f2 = upload('file', 20 * MiB);
    const im = upload('image', 5 * MiB);
    const extra = upload('image', 1);
    expect(
      store.claimMessage(device, {
        files: [f1.id, f2.id],
        images: [im.id, extra.id],
      }),
    ).toEqual({ ok: false, reason: 'too-large' });
    expectAllPending({ files: [f1.id, f2.id], images: [im.id] });
  });

  it('refuses an upload that is still writing or already claimed', () => {
    const writing = store.reserve(device, { kind: 'file', contentLength: 1 });
    if (!writing.ok) throw Error('refused');
    expect(
      store.claimMessage(device, { files: [writing.uploadId], images: [] }),
    ).toEqual({ ok: false, reason: 'not-pending' });
  });

  it('lets exactly one of two overlapping claims succeed, holding its full set', () => {
    const u1 = upload('file');
    const u2 = upload('file');
    const u3 = upload('image');
    const first = store.claimMessage(device, {
      files: [u1.id, u2.id],
      images: [],
    });
    const second = store.claimMessage(device, {
      files: [u2.id],
      images: [u3.id],
    });
    expect(first.ok).toBe(true);
    expect(second).toEqual({ ok: false, reason: 'not-pending' });
    if (!first.ok) throw Error('refused');
    expect(store.claimSnapshot(first.claimId)?.uploadIds.sort()).toEqual(
      [u1.id, u2.id].sort(),
    );
    expectAllPending({ files: [], images: [u3.id] });
  });

  it('releases image files once read and keeps the file refs with the message', () => {
    const file = upload('file', 300);
    const image = upload('image', 200);
    const claimId = claim([file.id], [image.id]);
    store.releaseImages(claimId);
    expect(removals(image.path)).toBe(1);
    expect(removals(file.path)).toBe(0);
    expect(store.usage(device)).toEqual({ files: 1, bytes: 300 });
    expect(store.claimSnapshot(claimId)?.uploadIds).toEqual([file.id]);
    const imagesOnly = claim([], [upload('image').id]);
    store.releaseImages(imagesOnly);
    expect(store.claimSnapshot(imagesOnly)).toBeUndefined();
  });

  it('a read failure releases the whole claim once', () => {
    const file = upload('file', 300);
    const image = upload('image', 200);
    const claimId = claim([file.id], [image.id]);
    store.releaseClaim(claimId);
    store.releaseClaim(claimId);
    expect(removals(file.path)).toBe(1);
    expect(removals(image.path)).toBe(1);
    expect(store.usage(device)).toEqual({ files: 0, bytes: 0 });
  });
});

describe('message-bound retention (P2-D28)', () => {
  it('(1) A ends before B is delivered: A keeps B, B’s own terminal releases it', () => {
    const b = admittedB();
    store.observeDispatch(b.claimId, { kind: 'replied', queueState: 'queued' });
    expect(store.claimSnapshot(b.claimId)?.phase).toBe('queued');
    observe(turn('idle', { consumedClientMessageId: 'msg-A' }));
    expectKept(b);
    queue('delivered');
    expect(store.claimSnapshot(b.claimId)?.phase).toBe('running');
    observe(turn('generating', { consumedClientMessageId: 'msg-B' }));
    expectKept(b);
    observe(turn('idle', { consumedClientMessageId: 'msg-B' }));
    expectReleasedOnce(b);
  });

  it('(2) B delivered before A’s terminal: A’s terminal does not release B', () => {
    const b = admittedB();
    store.observeDispatch(b.claimId, { kind: 'replied', queueState: 'queued' });
    queue('delivered');
    jest.advanceTimersByTime(10);
    observe(turn('idle', { consumedClientMessageId: 'msg-A' }));
    expectKept(b);
    observe(turn('awaiting-background', { consumedClientMessageId: 'msg-B' }));
    expectReleasedOnce(b);
  });

  it('(3) B is the last event of the session: released at its own terminal', () => {
    const b = admittedB();
    store.observeDispatch(b.claimId, { kind: 'replied' });
    observe(turn('sleeping', { consumedClientMessageId: 'msg-B' }));
    expectReleasedOnce(b);
  });

  it('(3b) a terminal of another session that names B’s id does not release B', () => {
    const b = admittedB();
    store.observeDispatch(b.claimId, { kind: 'replied' });
    store.observeTurnState({
      tabId: TAB,
      sessionId: 'another-session',
      event: turn('idle', {
        sessionId: 'another-session',
        consumedClientMessageId: 'msg-B',
      }),
    });
    expectKept(b);
  });

  it('(4) B completes before the reply: released, the later reply is a no-op', () => {
    const b = admittedB();
    observe(turn('idle', { consumedClientMessageId: 'msg-B' }));
    expect(store.claimSnapshot(b.claimId)).toBeUndefined();
    store.observeDispatch(b.claimId, { kind: 'replied' });
    store.observeDispatch(b.claimId, { kind: 'replied', settled: true });
    expectReleasedOnce(b);
  });

  it('(4b) a retirement-only event for B also releases it', () => {
    const b = admittedB();
    observe(
      turn('generating', {
        consumedClientMessageId: 'msg-B',
        retirementOnly: true,
      }),
    );
    expectReleasedOnce(b);
  });

  it('(5) a settled reply with no terminal ever observed releases at the reply', () => {
    const b = admittedB();
    store.observeDispatch(b.claimId, { kind: 'replied', settled: true });
    expectReleasedOnce(b);
  });

  it('(6) a session terminal without B’s id never releases a running B (T5 removed)', () => {
    const b = admittedB();
    queue('delivered');
    jest.advanceTimersByTime(5);
    observe(turn('idle'));
    observe(turn('failed', { consumedClientMessageId: 'msg-A' }));
    expectKept(b);
  });

  it.each(['withdrawn', 'failed'] as const)(
    '(7) queue state %s releases B',
    (state) => {
      const b = admittedB();
      store.observeDispatch(b.claimId, {
        kind: 'replied',
        queueState: 'queued',
      });
      queue('withdrawn', 'msg-other');
      expectKept(b);
      queue(state);
      expectReleasedOnce(b);
    },
  );

  it('(8) B steered into running turn A asks the probe at A’s terminal', () => {
    const live = new Map<string, boolean | undefined>([['msg-B', true]]);
    store.useLivenessProbe((_s, id) => live.get(id));
    const b = admittedB();
    store.observeDispatch(b.claimId, { kind: 'replied', queueState: 'queued' });
    observe(turn('idle', { consumedClientMessageId: 'msg-A' }));
    expectKept(b);
    queue('steered');
    observe(turn('generating', { consumedClientMessageId: 'msg-A' }));
    observe(
      turn('idle', { consumedClientMessageId: 'msg-A', retirementOnly: true }),
    );
    observe(turn('idle', { consumedClientMessageId: 'msg-A' }));
    expectKept(b);
    live.set('msg-B', undefined);
    observe(turn('idle', { consumedClientMessageId: 'msg-A' }));
    expectKept(b);
    live.set('msg-B', false);
    observe(turn('idle', { consumedClientMessageId: 'msg-A' }));
    expectReleasedOnce(b);
  });

  it('(9) chat:start: its own id on its tab releases it before any reply', () => {
    const b = admittedB(startB);
    store.observeTurnState({
      tabId: 'tab-other',
      sessionId: undefined,
      event: turn('idle', {
        sessionId: undefined,
        consumedClientMessageId: START_ID,
      }),
    });
    expectKept(b);
    observe(turn('idle', { sessionId: undefined }), undefined);
    expectKept(b);
    observe(
      turn('idle', { sessionId: undefined, consumedClientMessageId: START_ID }),
      undefined,
    );
    expectReleasedOnce(b);
  });

  it('(9b) chat:start whose reply named the session also matches by session', () => {
    const b = admittedB(startB);
    store.observeDispatch(b.claimId, { kind: 'replied', sessionId: S });
    expect(store.claimSnapshot(b.claimId)?.sessionId).toBe(S);
    store.observeTurnState({
      tabId: 'tab-moved',
      sessionId: 'another-session',
      event: turn('idle', { sessionId: 'another-session' }),
    });
    expectKept(b);
    store.observeTurnState({
      tabId: 'tab-moved',
      sessionId: S,
      event: turn('failed', { consumedClientMessageId: START_ID }),
    });
    expectReleasedOnce(b);
  });

  it.each([[{ kind: 'failed' } as const], [{ kind: 'cancelled' } as const]])(
    '(10) dispatch outcome %j releases B',
    (outcome) => {
      const b = admittedB();
      store.observeDispatch(b.claimId, outcome);
      expectReleasedOnce(b);
    },
  );

  it('(10b) agent:sendMessage refs are released by a failed dispatch', () => {
    const b = admittedB(laneB);
    observe(turn('idle'));
    expectKept(b);
    store.observeDispatch(b.claimId, { kind: 'failed' });
    expectReleasedOnce(b);
  });

  it('(10c) a lane reply that stored nothing releases at once', () => {
    const b = admittedB(laneB);
    store.observeDispatch(b.claimId, { kind: 'lane' });
    expectReleasedOnce(b);
  });

  it('(10d) a lane reply already terminal applies L1 at once', () => {
    const b = admittedB(laneB);
    store.observeDispatch(b.claimId, {
      kind: 'lane',
      envelopeId: ENVELOPE,
      state: 'cancelled',
    });
    expectReleasedOnce(b);
  });
});

describe('F1: two starts on one tab', () => {
  it('session A ending on the tab does not release start B, bound by its own id', () => {
    const a = admittedB({ ...startB, clientMessageId: randomUUID() });
    const aId = store.claimSnapshot(a.claimId)?.clientMessageId;
    store.observeDispatch(a.claimId, {
      kind: 'replied',
      sessionId: 'session-A',
    });
    jest.advanceTimersByTime(10);
    const fileB = upload('file', 2000);
    const bClaim = claim([fileB.id]);
    expect(store.admit(bClaim, startB)).toBe(true);
    store.observeTurnState({
      tabId: TAB,
      sessionId: 'session-A',
      event: turn('idle', {
        sessionId: 'session-A',
        consumedClientMessageId: aId,
      }),
    });
    expect(store.claimSnapshot(a.claimId)).toBeUndefined();
    expect(store.claimSnapshot(bClaim)?.clientMessageId).toBe(START_ID);
    expect(removals(fileB.path)).toBe(0);
    expect(store.usage(device)).toEqual({ files: 1, bytes: 2000 });
    observe(turn('failed', { consumedClientMessageId: START_ID }));
    expect(store.claimSnapshot(bClaim)).toBeUndefined();
    expect(removals(fileB.path)).toBe(1);
  });
});

describe('F2: a continue held behind a running turn that fails', () => {
  function heldB() {
    const b = admittedB();
    store.observeDispatch(b.claimId, {
      kind: 'replied',
      sessionId: S,
      enqueued: true,
    });
    expect(store.claimSnapshot(b.claimId)?.phase).toBe('held');
    return b;
  }

  it('survives the failure with no probe installed', () => {
    const b = heldB();
    store.observeTurnFailed({ sessionId: S, timestamp: Date.now() + 1 });
    expectKept(b);
  });

  it.each([true, undefined])(
    'survives the failure when the probe answers %s',
    (answer) => {
      const probe = jest.fn((_s: string, _id: string) => answer);
      store.useLivenessProbe(probe);
      const b = heldB();
      store.observeTurnFailed({ sessionId: S, timestamp: Date.now() + 1 });
      expect(probe).toHaveBeenCalledWith(S, 'msg-B');
      expectKept(b);
      observe(turn('idle', { consumedClientMessageId: 'msg-B' }));
      expectReleasedOnce(b);
    },
  );

  it('survives a probe that throws, and logs it', () => {
    store.useLivenessProbe(() => {
      throw Error('boom');
    });
    const b = heldB();
    store.observeTurnFailed({ sessionId: S, timestamp: Date.now() + 1 });
    expectKept(b);
    expect(log.event).toHaveBeenCalledWith('upload-liveness-failed');
  });

  it('is released when the probe answers false (the id is gone everywhere)', () => {
    store.useLivenessProbe(() => false);
    const b = heldB();
    store.observeTurnFailed({ sessionId: 'other', timestamp: Date.now() + 1 });
    expectKept(b);
    store.observeTurnFailed({ sessionId: S, timestamp: Date.now() + 1 });
    expectReleasedOnce(b);
  });

  it('a removed probe is no longer asked', () => {
    const remove = store.useLivenessProbe(() => false);
    const b = heldB();
    remove();
    store.observeTurnFailed({ sessionId: S, timestamp: Date.now() + 1 });
    expectKept(b);
  });

  it('a queueState admitted reply runs rather than holds', () => {
    const b = admittedB();
    store.observeDispatch(b.claimId, {
      kind: 'replied',
      queueState: 'admitted',
      enqueued: true,
    });
    expect(store.claimSnapshot(b.claimId)?.phase).toBe('running');
  });
});

describe('F5: requests that consumed nothing', () => {
  it('(a) a fresh-tab start whose only activity was /clear releases on settled', () => {
    const b = admittedB(startB);
    store.observeDispatch(b.claimId, { kind: 'replied', settled: true });
    expectReleasedOnce(b);
  });

  it('(b) a deduplicated continue releases only its own claim', () => {
    const original = admittedB({ ...continueB, queueIntent: true });
    store.observeDispatch(original.claimId, {
      kind: 'replied',
      queueState: 'queued',
    });
    const retry = upload('file', 500);
    const retryClaim = claim([retry.id]);
    expect(store.admit(retryClaim, { ...continueB, queueIntent: true })).toBe(
      true,
    );
    store.observeDispatch(retryClaim, {
      kind: 'replied',
      sessionId: S,
      queueState: 'admitted',
      deduplicated: true,
    });
    expect(store.claimSnapshot(retryClaim)).toBeUndefined();
    expect(removals(retry.path)).toBe(1);
    expectKept(original);
    expect(store.claimSnapshot(original.claimId)?.phase).toBe('queued');
  });

  it('(c) a deduplicated agent:sendMessage releases only its own claim', () => {
    const original = admittedB(laneB);
    store.observeDispatch(original.claimId, {
      kind: 'lane',
      envelopeId: ENVELOPE,
    });
    const retry = upload('file', 500);
    const retryClaim = claim([retry.id]);
    expect(store.admit(retryClaim, laneB)).toBe(true);
    store.observeDispatch(retryClaim, {
      kind: 'lane',
      envelopeId: ENVELOPE,
      deduplicated: true,
    });
    expect(store.claimSnapshot(retryClaim)).toBeUndefined();
    expect(removals(retry.path)).toBe(1);
    expectKept(original);
    expect(store.claimSnapshot(original.claimId)?.envelopeId).toBe(ENVELOPE);
  });
});

describe('D6: one live claim per (sessionId, clientMessageId)', () => {
  it('refuses a second plain continue on a live id and admits a queueIntent repeat', () => {
    const first = admittedB();
    const second = claim([upload('file', 10).id]);
    expect(store.admit(second, continueB)).toBe(false);
    expect(store.claimSnapshot(second)?.method).toBeUndefined();
    expect(store.admit(second, { ...continueB, queueIntent: true })).toBe(true);
    expect(store.claimSnapshot(first.claimId)).toBeDefined();
  });

  it('admits the id again once the first claim is released, and other ids at once', () => {
    const first = admittedB();
    const other = claim([upload('file', 10).id]);
    expect(store.admit(other, { ...continueB, clientMessageId: 'msg-C' })).toBe(
      true,
    );
    store.releaseClaim(first.claimId);
    const again = claim([upload('file', 10).id]);
    expect(store.admit(again, continueB)).toBe(true);
  });
});

describe('lane envelopes (L1 to L3)', () => {
  function boundLane(size = 1000) {
    const file = upload('file', size);
    const claimId = claim([file.id]);
    const envelopeId = randomUUID();
    expect(store.admit(claimId, laneB)).toBe(true);
    store.observeDispatch(claimId, { kind: 'lane', envelopeId });
    return { claimId, path: file.path, envelopeId, size };
  }
  const env = (id: string, state: AgentMessageEnvelopeState) => ({ id, state });

  beforeEach(async () => {
    await store.start();
    files.removeTree.mockClear();
  });

  it('F3: blocked-retryable for 2 hours stays live; settled then releases it', () => {
    const lane = boundLane();
    store.observeEnvelopeTerminal(env(lane.envelopeId, 'blocked-retryable'));
    for (let i = 0; i < 8; i++) {
      jest.advanceTimersByTime(15 * 60_000);
      store.observeEnvelopeTerminal(env(lane.envelopeId, 'blocked-retryable'));
    }
    expect(store.claimSnapshot(lane.claimId)?.envelopeId).toBe(lane.envelopeId);
    expect(removals(lane.path)).toBe(0);
    expect(store.usage(device)).toEqual({ files: 1, bytes: 1000 });
    store.observeEnvelopeTerminal(env(lane.envelopeId, 'settled'));
    expect(store.claimSnapshot(lane.claimId)).toBeUndefined();
    expect(removals(lane.path)).toBe(1);
    expect(store.usage(device)).toEqual({ files: 0, bytes: 0 });
  });

  it('a lane claim is never collected by the sweep, even past the chat ceiling', () => {
    const lane = boundLane();
    const unbound = claim([upload('file', 10).id]);
    expect(store.admit(unbound, laneB)).toBe(true);
    store.useLivenessProbe(() => false);
    jest.advanceTimersByTime(UPLOAD_LIMITS.claimCeilingMs * 2);
    expect(store.claimSnapshot(lane.claimId)).toBeDefined();
    expect(store.claimSnapshot(unbound)?.phase).toBe('admitted');
    expect(removals(lane.path)).toBe(0);
  });

  it('cancelled releases; an envelope that is not bound changes nothing', () => {
    const lane = boundLane();
    store.observeEnvelopeTerminal(env(randomUUID(), 'settled'));
    expect(store.claimSnapshot(lane.claimId)).toBeDefined();
    store.observeEnvelopeTerminal(env(lane.envelopeId, 'cancelled'));
    expect(store.claimSnapshot(lane.claimId)).toBeUndefined();
    expect(removals(lane.path)).toBe(1);
  });

  it.each(['failed', 'expired'] as const)(
    '%s frees the quota at once and keeps the file in the retained pool',
    (state) => {
      const lane = boundLane();
      store.observeEnvelopeTerminal(env(lane.envelopeId, state));
      expect(store.usage(device)).toEqual({ files: 0, bytes: 0 });
      for (let i = 0; i < 2; i++)
        expect(
          store.reserve(device, { kind: 'file', contentLength: 25 * MiB }).ok,
        ).toBe(true);
      expect(store.claimSnapshot(lane.claimId)?.retainedAt).toBe(Date.now());
      expect(removals(lane.path)).toBe(0);
      // A repeated terminal (an ack write) does not reset the retention age.
      jest.advanceTimersByTime(1000);
      store.observeEnvelopeTerminal(env(lane.envelopeId, state));
      expect(store.claimSnapshot(lane.claimId)?.retainedAt).toBe(
        Date.now() - 1000,
      );
    },
  );

  it('evicts a retained file after 7 days, once, and logs it', () => {
    const lane = boundLane();
    store.observeEnvelopeTerminal(env(lane.envelopeId, 'failed'));
    jest.advanceTimersByTime(
      UPLOAD_LIMITS.retainedMs - UPLOAD_LIMITS.sweepIntervalMs,
    );
    expect(removals(lane.path)).toBe(0);
    jest.advanceTimersByTime(UPLOAD_LIMITS.sweepIntervalMs);
    expect(removals(lane.path)).toBe(1);
    expect(store.claimSnapshot(lane.claimId)).toBeUndefined();
    expect(log.event).toHaveBeenCalledWith('upload-retained-evicted', {
      deviceRef: device,
      reason: 'age',
      ageMs: UPLOAD_LIMITS.retainedMs,
    });
    expect(
      store.observeEnvelopeReopened(env(lane.envelopeId, 'not-started')),
    ).toEqual({ ok: false, reason: 'gone' });
  });

  it('evicts the oldest retained claim when the per-device cap would be exceeded', () => {
    const first = boundLane(20 * MiB);
    const second = boundLane(20 * MiB);
    store.observeEnvelopeTerminal(env(first.envelopeId, 'failed'));
    store.observeEnvelopeTerminal(env(second.envelopeId, 'expired'));
    const third = boundLane(20 * MiB);
    const foreign = boundLaneOf(other);
    store.observeEnvelopeTerminal(env(foreign.envelopeId, 'failed'));
    expect(removals(first.path)).toBe(0);
    store.observeEnvelopeTerminal(env(third.envelopeId, 'failed'));
    expect(removals(first.path)).toBe(1);
    expect(store.claimSnapshot(first.claimId)).toBeUndefined();
    expect(log.event).toHaveBeenCalledWith('upload-retained-evicted', {
      deviceRef: device,
      reason: 'cap',
      ageMs: 0,
    });
    expect(removals(second.path)).toBe(0);
    expect(removals(third.path)).toBe(0);
    expect(removals(foreign.path)).toBe(0);
    expect(store.usage(device)).toEqual({ files: 0, bytes: 0 });
  });

  function boundLaneOf(ref: string) {
    const file = upload('file', 25 * MiB, ref);
    const claimId = claim([file.id], [], ref);
    const envelopeId = randomUUID();
    store.admit(claimId, laneB);
    store.observeDispatch(claimId, { kind: 'lane', envelopeId });
    return { claimId, path: file.path, envelopeId };
  }

  it('L3: a reopen re-charges the quota when the retained files still fit', () => {
    const lane = boundLane();
    store.observeEnvelopeTerminal(env(lane.envelopeId, 'failed'));
    expect(store.usage(device)).toEqual({ files: 0, bytes: 0 });
    expect(
      store.observeEnvelopeReopened(env(lane.envelopeId, 'not-started')),
    ).toEqual({ ok: true, charged: true });
    expect(store.usage(device)).toEqual({ files: 1, bytes: 1000 });
    expect(store.claimSnapshot(lane.claimId)?.retainedAt).toBeUndefined();
    // Live again: no longer subject to retained-pool eviction.
    jest.advanceTimersByTime(UPLOAD_LIMITS.retainedMs * 2);
    expect(removals(lane.path)).toBe(0);
    store.observeEnvelopeTerminal(env(lane.envelopeId, 'settled'));
    expect(removals(lane.path)).toBe(1);
  });

  it('L3: a reopen that does not fit keeps the file retained without deleting it', () => {
    const lane = boundLane(1000);
    store.observeEnvelopeTerminal(env(lane.envelopeId, 'failed'));
    upload('file', 25 * MiB);
    upload('file', 25 * MiB);
    expect(
      store.observeEnvelopeReopened(env(lane.envelopeId, 'not-started')),
    ).toEqual({ ok: true, charged: false });
    expect(store.claimSnapshot(lane.claimId)?.retainedAt).toBeDefined();
    expect(removals(lane.path)).toBe(0);
    expect(store.usage(device)).toEqual({ files: 2, bytes: 50 * MiB });
  });

  it('L3: a reopen of an envelope with no claim reports gone', () => {
    expect(
      store.observeEnvelopeReopened(env(randomUUID(), 'not-started')),
    ).toEqual({ ok: false, reason: 'gone' });
  });
});

describe('backstop sweep and lifecycle (11)', () => {
  const HOUR = UPLOAD_LIMITS.unusedMs;
  const DAY = UPLOAD_LIMITS.claimBackstopMs;
  const live = new Map<string, boolean | undefined>();

  beforeEach(async () => {
    live.clear();
    store.useLivenessProbe((_s, id) => live.get(id));
    await store.start();
    files.removeTree.mockClear();
  });

  it('wipes the uploads root at start and runs one unref’d sweep interval until stop', async () => {
    const fresh = open();
    await fresh.start();
    expect(files.removeTree).toHaveBeenCalledWith(ROOT);
    expect(jest.getTimerCount()).toBe(2);
    fresh.stop();
    expect(jest.getTimerCount()).toBe(1);
  });

  it('start forgets every earlier upload and blocks in-flight publishes', async () => {
    const pending = upload('file');
    const writing = store.reserve(device, { kind: 'file', contentLength: 1 });
    if (!writing.ok) throw Error('refused');
    await store.start();
    expect(files.removeTree).toHaveBeenCalledWith(ROOT);
    expect(store.usage(device)).toEqual({ files: 0, bytes: 0 });
    expect(store.publish(writing.uploadId, { size: 1 })).toEqual({
      ok: false,
      reason: 'revoked',
    });
    expect(
      store.claimMessage(device, { files: [pending.id], images: [] }),
    ).toEqual({ ok: false, reason: 'missing' });
  });

  it('deletes an unused pending upload after 1 hour, and only then', () => {
    const unused = upload('file');
    jest.advanceTimersByTime(HOUR - UPLOAD_LIMITS.sweepIntervalMs);
    expect(removals(unused.path)).toBe(0);
    jest.advanceTimersByTime(UPLOAD_LIMITS.sweepIntervalMs);
    expect(removals(unused.path)).toBe(1);
    expect(store.usage(device)).toEqual({ files: 0, bytes: 0 });
    jest.advanceTimersByTime(HOUR);
    expect(removals(unused.path)).toBe(1);
  });

  it('reclaims a reservation still writing after writingMs, once, and logs it', () => {
    const stuck = store.reserve(device, { kind: 'file', contentLength: 100 });
    if (!stuck.ok) throw Error('refused');
    jest.advanceTimersByTime(
      UPLOAD_LIMITS.writingMs - UPLOAD_LIMITS.sweepIntervalMs,
    );
    expect(store.usage(device)).toEqual({ files: 1, bytes: 100 });
    expect(removals(stuck.path)).toBe(0);
    jest.advanceTimersByTime(UPLOAD_LIMITS.sweepIntervalMs);
    expect(store.usage(device)).toEqual({ files: 0, bytes: 0 });
    expect(removals(stuck.path)).toBe(1);
    expect(log.event).toHaveBeenCalledWith('upload-writing-backstop', {
      deviceRef: device,
      ageMs: UPLOAD_LIMITS.writingMs,
    });
    // The late writer learns its upload is gone; its abort is a no-op.
    expect(store.extend(stuck.uploadId, 1)).toEqual({
      ok: false,
      reason: 'gone',
    });
    store.abort(stuck.uploadId, { fileCreated: true });
    jest.advanceTimersByTime(HOUR);
    expect(removals(stuck.path)).toBe(1);
  });

  it.each([true, undefined])(
    'keeps a chat claim past 24 hours while the probe answers %s',
    (answer) => {
      const b = admittedB();
      queue('delivered');
      live.set('msg-B', answer);
      jest.advanceTimersByTime(3 * DAY);
      expectKept(b);
      expect(log.event).not.toHaveBeenCalled();
    },
  );

  it('releases a chat claim whose consumer is gone at 24 hours, once, and logs it', () => {
    const b = admittedB();
    store.observeDispatch(b.claimId, { kind: 'replied', queueState: 'queued' });
    live.set('msg-B', false);
    jest.advanceTimersByTime(DAY - UPLOAD_LIMITS.sweepIntervalMs);
    expectKept(b);
    jest.advanceTimersByTime(UPLOAD_LIMITS.sweepIntervalMs);
    expect(log.event).toHaveBeenCalledTimes(1);
    expect(log.event).toHaveBeenCalledWith('upload-claim-backstop', {
      deviceRef: device,
      phase: 'queued',
      reason: 'consumer-gone',
      ageMs: DAY,
    });
    expectReleasedOnce(b);
    jest.advanceTimersByTime(DAY);
    expect(log.event).toHaveBeenCalledTimes(1);
  });

  it('releases a chat claim of unknown liveness at the 7-day ceiling', () => {
    const b = admittedB(startB);
    live.set(START_ID, false); // never asked: a start without a known session
    jest.advanceTimersByTime(
      UPLOAD_LIMITS.claimCeilingMs - UPLOAD_LIMITS.sweepIntervalMs,
    );
    expectKept(b);
    jest.advanceTimersByTime(UPLOAD_LIMITS.sweepIntervalMs);
    expect(log.event).toHaveBeenCalledWith('upload-claim-backstop', {
      deviceRef: device,
      phase: 'admitted',
      reason: 'ceiling',
      ageMs: UPLOAD_LIMITS.claimCeilingMs,
    });
    expectReleasedOnce(b);
  });

  it('releases a claimed but never admitted claim at 24 hours', () => {
    const file = upload('file', 1000);
    const claimId = claim([file.id]);
    jest.advanceTimersByTime(DAY);
    expect(store.claimSnapshot(claimId)).toBeUndefined();
    expect(removals(file.path)).toBe(1);
    expect(log.event).toHaveBeenCalledWith('upload-claim-backstop', {
      deviceRef: device,
      phase: 'unadmitted',
      reason: 'unadmitted',
      ageMs: DAY,
    });
  });

  it('a stopped store no longer sweeps', () => {
    const unused = upload('file');
    store.stop();
    jest.advanceTimersByTime(3 * HOUR);
    expect(removals(unused.path)).toBe(0);
    store.sweep();
    expect(removals(unused.path)).toBe(1);
  });

  it('logs a failed removal without the path', async () => {
    files.removeFile.mockRejectedValueOnce(Error('EACCES /data/secret'));
    const unused = upload('file');
    jest.advanceTimersByTime(HOUR);
    for (let i = 0; i < 5; i++) await Promise.resolve();
    expect(removals(unused.path)).toBe(1);
    expect(log.event).toHaveBeenCalledWith('upload-remove-failed', {
      kind: 'file',
    });
  });
});

describe('upload root confinement (symlinks)', () => {
  let tmp: string;
  let outside: string;
  let real: RemoteUploadStore;
  let ref: string;
  const exists = (path: string) =>
    stat(path).then(
      () => true,
      () => false,
    );
  /** A file outside the uploads root that no effect may touch. */
  async function keep(dir: string, name = 'keep.txt') {
    await mkdir(dir, { recursive: true });
    await writeFile(join(dir, name), 'outside');
    return join(dir, name);
  }

  beforeEach(async () => {
    jest.useRealTimers();
    tmp = await mkdtemp(join(tmpdir(), 'ptah-upload-root-'));
    outside = await mkdtemp(join(tmpdir(), 'ptah-upload-outside-'));
    real = new RemoteUploadStore(join(tmp, 'user'), clock, log);
    ref = real.deviceRef('device-a');
  });
  afterEach(async () => {
    real.stop();
    await rm(tmp, { recursive: true, force: true });
    await rm(outside, { recursive: true, force: true });
  });

  it('deletes a real device directory', async () => {
    await real.start();
    const file = await keep(real.deviceDir(ref), 'upload.txt');
    await real.revokeDevice(ref);
    expect(await exists(file)).toBe(false);
    expect(log.event).not.toHaveBeenCalled();
  });

  it('refuses to resolve, write through or recurse-delete a symlinked device directory', async () => {
    await real.start();
    const kept = await keep(outside);
    await mkdir(real.root, { recursive: true });
    await symlink(outside, real.deviceDir(ref), 'dir');
    await expect(
      real.guard.resolve(join(real.deviceDir(ref), 'new.txt')),
    ).rejects.toBeInstanceOf(UploadPathRefused);

    const reserved = real.reserve(ref, { kind: 'file', contentLength: 1 });
    if (!reserved.ok) throw Error('refused');
    const twin = await keep(outside, basename(reserved.path));
    real.abort(reserved.uploadId, { fileCreated: true });
    await real.revokeDevice(ref);
    await real.revokeAll();
    await real.start();

    expect(await readFile(kept, 'utf8')).toBe('outside');
    expect(await readFile(twin, 'utf8')).toBe('outside');
    expect(log.event).toHaveBeenCalledWith('upload-remove-failed', {
      kind: 'file',
    });
    expect(log.event).toHaveBeenCalledWith('upload-remove-failed', {
      kind: 'directory',
    });
  });

  it('refuses every effect once an ancestor of the root was swapped for a symlink', async () => {
    await real.start();
    const parent = dirname(real.root);
    const kept = await keep(join(outside, basename(real.root), ref));
    await rename(parent, join(tmp, 'moved'));
    await symlink(outside, parent, 'dir');

    await expect(
      real.guard.resolve(real.deviceDir(ref)),
    ).rejects.toBeInstanceOf(UploadPathRefused);
    await real.revokeDevice(ref);
    await real.start();

    expect(await readFile(kept, 'utf8')).toBe('outside');
    expect(log.event).toHaveBeenCalledWith('upload-remove-failed', {
      kind: 'directory',
    });
  });

  it('refuses to wipe a root that is itself a symlink at start', async () => {
    const kept = await keep(outside);
    await mkdir(dirname(real.root), { recursive: true });
    await symlink(outside, real.root, 'dir');
    await real.start();
    expect(await readFile(kept, 'utf8')).toBe('outside');
    expect(log.event).toHaveBeenCalledWith('upload-remove-failed', {
      kind: 'directory',
    });
  });

  it('refuses a path outside the root', async () => {
    await expect(
      real.guard.resolve(join(real.root, '..', 'devices.json')),
    ).rejects.toBeInstanceOf(UploadPathRefused);
  });
});
