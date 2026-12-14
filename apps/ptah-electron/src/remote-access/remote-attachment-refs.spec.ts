import {
  lstat,
  mkdir,
  mkdtemp,
  rm,
  symlink,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, relative, sep } from 'node:path';
import type {
  ClaimAdmission,
  ClaimResult,
  ClaimedUpload,
  MessageRefs,
} from '@ptah-extension/remote-access';
import {
  rewriteRemoteAttachments,
  type AttachmentClaims,
} from './remote-attachment-refs';

type Kind = 'file' | 'image';
interface FakeUpload {
  kind: Kind;
  deviceRef: string;
  state: 'pending' | 'claimed' | 'released';
  path: string;
  size: number;
  mediaType?: string;
}

/** In-memory claims with the store's refusal order and synchronous claim. */
class FakeClaims implements AttachmentClaims {
  readonly uploads = new Map<string, FakeUpload>();
  readonly claims = new Map<string, string[]>();
  readonly admissions: Array<[string, ClaimAdmission]> = [];
  readonly releasedClaims: string[] = [];
  readonly releasedImages: string[] = [];
  admitResult = true;
  private next = 0;

  readonly claimMessage = jest.fn(
    (deviceRef: string, refs: MessageRefs): ClaimResult => {
      const wanted: Array<[string, Kind]> = [
        ...refs.files.map((id): [string, Kind] => [id, 'file']),
        ...refs.images.map((id): [string, Kind] => [id, 'image']),
      ];
      if (wanted.length === 0) return { ok: false, reason: 'empty' };
      if (new Set(wanted.map(([id]) => id)).size !== wanted.length)
        return { ok: false, reason: 'duplicate' };
      for (const [id, kind] of wanted) {
        const upload = this.uploads.get(id);
        if (!upload) return { ok: false, reason: 'missing' };
        if (upload.deviceRef !== deviceRef)
          return { ok: false, reason: 'foreign' };
        if (upload.kind !== kind) return { ok: false, reason: 'wrong-kind' };
        if (upload.state !== 'pending')
          return { ok: false, reason: 'not-pending' };
      }
      const claimId = `claim-${++this.next}`;
      for (const [id] of wanted) this.get(id).state = 'claimed';
      this.claims.set(
        claimId,
        wanted.map(([id]) => id),
      );
      const claimed = (kind: Kind) =>
        wanted
          .filter(([, k]) => k === kind)
          .map(([id]): ClaimedUpload => {
            const { path, size, mediaType } = this.get(id);
            return {
              uploadId: id,
              path,
              size,
              ...(mediaType === undefined ? {} : { mediaType }),
            };
          });
      return {
        ok: true,
        claimId,
        files: claimed('file'),
        images: claimed('image'),
      };
    },
  );

  deviceRef(deviceId: string): string {
    return `ref-${deviceId}`;
  }

  admit(claimId: string, admission: ClaimAdmission): boolean {
    this.admissions.push([claimId, admission]);
    return this.admitResult;
  }

  releaseClaim(claimId: string): void {
    this.releasedClaims.push(claimId);
    for (const id of this.claims.get(claimId) ?? [])
      this.get(id).state = 'released';
    this.claims.delete(claimId);
  }

  /**
   * The store guard's ancestor/leaf rule below the test root: any symlink
   * component refuses the path; a clean path resolves to itself.
   */
  readonly resolveUploadPath = jest.fn(async (path: string): Promise<string> => {
    let current = dir;
    for (const segment of relative(dir, path).split(sep)) {
      current = join(current, segment);
      if ((await lstat(current)).isSymbolicLink())
        throw new Error('UploadPathRefused');
    }
    return path;
  });

  releaseImages(claimId: string): void {
    this.releasedImages.push(claimId);
    for (const id of this.claims.get(claimId) ?? [])
      if (this.get(id).kind === 'image') this.get(id).state = 'released';
  }

  states(): Record<string, FakeUpload['state']> {
    return Object.fromEntries(
      [...this.uploads].map(([id, upload]) => [id, upload.state]),
    );
  }

