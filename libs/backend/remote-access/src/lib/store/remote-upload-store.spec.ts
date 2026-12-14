import { randomUUID } from 'node:crypto';
import {
  mkdir,
  mkdtemp,
  readFile,
  realpath,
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
const DAY_MS = UPLOAD_LIMITS.releasedMs;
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
/**
 * Moves the clock past the release grace without firing interval timers and
 * runs the sweep once: every file released before the call is deleted.
 */
function purge() {
  jest.setSystemTime(Date.now() + UPLOAD_LIMITS.releasedMs);
  store.sweep();
}
/**
 * Released: quota freed once, file kept (P2-D63) and later triggers are
 * no-ops; the sweep past the grace deletes the file once.
 */
function expectReleasedOnce(b: { claimId: string; path: string }) {
  expect(store.claimSnapshot(b.claimId)).toBeUndefined();
  expect(store.usage(device)).toEqual({ files: 0, bytes: 0 });
  expect(removals(b.path)).toBe(0);
  store.observeDispatch(b.claimId, { kind: 'failed' });
  store.observeDispatch(b.claimId, { kind: 'replied', settled: true });
  store.releaseClaim(b.claimId);
  observe(turn('idle', { consumedClientMessageId: 'msg-B' }));
  queue('withdrawn');
  store.observeTurnFailed({ sessionId: S, timestamp: Date.now() + 1 });
  expect(removals(b.path)).toBe(0);
  expect(store.usage(device)).toEqual({ files: 0, bytes: 0 });
  purge();
  purge();
  expect(removals(b.path)).toBe(1);
}
/** A release decision frees the quota but never unlinks: only the sweep deletes. */
function expectDeletedAfterGrace(path: string) {
  expect(removals(path)).toBe(0);
  purge();
  expect(removals(path)).toBe(1);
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

describe('revoke directory delete retry', () => {
  const dirRemovals = () =>
    files.removeTree.mock.calls.filter(([p]) => p === join(ROOT, device))
      .length;
  async function flush() {
    for (let i = 0; i < 5; i++) await Promise.resolve();
  }

  it('retries a failed directory delete from the sweep until it succeeds', async () => {
    upload('file');
    files.removeTree.mockRejectedValueOnce(new Error('EBUSY'));
    await store.revokeDevice(device);
    expect(log.event).toHaveBeenCalledWith('upload-remove-failed', {
      kind: 'directory',
    });
    store.sweep();
    await flush();
    expect(dirRemovals()).toBe(2);
    // The retry succeeded: the next sweep leaves the directory alone.
    store.sweep();
    await flush();
    expect(dirRemovals()).toBe(2);
  });

  it('never retries while a new upload uses the directory again', async () => {
    files.removeTree.mockRejectedValueOnce(new Error('EBUSY'));
    await store.revokeDevice(device);
    upload('file');
    store.sweep();
    await flush();
    expect(dirRemovals()).toBe(1);
    // Once the unused upload is swept, the directory is free and the retry runs.
    jest.setSystemTime(Date.now() + UPLOAD_LIMITS.unusedMs);
    store.sweep();
    await flush();
    expect(dirRemovals()).toBe(2);
  });

  it('revokeAll retries a failed directory delete the same way', async () => {
    upload('file');
    files.removeTree.mockRejectedValueOnce(new Error('EBUSY'));
    await store.revokeAll();
    store.sweep();
    await flush();
    expect(dirRemovals()).toBe(2);
  });
});

describe('individual file delete retry', () => {
  async function flush() {
    for (let i = 0; i < 5; i++) await Promise.resolve();
  }
  /** Publishes one file, lets it age past `unusedMs` and sweeps it with a failing unlink. */
  async function failedDelete(size = 1000) {
    const file = upload('file', size);
    files.removeFile.mockRejectedValueOnce(new Error('EBUSY'));
    jest.setSystemTime(Date.now() + UPLOAD_LIMITS.unusedMs);
    store.sweep();
    await flush();
    expect(removals(file.path)).toBe(1);
    expect(log.event).toHaveBeenCalledWith('upload-remove-failed', {
      kind: 'file',
    });
    return file;
  }

  it('retries a failed file unlink from the sweep until it succeeds', async () => {
    const file = await failedDelete();
    files.removeFile.mockRejectedValueOnce(new Error('EBUSY'));
    store.sweep();
    await flush();
    expect(removals(file.path)).toBe(2);
    store.sweep();
    await flush();
    expect(removals(file.path)).toBe(3);
    expect(store.usage(device)).toEqual({ files: 0, bytes: 0 });
    // The retry succeeded: later sweeps leave the path alone.
    store.sweep();
    await flush();
    expect(removals(file.path)).toBe(3);
  });

  it('keeps a file whose unlink failed charged to the quota until the retry removes it', async () => {
    store = open({ deviceBytes: 2000 });
    device = store.deviceRef('device-a');
    await failedDelete(1500);
    expect(store.usage(device)).toEqual({ files: 1, bytes: 1500 });
    expect(
      store.reserve(device, { kind: 'file', contentLength: 1000 }),
    ).toEqual({ ok: false, reason: 'quota' });
    store.sweep();
    await flush();
    expect(store.usage(device)).toEqual({ files: 0, bytes: 0 });
    expect(
      store.reserve(device, { kind: 'file', contentLength: 1000 }).ok,
    ).toBe(true);
  });

  it('retries a failed unlink of an aborted write the writer created', async () => {
    const reserved = store.reserve(device, {
      kind: 'file',
      contentLength: 700,
      ext: 'txt',
    });
    if (!reserved.ok) throw Error('reserve refused');
    files.removeFile.mockRejectedValueOnce(new Error('EBUSY'));
    store.abort(reserved.uploadId, { fileCreated: true });
    await flush();
    expect(store.usage(device)).toEqual({ files: 1, bytes: 700 });
    store.sweep();
    await flush();
    expect(removals(reserved.path)).toBe(2);
    expect(store.usage(device)).toEqual({ files: 0, bytes: 0 });
  });

  it('never retries while a new upload owns the same path', async () => {
    const file = await failedDelete();
    const crypto =
      jest.requireActual<typeof import('node:crypto')>('node:crypto');
    const reuse = jest
      .spyOn(crypto, 'randomUUID')
      .mockReturnValueOnce(
        basename(file.path, '.txt') as ReturnType<typeof randomUUID>,
      );
    const again = upload('file');
    reuse.mockRestore();
    expect(again.path).toBe(file.path);
    store.sweep();
    await flush();
    expect(removals(file.path)).toBe(1);
  });

  it('drops the file retry once a revoke hands it to the directory delete', async () => {
    await failedDelete();
    await store.revokeDevice(device);
    expect(store.usage(device)).toEqual({ files: 0, bytes: 0 });
    store.sweep();
    await flush();
    expect(files.removeFile).toHaveBeenCalledTimes(1);
  });

  it('does not track a failed unlink that a revoke overtook', async () => {
    const file = upload('file');
    let fail!: (error: Error) => void;
    files.removeFile.mockImplementationOnce(
      () => new Promise<void>((_, reject) => (fail = reject)),
    );
    jest.setSystemTime(Date.now() + UPLOAD_LIMITS.unusedMs);
    store.sweep();
    await store.revokeDevice(device);
    fail(new Error('EBUSY'));
    await flush();
    expect(store.usage(device)).toEqual({ files: 0, bytes: 0 });
    store.sweep();
    await flush();
    expect(removals(file.path)).toBe(1);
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

  it('deletes inlined image files at once and keeps the file refs with the message', () => {
    const file = upload('file', 300);
    const image = upload('image', 200);
    const claimId = claim([file.id], [image.id]);
    store.releaseImages(claimId);
    // No 24h hold for an inlined image: the frame already carries its bytes.
    expect(removals(image.path)).toBe(1);
    expect(removals(file.path)).toBe(0);
    expect(store.usage(device)).toEqual({ files: 1, bytes: 300 });
    expect(store.claimSnapshot(claimId)?.uploadIds).toEqual([file.id]);
    const onlyImage = upload('image');
    const imagesOnly = claim([], [onlyImage.id]);
    store.releaseImages(imagesOnly);
    expect(store.claimSnapshot(imagesOnly)).toBeUndefined();
    expect(removals(onlyImage.path)).toBe(1);
    expect(removals(file.path)).toBe(0);
  });

  it('a read failure releases the whole claim once', () => {
    const file = upload('file', 300);
    const image = upload('image', 200);
    const claimId = claim([file.id], [image.id]);
    store.releaseClaim(claimId);
    store.releaseClaim(claimId);
    expect(removals(image.path)).toBe(0);
    expectDeletedAfterGrace(file.path);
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

  it('(10b) a pre-admission failure on an agent:sendMessage claim returns the file to pending', () => {
    const b = admittedB(laneB);
    observe(turn('idle'));
    expectKept(b);
    // A handler throw (invalid params, a limit-gate error) never stores an
    // envelope: unlike a post-admission failure, this does not release.
    store.observeDispatch(b.claimId, { kind: 'failed' });
    expect(store.claimSnapshot(b.claimId)).toBeUndefined();
    expect(store.usage(device)).toEqual({ files: 1, bytes: 1000 });
    expect(removals(b.path)).toBe(0);
  });

  it('(10b) a pre-admission failure returns the inlined image to pending too, and the same draft resends', () => {
    const file = upload('file', 1000);
    const image = upload('image', 200);
    const claimId = claim([file.id], [image.id]);
    expect(store.admit(claimId, laneB)).toBe(true);
    store.observeDispatch(claimId, { kind: 'failed' });
    expect(removals(image.path)).toBe(0);
    expect(store.claimSnapshot(claimId)).toBeUndefined();
    expect(store.usage(device)).toEqual({ files: 2, bytes: 1200 });
    expect(
      store.claimMessage(device, { files: [file.id], images: [image.id] }).ok,
    ).toBe(true);
  });

  it('(10c) a lane reply that stored nothing returns the files to pending', () => {
    const file = upload('file', 1000);
    const claimId = claim([file.id]);
    expect(store.admit(claimId, laneB)).toBe(true);
    store.observeDispatch(claimId, { kind: 'lane' });
    expect(store.claimSnapshot(claimId)).toBeUndefined();
    // Pending, not released: still charged and not in the released pool.
    expect(store.usage(device)).toEqual({ files: 1, bytes: 1000 });
    // The same draft resends the same ptah-upload:<id> reference.
    expect(
      store.claimMessage(device, { files: [file.id], images: [] }).ok,
    ).toBe(true);
  });

  it('(10c) a stored-nothing refusal returns the inlined images to pending with the files', () => {
    const file = upload('file', 1000);
    const image = upload('image', 200);
    const claimId = claim([file.id], [image.id]);
    expect(store.admit(claimId, laneB)).toBe(true);
    store.observeDispatch(claimId, { kind: 'lane' });
    // Pre-admission refusal: the image was inlined but never consumed.
    expect(removals(image.path)).toBe(0);
    expect(store.claimSnapshot(claimId)).toBeUndefined();
    expect(store.usage(device)).toEqual({ files: 2, bytes: 1200 });
    // The same draft resends the same file and image refs, and succeeds.
    expect(
      store.claimMessage(device, { files: [file.id], images: [image.id] }).ok,
    ).toBe(true);
  });

  it('(10c) a stored envelope deletes the images at once and keeps the file claimed', () => {
    const file = upload('file', 1000);
    const image = upload('image', 200);
    const claimId = claim([file.id], [image.id]);
    expect(store.admit(claimId, laneB)).toBe(true);
    store.observeDispatch(claimId, { kind: 'lane', envelopeId: ENVELOPE });
    expect(removals(image.path)).toBe(1);
    expect(removals(file.path)).toBe(0);
    expect(store.usage(device)).toEqual({ files: 1, bytes: 1000 });
    expect(store.claimSnapshot(claimId)?.uploadIds).toEqual([file.id]);
  });

  it('a confirmed chat reply deletes the images at once', () => {
    const file = upload('file', 1000);
    const image = upload('image', 200);
    const claimId = claim([file.id], [image.id]);
    expect(store.admit(claimId, startB)).toBe(true);
    store.observeDispatch(claimId, { kind: 'replied' });
    expect(removals(image.path)).toBe(1);
    expect(removals(file.path)).toBe(0);
    expect(store.claimSnapshot(claimId)?.uploadIds).toEqual([file.id]);
  });

  it('a deduplicated chat reply still deletes the images at once', () => {
    const file = upload('file', 1000);
    const image = upload('image', 200);
    const claimId = claim([file.id], [image.id]);
    expect(store.admit(claimId, continueB)).toBe(true);
    store.observeDispatch(claimId, { kind: 'replied', deduplicated: true });
    expect(removals(image.path)).toBe(1);
    expect(store.claimSnapshot(claimId)).toBeUndefined();
  });

  it('an images-only claim ends once its images are consumed', () => {
    const image = upload('image', 200);
    const claimId = claim([], [image.id]);
    expect(store.admit(claimId, laneB)).toBe(true);
    store.observeDispatch(claimId, { kind: 'lane', envelopeId: ENVELOPE });
    expect(removals(image.path)).toBe(1);
    expect(store.claimSnapshot(claimId)).toBeUndefined();
    expect(store.usage(device)).toEqual({ files: 0, bytes: 0 });
  });

  it('(10c) a non-lane reply to an agent:sendMessage claim still releases', () => {
    const b = admittedB(laneB);
    store.observeDispatch(b.claimId, { kind: 'replied' });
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

  it('(10e) a pre-admission chat:continue refusal returns the file to pending, not the 24h hold', () => {
    const b = admittedB(continueB);
    observe(turn('idle'));
    // A refusal before the turn ever reached the SDK: unlike a post-admission
    // failure (test 10), this does not go through the released hold.
    store.observeDispatch(b.claimId, { kind: 'failed', neverAdmitted: true });
    expect(store.claimSnapshot(b.claimId)).toBeUndefined();
    expect(store.usage(device)).toEqual({ files: 1, bytes: 1000 });
    expect(removals(b.path)).toBe(0);
  });

  it('(10e) a pre-admission chat:continue refusal returns the inlined image to pending too, and the same draft resends', () => {
    const file = upload('file', 1000);
    const image = upload('image', 200);
    const claimId = claim([file.id], [image.id]);
    expect(store.admit(claimId, continueB)).toBe(true);
    store.observeDispatch(claimId, { kind: 'failed', neverAdmitted: true });
    expect(removals(image.path)).toBe(0);
    expect(store.claimSnapshot(claimId)).toBeUndefined();
    expect(store.usage(device)).toEqual({ files: 2, bytes: 1200 });
    expect(
      store.claimMessage(device, { files: [file.id], images: [image.id] }).ok,
    ).toBe(true);
  });

  it('(10e) a pre-admission chat:start cancellation returns the file to pending', () => {
    const file = upload('file', 1000);
    const claimId = claim([file.id]);
    expect(store.admit(claimId, startB)).toBe(true);
    store.observeDispatch(claimId, { kind: 'cancelled', neverAdmitted: true });
    expect(store.claimSnapshot(claimId)).toBeUndefined();
    expect(store.usage(device)).toEqual({ files: 1, bytes: 1000 });
    expect(removals(file.path)).toBe(0);
    expect(
      store.claimMessage(device, { files: [file.id], images: [] }).ok,
    ).toBe(true);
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
    expectDeletedAfterGrace(fileB.path);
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
    expectDeletedAfterGrace(retry.path);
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
    expectDeletedAfterGrace(retry.path);
    expectKept(original);
    expect(store.claimSnapshot(original.claimId)?.envelopeId).toBe(ENVELOPE);
  });
});

describe('D6: one live claim per (sessionId, clientMessageId)', () => {
  it('refuses a second plain continue on a live id, and a queueIntent repeat of a plain holder', () => {
    const first = admittedB();
    const second = claim([upload('file', 10).id]);
    expect(store.admit(second, continueB)).toBe(false);
    expect(store.admit(second, { ...continueB, queueIntent: true })).toBe(
      false,
    );
    expect(store.claimSnapshot(second)?.method).toBeUndefined();
    expect(store.claimSnapshot(first.claimId)).toBeDefined();
  });

  it('admits a queueIntent repeat only when every holder is a queueIntent continue', () => {
    admittedB({ ...continueB, queueIntent: true });
    const second = claim([upload('file', 10).id]);
    expect(store.admit(second, continueB)).toBe(false);
    expect(store.admit(second, { ...continueB, queueIntent: true })).toBe(true);
  });

  it("A: a plain continue's terminal never releases a follow-up that shares its id", () => {
    const x = admittedB();
    store.observeDispatch(x.claimId, {
      kind: 'replied',
      queueState: 'admitted',
    });
    expect(store.claimSnapshot(x.claimId)?.phase).toBe('running');
    const followUp = upload('file', 500);
    const followUpClaim = claim([followUp.id]);
    expect(
      store.admit(followUpClaim, { ...continueB, queueIntent: true }),
    ).toBe(false);
    // The gateway releases the refused request's own claim.
    store.releaseClaim(followUpClaim);
    observe(turn('idle', { consumedClientMessageId: 'msg-B' }));
    expect(store.claimSnapshot(x.claimId)).toBeUndefined();
    expect(store.claimSnapshot(followUpClaim)).toBeUndefined();
    expectDeletedAfterGrace(followUp.path);
  });

  /** Follow-up F holds msg-B and is queued; R is a provisional repeat of it. */
  const followUpAndRepeat = () => {
    const f = admittedB({ ...continueB, queueIntent: true });
    store.observeDispatch(f.claimId, { kind: 'replied', queueState: 'queued' });
    const repeat = upload('file', 500);
    const r = { claimId: claim([repeat.id]), path: repeat.path };
    expect(store.admit(r.claimId, { ...continueB, queueIntent: true })).toBe(
      true,
    );
    return { f, r };
  };

  it("A: a provisional repeat survives the holder's terminal and its queue and failure events", () => {
    const { f, r } = followUpAndRepeat();
    queue('delivered');
    observe(turn('idle', { consumedClientMessageId: 'msg-B' }));
    store.useLivenessProbe(() => false);
    store.observeTurnFailed({ sessionId: S, timestamp: Date.now() });
    expect(store.claimSnapshot(f.claimId)).toBeUndefined();
    expect(store.claimSnapshot(r.claimId)?.phase).toBe('admitted');
    expect(removals(r.path)).toBe(0);
    expect(store.usage(device)).toEqual({ files: 1, bytes: 500 });
    // Its own fresh reply confirms it; from then on its own terminal binds it.
    store.observeDispatch(r.claimId, {
      kind: 'replied',
      sessionId: S,
      queueState: 'queued',
    });
    expect(store.claimSnapshot(r.claimId)?.phase).toBe('queued');
    observe(turn('idle', { consumedClientMessageId: 'msg-B' }));
    expect(store.claimSnapshot(r.claimId)).toBeUndefined();
  });

  it("A: after a confirmed repeat, the holder's late terminal releases the earlier admission only", () => {
    const { f, r } = followUpAndRepeat();
    store.observeDispatch(r.claimId, {
      kind: 'replied',
      sessionId: S,
      queueState: 'queued',
    });
    observe(turn('idle', { consumedClientMessageId: 'msg-B' }));
    expect(store.claimSnapshot(f.claimId)).toBeUndefined();
    expect(store.claimSnapshot(r.claimId)).toBeDefined();
    observe(turn('idle', { consumedClientMessageId: 'msg-B' }));
    expect(store.claimSnapshot(r.claimId)).toBeUndefined();
  });

  /** First queued follow-up holds msg-B unconfirmed; a second shares the id. */
  const unconfirmedFirstAndSecond = () => {
    const first = admittedB({ ...continueB, queueIntent: true });
    const second = claim([upload('file', 500).id]);
    expect(store.admit(second, { ...continueB, queueIntent: true })).toBe(true);
    expect(store.claimSnapshot(second)).toBeDefined();
    return { first, second };
  };

  it('A: a delayed first rewrite, the second turn completes first, and the second claim is released', () => {
    const { first, second } = unconfirmedFirstAndSecond();
    // The first is still at the gateway (image I/O): no dispatch observed.
    store.observeDispatch(second, {
      kind: 'replied',
      sessionId: S,
      queueState: 'queued',
    });
    observe(turn('idle', { consumedClientMessageId: 'msg-B' }));
    expect(store.claimSnapshot(second)).toBeUndefined();
    expect(store.claimSnapshot(first.claimId)).toBeDefined();
  });

  it('A: a terminal before any confirmation is reconciled by the next confirming reply', () => {
    const { first, second } = unconfirmedFirstAndSecond();
    observe(turn('idle', { consumedClientMessageId: 'msg-B' }));
    // No confirmed sharer: the store does not guess.
    expect(store.claimSnapshot(first.claimId)).toBeDefined();
    expect(store.claimSnapshot(second)).toBeDefined();
    store.observeDispatch(second, {
      kind: 'replied',
      sessionId: S,
      queueState: 'queued',
    });
    expect(store.claimSnapshot(second)).toBeUndefined();
    expect(store.claimSnapshot(first.claimId)).toBeDefined();
  });

  it('A: a pending terminal dies with the last claim of its id', () => {
    const { first, second } = unconfirmedFirstAndSecond();
    observe(turn('idle', { consumedClientMessageId: 'msg-B' }));
    store.observeDispatch(first.claimId, { kind: 'failed' });
    store.observeDispatch(second, { kind: 'cancelled' });
    // A later message reusing the id must not inherit the stale terminal.
    const again = claim([upload('file', 10).id]);
    expect(store.admit(again, continueB)).toBe(true);
    store.observeDispatch(again, {
      kind: 'replied',
      sessionId: S,
      queueState: 'admitted',
    });
    expect(store.claimSnapshot(again)?.phase).toBe('running');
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
    expectDeletedAfterGrace(lane.path);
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
    expectDeletedAfterGrace(lane.path);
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
    // Evicted from the retained pool is a release: the sweep deletes it later.
    expect(store.claimSnapshot(first.claimId)).toBeUndefined();
    expect(removals(first.path)).toBe(0);
    expect(log.event).toHaveBeenCalledWith('upload-retained-evicted', {
      deviceRef: device,
      reason: 'cap',
      ageMs: 0,
    });
    expect(removals(second.path)).toBe(0);
    expect(removals(third.path)).toBe(0);
    expect(removals(foreign.path)).toBe(0);
    expect(store.usage(device)).toEqual({ files: 0, bytes: 0 });
    expectDeletedAfterGrace(first.path);
    expect(removals(second.path)).toBe(0);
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
    expectDeletedAfterGrace(lane.path);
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
    expect(store.claimSnapshot(lane.claimId)?.reopened).toBe(true);
    expect(removals(lane.path)).toBe(0);
    expect(store.usage(device)).toEqual({ files: 2, bytes: 50 * MiB });
  });

  it('D: a reopen just before day seven that does not fit is never aged out while live', () => {
    const lane = boundLane(1000);
    store.observeEnvelopeTerminal(env(lane.envelopeId, 'failed'));
    // Two live lane claims fill the quota for the whole week.
    boundLane(25 * MiB);
    boundLane(25 * MiB);
    jest.advanceTimersByTime(
      UPLOAD_LIMITS.retainedMs - 2 * UPLOAD_LIMITS.sweepIntervalMs,
    );
    expect(
      store.observeEnvelopeReopened(env(lane.envelopeId, 'blocked-retryable')),
    ).toEqual({ ok: true, charged: false });
    // The retained clock restarts at the reopen.
    expect(store.claimSnapshot(lane.claimId)?.retainedAt).toBe(Date.now());
    jest.advanceTimersByTime(3 * UPLOAD_LIMITS.retainedMs);
    expect(store.claimSnapshot(lane.claimId)?.envelopeId).toBe(lane.envelopeId);
    expect(removals(lane.path)).toBe(0);
    // The envelope fails again: a fresh 7-day clock, not the pre-reopen one.
    const failedAt = Date.now();
    store.observeEnvelopeTerminal(env(lane.envelopeId, 'failed'));
    expect(store.claimSnapshot(lane.claimId)?.retainedAt).toBe(failedAt);
    expect(store.claimSnapshot(lane.claimId)?.reopened).toBe(false);
    // A repeated terminal report of the same failure does not reset it again.
    jest.advanceTimersByTime(UPLOAD_LIMITS.sweepIntervalMs);
    store.observeEnvelopeTerminal(env(lane.envelopeId, 'failed'));
    expect(store.claimSnapshot(lane.claimId)?.retainedAt).toBe(failedAt);
    jest.advanceTimersByTime(
      UPLOAD_LIMITS.retainedMs - 2 * UPLOAD_LIMITS.sweepIntervalMs,
    );
    expect(removals(lane.path)).toBe(0);
    jest.advanceTimersByTime(UPLOAD_LIMITS.sweepIntervalMs);
    expect(store.claimSnapshot(lane.claimId)).toBeUndefined();
    expect(removals(lane.path)).toBe(1);
  });

  it('D: a reopened live claim is never released by the retained-pool cap', () => {
    const live = boundLane(1000);
    store.observeEnvelopeTerminal(env(live.envelopeId, 'failed'));
    const fill = [upload('file', 25 * MiB), upload('file', 25 * MiB)];
    expect(
      store.observeEnvelopeReopened(env(live.envelopeId, 'not-started')),
    ).toEqual({ ok: true, charged: false });
    for (const f of fill) store.releaseClaim(claim([f.id]));
    // Two more failures overfill the 50 MiB retained pool.
    const second = boundLane(25 * MiB);
    const third = boundLane(25 * MiB);
    store.observeEnvelopeTerminal(env(second.envelopeId, 'failed'));
    store.observeEnvelopeTerminal(env(third.envelopeId, 'failed'));
    expect(store.claimSnapshot(live.claimId)?.reopened).toBe(true);
    expect(store.claimSnapshot(second.claimId)).toBeUndefined();
    expect(store.claimSnapshot(third.claimId)?.retainedAt).toBeDefined();
    purge();
    expect(removals(live.path)).toBe(0);
    expect(removals(second.path)).toBe(1);
    expect(store.claimSnapshot(live.claimId)?.envelopeId).toBe(live.envelopeId);
  });

  it('D: the retained pool also evicts oldest-first once it holds more files than the active quota, bytes aside', () => {
    // Every failure retains a 1-byte file before the next one is reserved,
    // so the active quota (also deviceFiles) never refuses the upload; the
    // pool stays far under retainedBytes throughout, so only a file-count
    // ceiling can evict it.
    const lanes = Array.from({ length: UPLOAD_LIMITS.deviceFiles + 1 }, () => {
      const lane = boundLane(1);
      store.observeEnvelopeTerminal(env(lane.envelopeId, 'failed'));
      return lane;
    });
    expect(store.claimSnapshot(lanes[0].claimId)).toBeUndefined();
    for (let i = 1; i < lanes.length; i++)
      expect(store.claimSnapshot(lanes[i].claimId)?.retainedAt).toBeDefined();
    // Evicted from the retained pool is a release: the sweep deletes it later.
    purge();
    expect(removals(lanes[0].path)).toBe(1);
    for (let i = 1; i < lanes.length; i++) expect(removals(lanes[i].path)).toBe(0);
  });

  it('D: a reopen that fits clears retained status, and the next failure retains anew', () => {
    const lane = boundLane();
    store.observeEnvelopeTerminal(env(lane.envelopeId, 'failed'));
    jest.advanceTimersByTime(6 * DAY_MS);
    expect(
      store.observeEnvelopeReopened(env(lane.envelopeId, 'not-started')),
    ).toEqual({ ok: true, charged: true });
    expect(store.claimSnapshot(lane.claimId)?.retainedAt).toBeUndefined();
    jest.advanceTimersByTime(3 * DAY_MS);
    expect(removals(lane.path)).toBe(0);
    store.observeEnvelopeTerminal(env(lane.envelopeId, 'expired'));
    expect(store.claimSnapshot(lane.claimId)?.retainedAt).toBe(Date.now());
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

  it('rejects start when the root wipe fails, logs it without the path and stops the sweep', async () => {
    const fresh = open();
    const failure = Error('EACCES /data/secret');
    files.removeTree.mockRejectedValueOnce(failure);
    await expect(fresh.start()).rejects.toBe(failure);
    expect(files.removeTree).toHaveBeenCalledWith(ROOT);
    expect(log.event).toHaveBeenCalledWith('upload-remove-failed', {
      kind: 'directory',
    });
    expect(jest.getTimerCount()).toBe(1);
    await expect(fresh.start()).resolves.toBeUndefined();
    expect(jest.getTimerCount()).toBe(2);
    fresh.stop();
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

  it('G: reclaims the quota of a reservation still writing after writingMs, never its path, and logs it', () => {
    const stuck = store.reserve(device, { kind: 'file', contentLength: 100 });
    if (!stuck.ok) throw Error('refused');
    jest.advanceTimersByTime(
      UPLOAD_LIMITS.writingMs - UPLOAD_LIMITS.sweepIntervalMs,
    );
    expect(store.usage(device)).toEqual({ files: 1, bytes: 100 });
    jest.advanceTimersByTime(UPLOAD_LIMITS.sweepIntervalMs);
    expect(store.usage(device)).toEqual({ files: 0, bytes: 0 });
    // The writer's open may still be pending, or may have failed on a
    // pre-existing file at that name: the sweep cannot know, so it unlinks nothing.
    expect(removals(stuck.path)).toBe(0);
    expect(log.event).toHaveBeenCalledWith('upload-writing-backstop', {
      deviceRef: device,
      ageMs: UPLOAD_LIMITS.writingMs,
    });
    jest.advanceTimersByTime(HOUR);
    expect(removals(stuck.path)).toBe(0);
    expect(store.extend(stuck.uploadId, 1)).toEqual({
      ok: false,
      reason: 'gone',
    });
  });

  it('G: a writer whose open finishes after the backstop removes its own file', () => {
    const stuck = store.reserve(device, { kind: 'file', contentLength: 100 });
    if (!stuck.ok) throw Error('refused');
    jest.advanceTimersByTime(UPLOAD_LIMITS.writingMs);
    // open() now created the file; the first extend reports the record gone.
    expect(store.extend(stuck.uploadId, 0)).toEqual({
      ok: false,
      reason: 'gone',
    });
    store.abort(stuck.uploadId, { fileCreated: true });
    store.abort(stuck.uploadId, { fileCreated: true });
    expect(removals(stuck.path)).toBe(1);
    expect(store.usage(device)).toEqual({ files: 0, bytes: 0 });
  });

  it('G: a late open that failed on a collision leaves the existing file alone', () => {
    const stuck = store.reserve(device, { kind: 'file', contentLength: 100 });
    if (!stuck.ok) throw Error('refused');
    jest.advanceTimersByTime(UPLOAD_LIMITS.writingMs);
    store.abort(stuck.uploadId, { fileCreated: false });
    store.abort(stuck.uploadId, { fileCreated: true });
    jest.advanceTimersByTime(2 * DAY);
    expect(removals(stuck.path)).toBe(0);
  });

  it('G: a late open after both sweeps still removes its own file', () => {
    const stuck = store.reserve(device, { kind: 'file', contentLength: 100 });
    if (!stuck.ok) throw Error('refused');
    jest.advanceTimersByTime(UPLOAD_LIMITS.writingMs);
    // Past the point where the sweep used to forget the abandoned write.
    jest.advanceTimersByTime(2 * DAY);
    expect(store.extend(stuck.uploadId, 0)).toEqual({
      ok: false,
      reason: 'gone',
    });
    store.abort(stuck.uploadId, { fileCreated: true });
    expect(removals(stuck.path)).toBe(1);
    store.abort(stuck.uploadId, { fileCreated: true });
    expect(removals(stuck.path)).toBe(1);
    expect(store.usage(device)).toEqual({ files: 0, bytes: 0 });
  });

  it('G: the sweep never unlinks a revoked writer; its own abort removes what it created', async () => {
    const w = store.reserve(device, { kind: 'file', contentLength: 50 });
    if (!w.ok) throw Error('refused');
    await store.revokeDevice(device);
    jest.advanceTimersByTime(2 * DAY);
    expect(removals(w.path)).toBe(0);
    // Still owned by its writer: the record answers `revoked`, not `gone`.
    expect(store.extend(w.uploadId, 1)).toEqual({
      ok: false,
      reason: 'revoked',
    });
    store.abort(w.uploadId, { fileCreated: true });
    expect(removals(w.path)).toBe(1);
    store.abort(w.uploadId, { fileCreated: true });
    expect(removals(w.path)).toBe(1);
  });

  it('G: a revoked writer whose open failed on a collision leaves the path alone', async () => {
    const w = store.reserve(device, { kind: 'file', contentLength: 50 });
    if (!w.ok) throw Error('refused');
    await store.revokeDevice(device);
    jest.advanceTimersByTime(2 * HOUR);
    store.abort(w.uploadId, { fileCreated: false });
    expect(removals(w.path)).toBe(0);
    // The record is gone: a later abort has nothing to remove.
    store.abort(w.uploadId, { fileCreated: true });
    expect(removals(w.path)).toBe(0);
  });

  it('G: a writer in flight across start keeps its cleanup', async () => {
    const abandoned = store.reserve(device, {
      kind: 'file',
      contentLength: 50,
    });
    if (!abandoned.ok) throw Error('refused');
    jest.advanceTimersByTime(UPLOAD_LIMITS.writingMs);
    await store.start();
    store.abort(abandoned.uploadId, { fileCreated: true });
    expect(removals(abandoned.path)).toBe(1);

    // Without the backstop: start turns the writer's record into `revoked`.
    const writing = store.reserve(device, { kind: 'file', contentLength: 50 });
    if (!writing.ok) throw Error('refused');
    await store.start();
    expect(store.extend(writing.uploadId, 1)).toEqual({
      ok: false,
      reason: 'revoked',
    });
    store.abort(writing.uploadId, { fileCreated: true });
    expect(removals(writing.path)).toBe(1);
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
    expectDeletedAfterGrace(file.path);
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

describe('P2-D63: release frees the quota; only the sweep deletes', () => {
  it('keeps a released chat file for 24 hours, then the sweep deletes it once', () => {
    const b = admittedB();
    observe(turn('idle', { consumedClientMessageId: 'msg-B' }));
    expect(store.usage(device)).toEqual({ files: 0, bytes: 0 });
    // The freed quota is usable at once.
    expect(upload('file', 25 * MiB).id).toBeDefined();
    expect(upload('file', 25 * MiB).id).toBeDefined();
    jest.setSystemTime(Date.now() + DAY_MS - 1);
    store.sweep();
    expect(removals(b.path)).toBe(0);
    jest.setSystemTime(Date.now() + 1);
    store.sweep();
    store.sweep();
    expect(removals(b.path)).toBe(1);
  });

  it('a released upload can never be claimed again', () => {
    const file = upload('file', 10);
    store.releaseClaim(claim([file.id]));
    expect(
      store.claimMessage(device, { files: [file.id], images: [] }),
    ).toEqual({ ok: false, reason: 'missing' });
  });

  it('above the released byte cap the sweep deletes nothing younger than 24 hours and refuses the device new uploads', () => {
    store = open({ releasedBytes: 2500, releasedFiles: 100 });
    device = store.deviceRef('device-a');
    other = store.deviceRef('device-b');
    // Admitted before the pool fills: a full pool refuses new reservations.
    const live = admittedB();
    const released: Array<{ a: string; b: string }> = [];
    for (let i = 0; i < 3; i++) {
      const a = upload('file', 500);
      const b = upload('file', 500);
      store.releaseClaim(claim([a.id, b.id]));
      released.push({ a: a.path, b: b.path });
      jest.advanceTimersByTime(1);
    }
    const foreign = upload('file', 2000, other);
    store.releaseClaim(claim([foreign.id], [], other));
    store.sweep();
    // 3000 > 2500, but every release is younger than releasedMs: none is deleted.
    for (const { a, b } of released) {
      expect(removals(a)).toBe(0);
      expect(removals(b)).toBe(0);
    }
    expect(removals(foreign.path)).toBe(0);
    expect(removals(live.path)).toBe(0);
    expect(store.claimSnapshot(live.claimId)).toBeDefined();
    expect(log.event).not.toHaveBeenCalledWith(
      'upload-released-evicted',
      expect.anything(),
    );
    expect(store.reserve(device, { kind: 'file', contentLength: 1 })).toEqual({
      ok: false,
      reason: 'quota',
    });
    expect(log.event).toHaveBeenCalledWith('upload-released-full', {
      deviceRef: device,
    });
    // 2000 is not more than 2500: the other device is unaffected.
    expect(store.reserve(other, { kind: 'file', contentLength: 1 }).ok).toBe(
      true,
    );
    // Active usage is untouched: only the live claim is charged.
    expect(store.usage(device)).toEqual({ files: 1, bytes: 1000 });
    purge();
    for (const { a, b } of released) {
      expect(removals(a)).toBe(1);
      expect(removals(b)).toBe(1);
    }
    expect(removals(foreign.path)).toBe(1);
    expect(removals(live.path)).toBe(0);
    expect(store.reserve(device, { kind: 'file', contentLength: 1 }).ok).toBe(
      true,
    );
  });

  it('the released file-count cap blocks new uploads instead of evicting', () => {
    store = open({ releasedFiles: 2 });
    device = store.deviceRef('device-a');
    const paths = [0, 1, 2].map(() => {
      const f = upload('file', 1);
      store.releaseClaim(claim([f.id]));
      return f.path;
    });
    store.sweep();
    expect(paths.map(removals)).toEqual([0, 0, 0]);
    expect(store.reserve(device, { kind: 'file', contentLength: 1 })).toEqual({
      ok: false,
      reason: 'quota',
    });
    purge();
    expect(paths.map(removals)).toEqual([1, 1, 1]);
    expect(store.reserve(device, { kind: 'file', contentLength: 1 }).ok).toBe(
      true,
    );
  });

  /** Releases `count` single-file claims in the current tick; returns their paths. */
  function releaseMany(count: number): string[] {
    const paths: string[] = [];
    for (let i = 0; i < count; i++) {
      const f = upload('file', 1);
      store.releaseClaim(claim([f.id]));
      paths.push(f.path);
    }
    return paths;
  }

  it("a device's oldest release survives 100 younger releases; new uploads are refused while active usage is zero", () => {
    const B = upload('file', 1);
    store.releaseClaim(claim([B.id]));
    const younger = releaseMany(100);
    store.sweep();
    expect(removals(B.path)).toBe(0);
    expect(store.claimMessage(device, { files: [B.id], images: [] })).toEqual({
      ok: false,
      reason: 'missing',
    });
    expect(store.usage(device)).toEqual({ files: 0, bytes: 0 });
    expect(store.reserve(device, { kind: 'file', contentLength: 1 })).toEqual({
      ok: false,
      reason: 'quota',
    });
    jest.setSystemTime(Date.now() + DAY_MS - 1);
    store.sweep();
    expect(removals(B.path)).toBe(0);
    expect(store.reserve(device, { kind: 'file', contentLength: 1 })).toEqual({
      ok: false,
      reason: 'quota',
    });
    jest.setSystemTime(Date.now() + 1);
    store.sweep();
    expect(removals(B.path)).toBe(1);
    expect(younger.map(removals)).toEqual(younger.map(() => 1));
    expect(store.reserve(device, { kind: 'file', contentLength: 1 }).ok).toBe(
      true,
    );
  });

  it('exactly releasedFiles releases do not block; one more does', () => {
    releaseMany(UPLOAD_LIMITS.releasedFiles);
    const admitted = store.reserve(device, { kind: 'file', contentLength: 1 });
    if (!admitted.ok) throw Error('reserve refused: ' + admitted.reason);
    store.abort(admitted.uploadId, { fileCreated: false });
    releaseMany(1);
    expect(store.reserve(device, { kind: 'file', contentLength: 1 })).toEqual({
      ok: false,
      reason: 'quota',
    });
  });

  it('a write already reserved may grow and publish while the released pool is full', () => {
    const w = store.reserve(device, { kind: 'file', contentLength: 1 });
    if (!w.ok) throw Error('reserve refused: ' + w.reason);
    releaseMany(UPLOAD_LIMITS.releasedFiles + 1);
    expect(store.extend(w.uploadId, 50)).toEqual({ ok: true });
    expect(store.publish(w.uploadId, { size: 50 }).ok).toBe(true);
    expect(store.reserve(device, { kind: 'file', contentLength: 1 })).toEqual({
      ok: false,
      reason: 'quota',
    });
  });

  it('never deletes a live chat claim, however long it lives or how full the released pool', () => {
    store = open({ releasedBytes: 0 });
    device = store.deviceRef('device-a');
    const b = admittedB();
    store.observeDispatch(b.claimId, { kind: 'replied', queueState: 'queued' });
    store.useLivenessProbe(() => true);
    jest.setSystemTime(Date.now() + 6 * DAY_MS);
    store.sweep();
    expect(removals(b.path)).toBe(0);
    expect(store.claimSnapshot(b.claimId)).toBeDefined();
  });

  it('exceptions: device revoke deletes released files at once with the directory', async () => {
    const file = upload('file', 10);
    store.releaseClaim(claim([file.id]));
    await store.revokeDevice(device);
    expect(files.removeTree).toHaveBeenCalledWith(join(ROOT, device));
    purge();
    expect(removals(file.path)).toBe(0); // already gone with the tree
  });

  it('exceptions: a host-wide stop (revokeAll) deletes every device directory at once', async () => {
    const mine = upload('file', 10);
    store.releaseClaim(claim([mine.id]));
    const theirs = upload('file', 10, other);
    store.releaseClaim(claim([theirs.id], [], other));
    await store.revokeAll();
    expect(files.removeTree.mock.calls.map(([p]) => p).sort()).toEqual(
      [join(ROOT, device), join(ROOT, other)].sort(),
    );
  });
});

describe('A (store half): one live chat claim per client message id on a tab', () => {
  it('refuses a second start on the same tab that supplies the first start’s UUID', () => {
    const first = admittedB(startB);
    const second = claim([upload('file', 10).id]);
    expect(store.admit(second, startB)).toBe(false);
    expect(store.claimSnapshot(second)?.method).toBeUndefined();
    // The first start's terminal releases only the first start.
    observe(turn('idle', { consumedClientMessageId: START_ID }));
    expect(store.claimSnapshot(first.claimId)).toBeUndefined();
    expect(store.admit(second, startB)).toBe(true);
  });

  it('refuses a continue reusing a live start’s id on the tab, even with queueIntent', () => {
    admittedB(startB);
    const reuse: ClaimAdmission = { ...continueB, clientMessageId: START_ID };
    const second = claim([upload('file', 10).id]);
    expect(store.admit(second, reuse)).toBe(false);
    expect(store.admit(second, { ...reuse, queueIntent: true })).toBe(false);
  });

  it('refuses a start reusing a live continue’s id on the tab', () => {
    admittedB();
    const second = claim([upload('file', 10).id]);
    expect(store.admit(second, { ...startB, clientMessageId: 'msg-B' })).toBe(
      false,
    );
  });

  it('refuses a continue reusing a live id on the same tab under another session', () => {
    admittedB();
    const second = claim([upload('file', 10).id]);
    expect(
      store.admit(second, { ...continueB, sessionId: SessionId.create() }),
    ).toBe(false);
  });

  it('a start on another tab may use its own id; an id is scoped to its tab or session', () => {
    admittedB(startB);
    const second = claim([upload('file', 10).id]);
    expect(store.admit(second, { ...startB, tabId: 'tab-2' })).toBe(true);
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

  it('refuses resolveUploadPath through a symlinked device directory holding a same-named file', async () => {
    await real.start();
    const twin = await keep(join(outside, 'u-1'), 'report.pdf');
    await mkdir(real.root, { recursive: true });
    await symlink(outside, real.deviceDir(ref), 'dir');
    const held = join(real.deviceDir(ref), 'u-1', 'report.pdf');
    expect(await exists(twin)).toBe(true);
    await expect(real.resolveUploadPath(held)).rejects.toBeInstanceOf(
      UploadPathRefused,
    );
  });

  it('resolves a held upload under a real device directory to its real path', async () => {
    await real.start();
    const file = await keep(join(real.deviceDir(ref), 'u-1'), 'report.pdf');
    await expect(real.resolveUploadPath(file)).resolves.toBe(
      join(
        await realpath(dirname(real.root)),
        basename(real.root),
        ref,
        'u-1',
        'report.pdf',
      ),
    );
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
    await expect(real.start()).rejects.toBeInstanceOf(UploadPathRefused);

    expect(await readFile(kept, 'utf8')).toBe('outside');
    expect(log.event).toHaveBeenCalledWith('upload-remove-failed', {
      kind: 'directory',
    });
  });

  it('refuses to wipe a root that is itself a symlink at start', async () => {
    const kept = await keep(outside);
    await mkdir(dirname(real.root), { recursive: true });
    await symlink(outside, real.root, 'dir');
    await expect(real.start()).rejects.toBeInstanceOf(UploadPathRefused);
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
