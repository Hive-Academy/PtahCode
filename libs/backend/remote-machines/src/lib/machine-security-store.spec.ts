import { promises as fs } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import {
  MACHINE_SECURITY_VERSION,
  MachineSecurityStore,
  MachineSecurityStoreBlockedError,
  type MachineSecurityRecord,
} from './machine-security-store';

const unpaired: MachineSecurityRecord = {
  profile: { preset: 'strict', overrides: {} },
};

const endpoint = {
  alias: 'gatsby',
  host: 'gatsby.example.test',
  port: 22,
  user: 'operator',
  pinRef: 'pin-gatsby',
};
const cleanup = {
  operationId: 'attempt-1',
  endpoint,
  tag: 'gatsby-key',
  publicKey: 'ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAI' + 'A'.repeat(43),
};

let root: string;
let path: string;
let store: MachineSecurityStore;

beforeEach(async () => {
  root = await fs.mkdtemp(join(tmpdir(), 'machine-security-'));
  path = join(root, 'private', 'machine-security.json');
  store = new MachineSecurityStore(path);
});

afterEach(async () => {
  await fs.rm(root, { recursive: true, force: true });
});

it('distinguishes legacy absence from an unpaired record and isolates concurrent machine updates', async () => {
  await expect(store.read('gatsby')).resolves.toBeUndefined();
  await Promise.all([
    store.update('gatsby', () => unpaired),
    store.update('horus', () => ({
      profile: { preset: 'trusted-lan', overrides: {} },
    })),
  ]);

  await expect(store.read('gatsby')).resolves.toEqual(unpaired);
  await expect(store.read('horus')).resolves.toHaveProperty(
    'profile.preset',
    'trusted-lan',
  );
  await expect(store.read('chappie')).resolves.toBeUndefined();
  expect(JSON.parse(await fs.readFile(path, 'utf8'))).toHaveProperty(
    'version',
    MACHINE_SECURITY_VERSION,
  );
  expect((await fs.stat(dirname(path))).mode & 0o777).toBe(0o700);
  expect((await fs.stat(path)).mode & 0o777).toBe(0o600);
});

it('preserves published bytes and remains writable after an interrupted replacement', async () => {
  await store.update('gatsby', () => unpaired);
  const previous = await fs.readFile(path);
  const rename = jest
    .fn(fs.rename)
    .mockRejectedValueOnce(new Error('rename interrupted'));
  const interrupted = new MachineSecurityStore(path, { ...fs, rename });

  await expect(
    interrupted.update('gatsby', () => ({
      ...unpaired,
      pendingCleanup: cleanup,
    })),
  ).rejects.toThrow('rename interrupted');
  expect(await fs.readFile(path)).toEqual(previous);
  expect(await fs.readdir(dirname(path))).toEqual(['machine-security.json']);

  await interrupted.update('gatsby', () => ({
    ...unpaired,
    pendingCleanup: cleanup,
  }));
  await expect(
    new MachineSecurityStore(path).read('gatsby'),
  ).resolves.toHaveProperty('pendingCleanup', cleanup);
});

it('reports failed temporary file cleanup and preserves the write rejection', async () => {
  const writeError = new Error('rename interrupted');
  const interrupted = new MachineSecurityStore(path, {
    ...fs,
    rename: jest.fn().mockRejectedValueOnce(writeError),
    unlink: jest.fn().mockRejectedValueOnce(new Error('private cleanup detail')),
  });
  const log = jest.spyOn(console, 'error').mockImplementation(() => undefined);
  try {
    await expect(interrupted.update('gatsby', () => unpaired)).rejects.toBe(
      writeError,
    );
    await expect(store.read('gatsby')).resolves.toBeUndefined();
    expect(log.mock.calls).toEqual([
      ['[MachineSecurityStore] Failed to remove a temporary security file'],
    ]);
  } finally {
    log.mockRestore();
  }
});

it.each([
  '{"version":2,"records":{}}',
  '{incomplete',
  '{"version":1,"records":{"gatsby":{"profile":{"preset":"invalid","overrides":{}}}}}',
  '{"version":1,"records":{"__proto__":{}}}',
  JSON.stringify({
    version: 1,
    records: {
      gatsby: {
        ...unpaired,
        credential: { committedSlot: 'same', pending: { slot: 'same' } },
      },
    },
  }),
])(
  'blocks invalid sibling data and preserves its bytes (%s)',
  async (source) => {
    await fs.mkdir(dirname(path));
    await fs.writeFile(path, source);
    await expect(store.read('horus')).rejects.toBeInstanceOf(
      MachineSecurityStoreBlockedError,
    );
    await expect(store.update('horus', () => unpaired)).rejects.toBeInstanceOf(
      MachineSecurityStoreBlockedError,
    );
    await expect(store.reconcile(new Set())).rejects.toBeInstanceOf(
      MachineSecurityStoreBlockedError,
    );
    expect(await fs.readFile(path, 'utf8')).toBe(source);
  },
);

it('recovers a staged slot alongside the previous active slot and never retires the committed slot as pending', async () => {
  const credential = {
    committedSlot: 'old-slot',
    pending: { slot: 'new-slot', issuedId: 'issued-id' },
  };
  await store.update('gatsby', () => ({ ...unpaired, credential }));
  const reopened = new MachineSecurityStore(path);
  const live = new Set(['gatsby']);
  expect((await reopened.reconcile(live)).get('gatsby')?.credential).toEqual(
    credential,
  );
  await expect(
    reopened.commitCredential('gatsby', 'stale-slot'),
  ).rejects.toThrow(/no longer pending/);
  await reopened.commitCredential('gatsby', 'new-slot');
  await reopened.commitCredential('gatsby', 'new-slot');

  const committed = new MachineSecurityStore(path);
  expect((await committed.reconcile(live)).size).toBe(0);
  expect((await committed.read('gatsby'))?.credential).toEqual({
    committedSlot: 'new-slot',
  });
});

it('retires clean orphans and keeps pending orphan intents bound to the original endpoint and public key', async () => {
  await store.update('clean-orphan', () => unpaired);
  await store.update('gatsby', () => ({
    ...unpaired,
    pin: {
      endpoint,
      fingerprint: 'SHA256:' + 'A'.repeat(43),
      verifiedBy: 'paste',
    },
    tunnelKey: cleanup,
    pendingCleanup: cleanup,
  }));
  const reopened = new MachineSecurityStore(path);
  const pending = await reopened.reconcile(new Set());
  expect(pending.get('gatsby')?.pendingCleanup).toEqual(cleanup);
  expect(await reopened.read('clean-orphan')).toBeUndefined();
  expect((await reopened.read('gatsby'))?.tunnelKey).toEqual(cleanup);

  await reopened.update(
    'gatsby',
    (record) => record && { ...record, pendingCleanup: undefined },
  );
  expect((await reopened.reconcile(new Set())).size).toBe(0);
  expect(await reopened.read('gatsby')).toBeUndefined();
});

it('reads the published journal after a crash leaves an unpublished temp file', async () => {
  await store.update('gatsby', () => ({
    ...unpaired,
    pendingCleanup: cleanup,
  }));
  await fs.writeFile(
    join(dirname(path), '.machine-security-interrupted.tmp'),
    '{partial',
    {
      mode: 0o600,
    },
  );
  const reopened = new MachineSecurityStore(path);
  expect(
    (await reopened.reconcile(new Set())).get('gatsby')?.pendingCleanup,
  ).toEqual(cleanup);
});