  private get(id: string): FakeUpload {
    const upload = this.uploads.get(id);
    if (!upload) throw new Error(`unknown upload ${id}`);
    return upload;
  }
}

const DEVICE = 'device-1';
const TAB = '11111111-1111-4111-8111-111111111111';
const SESSION = '22222222-2222-4222-8222-222222222222';
const FILE_A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const FILE_B = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const IMAGE_A = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const IMAGE_B = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
const ref = (id: string) => `ptah-upload:${id}`;
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1]);
const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 2, 3]);

let dir: string;
let claims: FakeClaims;

async function addUpload(
  id: string,
  kind: Kind,
  bytes: Buffer,
  mediaType?: string,
  deviceRef = `ref-${DEVICE}`,
) {
  const path = join(dir, `${id}.bin`);
  await writeFile(path, bytes);
  claims.uploads.set(id, {
    kind,
    deviceRef,
    state: 'pending',
    path,
    size: bytes.length,
    ...(mediaType === undefined ? {} : { mediaType }),
  });
  return path;
}

const rewrite = (method: string, params: unknown) =>
  rewriteRemoteAttachments(method, params, claims, DEVICE);

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'ptah-attachment-refs-'));
  claims = new FakeClaims();
  await addUpload(FILE_A, 'file', Buffer.from('alpha'));
  await addUpload(FILE_B, 'file', Buffer.from('beta'), 'text/plain');
  await addUpload(IMAGE_A, 'image', PNG, 'image/png');
  await addUpload(IMAGE_B, 'image', JPEG, 'image/jpeg');
});
afterEach(() => rm(dir, { recursive: true, force: true }));

const path = (id: string) => join(dir, `${id}.bin`);
const inline = (bytes: Buffer, mediaType: string) => ({
  data: bytes.toString('base64'),
  mediaType,
});

const UUID_V4 =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

/** The client message id of the first recorded `chat:start` admission. */
function mintedId(admissions: ReadonlyArray<readonly [string, ClaimAdmission]>) {
  const admission = admissions[0]?.[1];
  return admission?.method === 'chat:start' ? admission.clientMessageId : undefined;
}

