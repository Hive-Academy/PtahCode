import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { CloneDestinationStore } from './clone-destination';

describe('CloneDestinationStore', () => {
  let root: string;

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'ptah-dest-'));
  });

  afterEach(() => {
    rmSync(root, { recursive: true, force: true });
  });

  it('replaces older grants on new pick, expires on window invalidation, and refuses other windows', async () => {
    const store = new CloneDestinationStore();
    const firstDir = join(root, 'first');
    const secondDir = join(root, 'second');
    mkdirSync(firstDir);
    mkdirSync(secondDir);

    const picker = {
      chooseDirectory: jest
        .fn<Promise<string | null>, [number]>()
        .mockResolvedValueOnce(firstDir)
        .mockResolvedValueOnce(null)
        .mockResolvedValueOnce(secondDir),
    };

    const first = await store.chooseDestination(1, picker);
    expect(first).toEqual({
      ok: true,
      value: { destinationId: expect.any(String), parentPath: firstDir },
    });
    if (!first.ok || !first.value) throw new Error('Expected first grant');

    // Dismissed picker returns null and keeps existing grant.
    expect(await store.chooseDestination(1, picker)).toEqual({
      ok: true,
      value: null,
    });

    const second = await store.chooseDestination(1, picker);
    if (!second.ok || !second.value) throw new Error('Expected second grant');

    expect(
      await store.verifyDestination({
        destinationId: first.value.destinationId,
        ownerWindowId: 1,
        expectedChildPath: join(firstDir, 'repo'),
        repository: { owner: 'octo', name: 'repo' },
      }),
    ).toEqual({ ok: false, failure: { code: 'destination-expired' } });

    expect(
      await store.verifyDestination({
        destinationId: second.value.destinationId,
        ownerWindowId: 2,
        expectedChildPath: join(secondDir, 'repo'),
        repository: { owner: 'octo', name: 'repo' },
      }),
    ).toEqual({ ok: false, failure: { code: 'destination-expired' } });

    store.invalidateWindow(1);
    expect(
      await store.verifyDestination({
        destinationId: second.value.destinationId,
        ownerWindowId: 1,
        expectedChildPath: join(secondDir, 'repo'),
        repository: { owner: 'octo', name: 'repo' },
      }),
    ).toEqual({ ok: false, failure: { code: 'destination-expired' } });
  });

  it('rejects parent directory substitution, symlink substitution, and non-writable parents', async () => {
    const store = new CloneDestinationStore();
    const parent = join(root, 'parent');
    const decoy = join(root, 'decoy');
    mkdirSync(parent);
    mkdirSync(decoy);

    const pick = await store.chooseDestination(1, {
      chooseDirectory: async () => parent,
    });
    if (!pick.ok || !pick.value) throw new Error('Expected grant');

    // Substitute parent with a symlink to decoy.
    // The old directory stays, so its inode number cannot come back.
    renameSync(parent, join(root, 'old-parent'));
    symlinkSync(decoy, parent);
    expect(
      await store.verifyDestination({
        destinationId: pick.value.destinationId,
        ownerWindowId: 1,
        expectedChildPath: join(parent, 'repo'),
        repository: { owner: 'octo', name: 'repo' },
      }),
    ).toEqual({ ok: false, failure: { code: 'destination-expired' } });

    // Replace symlink with a brand new directory at the same path (different dev/ino).
    rmSync(parent);
    mkdirSync(parent);
    expect(
      await store.verifyDestination({
        destinationId: pick.value.destinationId,
        ownerWindowId: 1,
        expectedChildPath: join(parent, 'repo'),
        repository: { owner: 'octo', name: 'repo' },
      }),
    ).toEqual({ ok: false, failure: { code: 'destination-expired' } });

    // Pick again, then swap an ancestor via rename+symlink to test parent-chain substitution.
    const wrapper = join(root, 'wrapper');
    const nested = join(wrapper, 'nested');
    mkdirSync(nested, { recursive: true });
    const nestedPick = await store.chooseDestination(1, {
      chooseDirectory: async () => nested,
    });
    if (!nestedPick.ok || !nestedPick.value) throw new Error('Expected grant');

    const altWrapper = join(root, 'alt-wrapper');
    mkdirSync(join(altWrapper, 'nested'), { recursive: true });
    renameSync(wrapper, join(root, 'old-wrapper'));
    symlinkSync(altWrapper, wrapper);
    expect(
      await store.verifyDestination({
        destinationId: nestedPick.value.destinationId,
        ownerWindowId: 1,
        expectedChildPath: join(nested, 'repo'),
        repository: { owner: 'octo', name: 'repo' },
      }),
    ).toEqual({ ok: false, failure: { code: 'destination-expired' } });

    // Non-writable parent (if not running as root).
    if (process.getuid?.() !== 0) {
      const ro = join(root, 'readonly');
      mkdirSync(ro);
      const roPick = await store.chooseDestination(1, {
        chooseDirectory: async () => ro,
      });
      if (!roPick.ok || !roPick.value) throw new Error('Expected grant');
      chmodSync(ro, 0o500);
      try {
        expect(
          await store.verifyDestination({
            destinationId: roPick.value.destinationId,
            ownerWindowId: 1,
            expectedChildPath: join(ro, 'repo'),
            repository: { owner: 'octo', name: 'repo' },
          }),
        ).toEqual({ ok: false, failure: { code: 'destination-not-writable' } });
      } finally {
        chmodSync(ro, 0o700);
      }
    }
  });

  it('returns target-changed when displayed path mismatches and target-exists for existing file, empty dir, or dangling symlink', async () => {
    const store = new CloneDestinationStore();
    const parent = join(root, 'parent');
    mkdirSync(parent);
    const pick = await store.chooseDestination(1, {
      chooseDirectory: async () => parent,
    });
    if (!pick.ok || !pick.value) throw new Error('Expected grant');

    expect(
      await store.verifyDestination({
        destinationId: pick.value.destinationId,
        ownerWindowId: 1,
        expectedChildPath: join(parent, 'old-name'),
        repository: { owner: 'Octo', name: 'New-Name' },
      }),
    ).toEqual({
      ok: false,
      failure: {
        code: 'target-changed',
        repository: { owner: 'Octo', name: 'New-Name' },
        childPath: join(parent, 'New-Name'),
      },
    });

    // Empty folder
    const emptyTarget = join(parent, 'empty-repo');
    mkdirSync(emptyTarget);
    expect(
      await store.verifyDestination({
        destinationId: pick.value.destinationId,
        ownerWindowId: 1,
        expectedChildPath: emptyTarget,
        repository: { owner: 'octo', name: 'empty-repo' },
      }),
    ).toEqual({
      ok: false,
      failure: { code: 'target-exists', childPath: emptyTarget },
    });

    // Regular file
    const fileTarget = join(parent, 'file-repo');
    writeFileSync(fileTarget, 'x');
    expect(
      await store.verifyDestination({
        destinationId: pick.value.destinationId,
        ownerWindowId: 1,
        expectedChildPath: fileTarget,
        repository: { owner: 'octo', name: 'file-repo' },
      }),
    ).toEqual({
      ok: false,
      failure: { code: 'target-exists', childPath: fileTarget },
    });

    // Dangling symlink
    const linkTarget = join(parent, 'link-repo');
    symlinkSync(join(root, 'does-not-exist'), linkTarget);
    expect(
      await store.verifyDestination({
        destinationId: pick.value.destinationId,
        ownerWindowId: 1,
        expectedChildPath: linkTarget,
        repository: { owner: 'octo', name: 'link-repo' },
      }),
    ).toEqual({
      ok: false,
      failure: { code: 'target-exists', childPath: linkTarget },
    });
  });

  it('returns destination-expired if grant is invalidated while verifyDestination awaits (M6)', async () => {
    const store = new CloneDestinationStore();
    const parent = join(root, 'parent-m6');
    mkdirSync(parent);
    const pick = await store.chooseDestination(1, {
      chooseDirectory: async () => parent,
    });
    if (!pick.ok || !pick.value) throw new Error('Expected grant');

    const pending = store.verifyDestination({
      destinationId: pick.value.destinationId,
      ownerWindowId: 1,
      expectedChildPath: join(parent, 'repo'),
      repository: { owner: 'octo', name: 'repo' },
    });
    store.invalidateWindow(1);
    expect(await pending).toEqual({
      ok: false,
      failure: { code: 'destination-expired' },
    });
  });
});