describe('rewriteRemoteAttachments: accepted refs', () => {
  it('chat:start claims options refs, admits by tab and rewrites them in order', async () => {
    const params = {
      tabId: TAB,
      prompt: 'look',
      options: {
        model: 'm',
        files: [ref(FILE_B), ref(FILE_A)],
        images: [{ uploadId: IMAGE_B }, { uploadId: IMAGE_A }],
      },
    };
    const result = await rewrite('chat:start', params);
    // D1: a start without its own id gets a host-minted UUID in the
    // dispatched params and in the admission alike.
    const minted = mintedId(claims.admissions);
    expect(minted).toMatch(UUID_V4);
    expect(result).toEqual({
      ok: true,
      claimId: 'claim-1',
      params: {
        tabId: TAB,
        prompt: 'look',
        options: {
          model: 'm',
          files: [path(FILE_B), path(FILE_A)],
          images: [inline(JPEG, 'image/jpeg'), inline(PNG, 'image/png')],
        },
        clientMessageId: minted,
      },
    });
    expect(claims.claimMessage).toHaveBeenCalledWith(`ref-${DEVICE}`, {
      files: [FILE_B, FILE_A],
      images: [IMAGE_B, IMAGE_A],
    });
    expect(claims.admissions).toEqual([
      ['claim-1', { method: 'chat:start', tabId: TAB, clientMessageId: minted }],
    ]);
    expect(claims.releasedImages).toEqual(['claim-1']);
    expect(claims.releasedClaims).toEqual([]);
    expect(claims.states()).toEqual({
      [FILE_A]: 'claimed',
      [FILE_B]: 'claimed',
      [IMAGE_A]: 'released',
      [IMAGE_B]: 'released',
    });
    // The caller's frame is never mutated.
    expect(params.options.files).toEqual([ref(FILE_B), ref(FILE_A)]);
  });

  it('chat:start keeps a caller UUID and replaces a malformed id', async () => {
    const own = '44444444-4444-4444-8444-444444444444';
    const kept = await rewrite('chat:start', {
      tabId: TAB,
      clientMessageId: own,
      options: { files: [ref(FILE_A)] },
    });
    expect(kept).toEqual({
      ok: true,
      claimId: 'claim-1',
      params: {
        tabId: TAB,
        clientMessageId: own,
        options: { files: [path(FILE_A)] },
      },
    });
    const replaced = await rewrite('chat:start', {
      tabId: TAB,
      clientMessageId: 'not-a-uuid',
      options: { files: [ref(FILE_B)] },
    });
    const minted = mintedId(claims.admissions.slice(1));
    expect(minted).toMatch(UUID_V4);
    expect(replaced).toMatchObject({ ok: true, params: { clientMessageId: minted } });
    expect(claims.admissions).toEqual([
      ['claim-1', { method: 'chat:start', tabId: TAB, clientMessageId: own }],
      ['claim-2', { method: 'chat:start', tabId: TAB, clientMessageId: minted }],
    ]);
  });

  it('chat:continue passes a next-turn queueIntent to admission (D6)', async () => {
    await rewrite('chat:continue', {
      tabId: TAB,
      sessionId: SESSION,
      clientMessageId: 'msg-1',
      queueIntent: 'next-turn',
      files: [ref(FILE_A)],
    });
    expect(claims.admissions).toEqual([
      [
        'claim-1',
        {
          method: 'chat:continue',
          tabId: TAB,
          sessionId: SESSION,
          clientMessageId: 'msg-1',
          queueIntent: true,
        },
      ],
    ]);
  });

  it('chat:continue claims top-level refs and admits by its exact message key', async () => {
    const result = await rewrite('chat:continue', {
      prompt: 'more',
      tabId: TAB,
      sessionId: SESSION,
      clientMessageId: 'msg-1',
      files: [ref(FILE_A)],
      images: [{ uploadId: IMAGE_A }],
    });
    expect(result).toEqual({
      ok: true,
      claimId: 'claim-1',
      params: {
        prompt: 'more',
        tabId: TAB,
        sessionId: SESSION,
        clientMessageId: 'msg-1',
        files: [path(FILE_A)],
        images: [inline(PNG, 'image/png')],
      },
    });
    expect(claims.admissions).toEqual([
      [
        'claim-1',
        {
          method: 'chat:continue',
          tabId: TAB,
          sessionId: SESSION,
          clientMessageId: 'msg-1',
        },
      ],
    ]);
  });

  it('agent:sendMessage claims turn refs and rewrites only the turn', async () => {
    const result = await rewrite('agent:sendMessage', {
      agentId: 'agent-1',
      message: '',
      turn: { model: 'x', files: [ref(FILE_A)], images: [{ uploadId: IMAGE_B }] },
    });
    expect(result).toEqual({
      ok: true,
      claimId: 'claim-1',
      params: {
        agentId: 'agent-1',
        message: '',
        turn: {
          model: 'x',
          files: [path(FILE_A)],
          images: [inline(JPEG, 'image/jpeg')],
        },
      },
    });
    expect(claims.admissions).toEqual([
      ['claim-1', { method: 'agent:sendMessage' }],
    ]);
  });

  it('keeps a lone array kind: files only leaves images absent', async () => {
    const result = await rewrite('chat:start', {
      tabId: TAB,
      options: { files: [ref(FILE_A)] },
    });
    expect(result).toEqual({
      ok: true,
      claimId: 'claim-1',
      params: {
        tabId: TAB,
        options: { files: [path(FILE_A)] },
        clientMessageId: expect.stringMatching(UUID_V4),
      },
    });
    expect(claims.releasedImages).toEqual(['claim-1']);
  });

  it('passes a call without refs, or another method, through untouched and claims nothing', async () => {
    const calls: Array<[string, unknown]> = [
      ['chat:start', { tabId: TAB, prompt: 'hi' }],
      ['chat:start', { tabId: TAB, options: { files: [], images: [] } }],
      ['chat:continue', { tabId: TAB, sessionId: SESSION, prompt: 'hi' }],
      ['agent:sendMessage', { agentId: 'a', message: 'hi' }],
      ['session:list', { files: ['/etc/passwd'], images: [{ data: 'x' }] }],
      ['chat:start', undefined],
    ];
    for (const [method, params] of calls) {
      const result = await rewrite(method, params);
      expect(result).toEqual({ ok: true, params });
      if (result.ok) expect(result.params).toBe(params);
    }
    expect(claims.claimMessage).not.toHaveBeenCalled();
  });
});

describe('rewriteRemoteAttachments: refused before the store', () => {
  const refusedBeforeClaim: Array<[string, string, unknown]> = [
    [
      'chat:start files at the top level',
      'chat:start',
      { tabId: TAB, files: [ref(FILE_A)] },
    ],
    [
      'chat:start images nested below options',
      'chat:start',
      { tabId: TAB, options: { extra: { images: [{ uploadId: IMAGE_A }] } } },
    ],
    [
      'chat:continue refs under options',
      'chat:continue',
      {
        tabId: TAB,
        sessionId: SESSION,
        clientMessageId: 'm',
        options: { files: [ref(FILE_A)] },
      },
    ],
    [
      'agent:sendMessage images outside turn',
      'agent:sendMessage',
      { agentId: 'a', message: 'x', images: [{ uploadId: IMAGE_A }] },
    ],
    [
      'agent:sendMessage turn as an array',
      'agent:sendMessage',
      { agentId: 'a', message: 'x', turn: [{ files: [ref(FILE_A)] }] },
    ],
    [
      'a raw host path',
      'chat:start',
      { tabId: TAB, options: { files: ['/home/user/.ssh/id_rsa'] } },
    ],
    [
      'a raw path beside a valid ref',
      'chat:continue',
      {
        tabId: TAB,
        sessionId: SESSION,
        clientMessageId: 'm',
        files: [ref(FILE_A), '/etc/passwd'],
      },
    ],
    [
      'a ref with a suffix',
      'agent:sendMessage',
      { agentId: 'a', message: 'x', turn: { files: [`${ref(FILE_A)}/x`] } },
    ],
    [
      'inline image data beside the id',
      'chat:start',
      {
        tabId: TAB,
        options: { images: [{ uploadId: IMAGE_A, data: 'AAAA' }] },
      },
    ],
    [
      'a desktop-style inline image',
      'chat:continue',
      {
        tabId: TAB,
        sessionId: SESSION,
        clientMessageId: 'm',
        images: [{ data: 'AAAA', mediaType: 'image/png' }],
      },
    ],
    [
      'an image named by a path',
      'agent:sendMessage',
      { agentId: 'a', message: 'x', turn: { images: [{ uploadId: '/tmp/a.png' }] } },
    ],
    [
      'an image given as a bare string',
      'chat:start',
      { tabId: TAB, options: { images: [IMAGE_A] } },
    ],
    [
      'files that is not an array',
      'chat:start',
      { tabId: TAB, options: { files: ref(FILE_A) } },
    ],
    [
      'images that is null',
      'chat:continue',
      { tabId: TAB, sessionId: SESSION, clientMessageId: 'm', images: null },
    ],
    [
      'a duplicate file ref',
      'chat:start',
      { tabId: TAB, options: { files: [ref(FILE_A), ref(FILE_A)] } },
    ],
    [
      'a duplicate image ref',
      'agent:sendMessage',
      {
        agentId: 'a',
        message: 'x',
        turn: { images: [{ uploadId: IMAGE_A }, { uploadId: IMAGE_A }] },
      },
    ],
    [
      'one id in both arrays',
      'chat:start',
      {
        tabId: TAB,
        options: { files: [ref(IMAGE_A)], images: [{ uploadId: IMAGE_A }] },
      },
    ],
    [
      'chat:continue refs without a clientMessageId',
      'chat:continue',
      { tabId: TAB, sessionId: SESSION, files: [ref(FILE_A)] },
    ],
    [
      'chat:continue refs with an empty clientMessageId',
      'chat:continue',
      {
        tabId: TAB,
        sessionId: SESSION,
        clientMessageId: '',
        images: [{ uploadId: IMAGE_A }],
      },
    ],
    [
      'chat:start refs without a tabId',
      'chat:start',
      { options: { files: [ref(FILE_A)] } },
    ],
  ];

  it.each(refusedBeforeClaim)('%s', async (_name, method, params) => {
    await expect(rewrite(method, params)).resolves.toEqual({ ok: false });
    expect(claims.claimMessage).not.toHaveBeenCalled();
    expect(Object.values(claims.states())).toEqual([
      'pending',
      'pending',
      'pending',
      'pending',
    ]);
  });

  it('refuses refs when no upload store is wired', async () => {
    await expect(
      rewriteRemoteAttachments(
        'chat:start',
        { tabId: TAB, options: { files: [ref(FILE_A)] } },
        undefined,
        DEVICE,
      ),
    ).resolves.toEqual({ ok: false });
  });
});

describe('rewriteRemoteAttachments: store refusals and failures', () => {
  it('refuses a wrong-kind ref through the store with nothing claimed', async () => {
    for (const params of [
      { tabId: TAB, options: { images: [{ uploadId: FILE_A }] } },
      { tabId: TAB, options: { files: [ref(IMAGE_A)] } },
    ]) {
      await expect(rewrite('chat:start', params)).resolves.toEqual({
        ok: false,
      });
    }
    expect(claims.claimMessage).toHaveBeenCalledTimes(2);
    for (const { value } of claims.claimMessage.mock.results)
      expect(value).toEqual({ ok: false, reason: 'wrong-kind' });
    expect(claims.admissions).toEqual([]);
    expect(Object.values(claims.states())).not.toContain('claimed');
  });

  it('refuses a ref of another device or an unknown id', async () => {
    await addUpload(
      'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee',
      'file',
      Buffer.from('x'),
      undefined,
      'ref-other',
    );
    for (const id of [
      'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee',
      'ffffffff-ffff-4fff-8fff-ffffffffffff',
    ])
      await expect(
        rewrite('chat:start', { tabId: TAB, options: { files: [ref(id)] } }),
      ).resolves.toEqual({ ok: false });
    expect(claims.admissions).toEqual([]);
  });

  it('claims synchronously, so two concurrent calls with an overlapping ref cannot both hold it', async () => {
    const first = rewrite('chat:start', {
      tabId: TAB,
      options: { files: [ref(FILE_A)], images: [{ uploadId: IMAGE_A }] },
    });
    const second = rewrite('chat:continue', {
      tabId: TAB,
      sessionId: SESSION,
      clientMessageId: 'm',
      files: [ref(FILE_B), ref(FILE_A)],
    });
    // Both claims ran before either promise settled.
    expect(claims.claimMessage).toHaveBeenCalledTimes(2);
    expect(claims.claimMessage.mock.results[1]?.value).toEqual({
      ok: false,
      reason: 'not-pending',
    });
    await expect(second).resolves.toEqual({ ok: false });
    await expect(first).resolves.toMatchObject({ ok: true });
    expect(claims.states()[FILE_B]).toBe('pending');
  });

  it('releases the whole claim and refuses when an image cannot be read', async () => {
    await rm(path(IMAGE_B));
    const result = await rewrite('chat:start', {
      tabId: TAB,
      options: {
        files: [ref(FILE_A)],
        images: [{ uploadId: IMAGE_A }, { uploadId: IMAGE_B }],
      },
    });
    expect(result).toEqual({ ok: false });
    expect(claims.releasedClaims).toEqual(['claim-1']);
    expect(claims.releasedImages).toEqual([]);
    expect(claims.states()[FILE_A]).toBe('released');
  });

  it('releases the whole claim when an image upload has no media type', async () => {
    await addUpload(
      '99999999-9999-4999-8999-999999999999',
      'image',
      PNG,
      undefined,
    );
    const result = await rewrite('agent:sendMessage', {
      agentId: 'a',
      message: '',
      turn: { images: [{ uploadId: '99999999-9999-4999-8999-999999999999' }] },
    });
    expect(result).toEqual({ ok: false });
    expect(claims.releasedClaims).toEqual(['claim-1']);
  });

  it('releases the claim and refuses when admission is rejected', async () => {
    claims.admitResult = false;
    const result = await rewrite('chat:start', {
      tabId: TAB,
      options: { files: [ref(FILE_A)] },
    });
    expect(result).toEqual({ ok: false });
    expect(claims.releasedClaims).toEqual(['claim-1']);
    expect(claims.releasedImages).toEqual([]);
  });
});

describe('rewriteRemoteAttachments: upload root confinement before dispatch', () => {
  let outside: string;
  const SWAPPED = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee';

  /**
   * A device directory swapped for a symlink to a directory outside the
   * root that holds a same-named file, before the initial dispatch.
   */
  async function swappedUpload(kind: Kind, bytes: Buffer, mediaType?: string) {
    await mkdir(join(outside, 'dev'));
    await writeFile(join(outside, 'dev', `${SWAPPED}.bin`), bytes);
    await symlink(join(outside, 'dev'), join(dir, 'dev'), 'dir');
    claims.uploads.set(SWAPPED, {
      kind,
      deviceRef: `ref-${DEVICE}`,
      state: 'pending',
      path: join(dir, 'dev', `${SWAPPED}.bin`),
      size: bytes.length,
      ...(mediaType === undefined ? {} : { mediaType }),
    });
  }
  beforeEach(async () => {
    outside = await mkdtemp(join(tmpdir(), 'ptah-attachment-outside-'));
  });
  afterEach(() => rm(outside, { recursive: true, force: true }));

  it('refuses a file ref under a symlinked device directory and releases the claim', async () => {
    await swappedUpload('file', Buffer.from('outside'));
    const result = await rewrite('chat:start', {
      tabId: TAB,
      options: { files: [ref(FILE_A), ref(SWAPPED)] },
    });
    expect(result).toEqual({ ok: false });
    expect(claims.resolveUploadPath).toHaveBeenCalledWith(
      join(dir, 'dev', `${SWAPPED}.bin`),
    );
    expect(claims.releasedClaims).toEqual(['claim-1']);
    expect(claims.releasedImages).toEqual([]);
    expect(claims.states()[SWAPPED]).toBe('released');
    expect(claims.states()[FILE_A]).toBe('released');
  });

  it('refuses an image ref under a symlinked device directory and releases the claim', async () => {
    await swappedUpload('image', PNG, 'image/png');
    const result = await rewrite('agent:sendMessage', {
      agentId: 'a',
      message: '',
      turn: { files: [ref(FILE_A)], images: [{ uploadId: SWAPPED }] },
    });
    expect(result).toEqual({ ok: false });
    expect(claims.resolveUploadPath).toHaveBeenCalledWith(
      join(dir, 'dev', `${SWAPPED}.bin`),
    );
    expect(claims.releasedClaims).toEqual(['claim-1']);
    expect(claims.releasedImages).toEqual([]);
    expect(claims.states()[SWAPPED]).toBe('released');
  });

  it('checks every claimed path of a clean claim and still dispatches it', async () => {
    const result = await rewrite('chat:continue', {
      sessionId: SESSION,
      tabId: TAB,
      prompt: 'p',
      clientMessageId: 'msg-1',
      files: [ref(FILE_A)],
      images: [{ uploadId: IMAGE_A }],
    });
    expect(result).toMatchObject({
      ok: true,
      claimId: 'claim-1',
      params: {
        files: [path(FILE_A)],
        images: [inline(PNG, 'image/png')],
      },
    });
    expect(claims.resolveUploadPath.mock.calls.map(([p]) => p).sort()).toEqual(
      [path(FILE_A), path(IMAGE_A)].sort(),
    );
    expect(claims.releasedClaims).toEqual([]);
    expect(claims.releasedImages).toEqual(['claim-1']);
  });
});
