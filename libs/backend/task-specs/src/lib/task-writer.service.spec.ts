import * as fsPromises from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'path';
import type { IFileSystemProvider } from '@ptah-extension/platform-core';
import { createMockFileSystemProvider } from '@ptah-extension/platform-core/testing';
import type { Logger } from '@ptah-extension/vscode-core';
import { CARRIER_BANNER } from '@ptah-extension/shared';
import { normalizeWorkspaceRoot } from './normalize-workspace-root';
import * as idAllocator from './id-allocator';
import { NoOpTaskIndexNotifier } from './task-index.port';
import {
  NoOpTaskFolderVisibility,
  type ITaskFolderVisibility,
} from './task-folder-visibility.port';
import { parseTaskFile } from './task-frontmatter';
import { TaskWriterService } from './task-writer.service';

function makeLogger(): Logger {
  return {
    debug: jest.fn(),
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
  } as unknown as Logger;
}

const ROOT = 'd:/tmp/ws-writer';
const YEAR = new Date().getFullYear();

function specsDir(): string {
  return path.join(normalizeWorkspaceRoot(ROOT), '.ptah', 'specs');
}

/**
 * A fake {@link ITaskFolderVisibility} that answers with a fixed list and
 * counts its calls.
 *
 * The count is the assertion, not a diagnostic: `listBeyondWorkspace` may spawn
 * up to three git processes, so calling it once per retry ATTEMPT rather than
 * once per `create` would put fifteen git round-trips on a user-initiated
 * create — and no behavioural assertion could tell the two apart.
 */
function fakeVisibility(names: readonly string[]) {
  const calls: string[] = [];
  const port: ITaskFolderVisibility = {
    async listBeyondWorkspace(workspaceRoot: string) {
      calls.push(workspaceRoot);
      return names;
    },
    async describeWorktrees() {
      return { listed: false, worktrees: [] };
    },
  };
  return { port, calls: () => calls.length };
}

function makeWriter(visibility: ITaskFolderVisibility = new NoOpTaskFolderVisibility()) {
  const fs = createMockFileSystemProvider();
  const writer = new TaskWriterService(
    fs,
    makeLogger(),
    new NoOpTaskIndexNotifier(),
    visibility,
  );
  return { fs, writer };
}

it('serializes two host writers through the carrier commit so only one claims the transition', async () => {
  const { fs, writer } = makeWriter();
  const other = new TaskWriterService(
    fs,
    makeLogger(),
    new NoOpTaskIndexNotifier(),
    new NoOpTaskFolderVisibility(),
  );
  const created = await writer.create(ROOT, { title: 'Transition', type: 'FEATURE' });
  if (!created.success) throw new Error('Could not create task fixture');
  const taskId = created.task.id;
  const writeFile = fs.writeFile.bind(fs);
  let allowCommit!: () => void;
  const pause = new Promise<void>((resolve) => { allowCommit = resolve; });
  let atCommit!: () => void;
  const committing = new Promise<void>((resolve) => { atCommit = resolve; });
  jest.spyOn(fs, 'writeFile').mockImplementationOnce(async (file, content) => {
    atCommit();
    await pause;
    return writeFile(file, content);
  });
  const first = writer.updateStatus(ROOT, taskId, 'in_progress');
  await committing;

  const reads = jest.spyOn(fs, 'readFile');
  reads.mockClear();
  const second = other.updateMetadata(ROOT, taskId, { status: 'in_progress' });
  await new Promise<void>((resolve) => setImmediate(resolve));
  const readsBeforeCommit = reads.mock.calls.length;
  allowCommit();

  expect(readsBeforeCommit).toBe(0);
  await expect(first).resolves.toMatchObject({
    success: true, previousStatus: 'backlog', committedStatus: 'in_progress',
  });
  await expect(second).resolves.toMatchObject({
    success: true, previousStatus: 'in_progress', committedStatus: 'in_progress',
  });
});

describe('TaskWriterService.create', () => {
  it('creates a round-trip-valid task.md with zero issues', async () => {
    const { writer } = makeWriter();

    const result = await writer.create(ROOT, {
      title: 'First task',
      type: 'FEATURE',
    });

    expect(result.success).toBe(true);
    if (!result.success) return;
    expect(result.task.id).toMatch(/^TASK_\d{4}_\d{3,}_[0-9a-f]{4}$/);
    expect(result.task.id).toMatch(new RegExp(`^TASK_${YEAR}_001_`));
    expect(result.task.status).toBe('backlog');
    expect(result.task.type).toBe('FEATURE');
    expect(result.task.frontmatterValid).toBe(true);
    expect(result.task.validationIssues).toHaveLength(0);
  });

  it('renders a pointer body — banner + summary + ./context.md, never prose', async () => {
    const { fs, writer } = makeWriter();

    const created = await writer.create(ROOT, {
      title: 'Pointer body task',
      type: 'FEATURE',
      description: 'This description belongs in context.md, not the carrier.',
    });
    expect(created.success).toBe(true);
    if (!created.success) return;

    const raw = await fs.readFile(
      path.join(specsDir(), created.task.id, 'task.md'),
    );
    const parsed = parseTaskFile(created.task.id, raw);
    expect(parsed.kind).toBe('task');
    if (parsed.kind !== 'task') return;

    // The new carrier body contract (TASK_2026_179 step 4): a banner that warns
    // the reader off, a one-line summary, and an explicit pointer to the prose.
    expect(parsed.body).toContain(CARRIER_BANNER);
    expect(parsed.body).toContain('./context.md');
    // The old prose-section body is gone for good.
    expect(parsed.body).not.toContain('## Description');
  });

  it('re-allocates past pre-existing colliding folders instead of failing (3 collisions → 4th id wins)', async () => {
    const { fs, writer } = makeWriter();
    // Occupy 001..003 so the first three allocation candidates are taken. The
    // folders exist but hold no carrier, so a plain `readDirectory` scan sees
    // them and the allocator must walk past all three.
    for (const n of ['001', '002', '003']) {
      await fs.createDirectory(path.join(specsDir(), `TASK_${YEAR}_${n}`));
    }

    const result = await writer.create(ROOT, { title: 'four', type: 'BUGFIX' });

    expect(result.success).toBe(true);
    if (!result.success) return;
    expect(result.task.id).toMatch(/^TASK_\d{4}_\d{3,}_[0-9a-f]{4}$/);
    expect(result.task.id).toMatch(new RegExp(`^TASK_${YEAR}_004_`));
  });

  it('claims the folder with the exclusive-create CAS, never a recursive createDirectory', async () => {
    const { fs, writer } = makeWriter();

    const result = await writer.create(ROOT, { title: 'cas', type: 'FEATURE' });
    expect(result.success).toBe(true);
    if (!result.success) return;

    const claimed = path.join(specsDir(), result.task.id);
    expect(fs.createDirectoryExclusive).toHaveBeenCalledWith(claimed);
    // `createDirectory` may only ever be used for the `.ptah/specs` parent —
    // never for the task folder itself, because it is recursive and tolerates
    // EEXIST, so it cannot detect a concurrent winner.
    expect(fs.createDirectory).not.toHaveBeenCalledWith(claimed);
  });

  it('returns a TYPED ID_ALLOCATION_EXHAUSTED error after 5 consecutive collisions, writing nothing', async () => {
    const { fs, writer } = makeWriter();

    // A permanently contended filesystem: every claim loses. This models the
    // pathological case R6 names — a stale scan that keeps proposing an id
    // somebody else already owns.
    fs.createDirectoryExclusive.mockImplementation(async (target: string) => {
      const err = new Error(`EEXIST: file already exists, mkdir '${target}'`);
      (err as NodeJS.ErrnoException).code = 'EEXIST';
      throw err;
    });
    fs.writeFile.mockClear();

    const result = await writer.create(ROOT, {
      title: 'doomed',
      type: 'FEATURE',
    });

    expect(result.success).toBe(false);
    if (result.success) return;
    // Typed, not a bare throw — the caller can tell "retry" from "broken".
    expect(result.error.code).toBe('ID_ALLOCATION_EXHAUSTED');
    // Bounded: exactly 5 attempts, no unbounded spin.
    expect(fs.createDirectoryExclusive).toHaveBeenCalledTimes(5);
    // And nothing was written anywhere.
    expect(fs.writeFile).not.toHaveBeenCalled();
  });

  it('rejects an empty title', async () => {
    const { writer } = makeWriter();
    const result = await writer.create(ROOT, { title: '  ', type: 'FEATURE' });
    expect(result.success).toBe(false);
    if (result.success) return;
    expect(result.error.code).toBe('INVALID_PARAMS');
  });
});

/**
 * The cross-checkout union (TASK_2026_403).
 *
 * `create` used to allocate from ONE directory listing — this checkout's own
 * `.ptah/specs`. A sibling worktree's folders and a branch already pushed to
 * `origin/main` were both invisible, so two checkouts of the same repository
 * minted the same `TASK_YYYY_NNN` and the second one to be committed silently
 * won. These four cases pin the fix and its cost.
 */
describe('TaskWriterService.create — allocates against the cross-checkout union', () => {
  it('walks past a number only the EXTERNAL half can see', async () => {
    const visibility = fakeVisibility([`TASK_${YEAR}_402_ab12`]);
    const { fs, writer } = makeWriter(visibility.port);
    // The local half is far behind: on its own it would allocate `_002`.
    await fs.createDirectory(path.join(specsDir(), `TASK_${YEAR}_001`));

    const result = await writer.create(ROOT, { title: 'union', type: 'FEATURE' });

    expect(result.success).toBe(true);
    if (!result.success) return;
    expect(result.task.id).toMatch(new RegExp(`^TASK_${YEAR}_403_[0-9a-f]{4}$`));
  });

  it('an empty external half leaves allocation exactly as the local scan had it', async () => {
    const visibility = fakeVisibility([]);
    const { fs, writer } = makeWriter(visibility.port);
    await fs.createDirectory(path.join(specsDir(), `TASK_${YEAR}_001`));

    const result = await writer.create(ROOT, { title: 'local', type: 'FEATURE' });

    expect(result.success).toBe(true);
    if (!result.success) return;
    expect(result.task.id).toMatch(new RegExp(`^TASK_${YEAR}_002_[0-9a-f]{4}$`));
    expect(visibility.calls()).toBe(1);
  });

  it('asks the visibility port ONCE across a 3-attempt retry while re-scanning locally each time', async () => {
    const visibility = fakeVisibility([]);
    const { fs, writer } = makeWriter(visibility.port);

    // Two lost races, then a win. The local re-scan is what makes the retry
    // converge; the external half cannot change inside the loop.
    let claims = 0;
    const realExclusive = fs.createDirectoryExclusive.getMockImplementation();
    if (!realExclusive) throw new Error('mock createDirectoryExclusive missing');
    fs.createDirectoryExclusive.mockImplementation(async (target: string) => {
      if (++claims <= 2) {
        const err = new Error(`EEXIST: file already exists, mkdir '${target}'`);
        (err as NodeJS.ErrnoException).code = 'EEXIST';
        throw err;
      }
      return realExclusive(target);
    });

    const result = await writer.create(ROOT, { title: 'retry', type: 'BUGFIX' });

    expect(result.success).toBe(true);
    expect(claims).toBe(3);
    // Three local scans...
    const localScans = fs.readDirectory.mock.calls.filter(
      ([target]) => target === specsDir(),
    );
    expect(localScans).toHaveLength(3);
    // ...and exactly one git-backed lookup.
    expect(visibility.calls()).toBe(1);
  });

  it('draws a FRESH suffix on every attempt', async () => {
    const { fs, writer } = makeWriter();

    // One lost race, then a win. A reused suffix would re-propose the identical
    // id and lose the same race again; a fresh draw resolves the EEXIST even
    // when the numeric sequence is unchanged.
    let claims = 0;
    const attempted: string[] = [];
    const realExclusive = fs.createDirectoryExclusive.getMockImplementation();
    if (!realExclusive) throw new Error('mock createDirectoryExclusive missing');
    fs.createDirectoryExclusive.mockImplementation(async (target: string) => {
      attempted.push(path.basename(target));
      if (++claims === 1) {
        const err = new Error(`EEXIST: file already exists, mkdir '${target}'`);
        (err as NodeJS.ErrnoException).code = 'EEXIST';
        throw err;
      }
      return realExclusive(target);
    });

    const result = await writer.create(ROOT, { title: 'fresh', type: 'BUGFIX' });

    expect(result.success).toBe(true);
    expect(attempted).toHaveLength(2);
    const suffixes = attempted.map((id) => id.slice(id.lastIndexOf('_') + 1));
    // Two independent draws over 65 536 values collide once in 65 536 runs.
    // That residual is the property itself, not a flaw in the assertion: any
    // seam that made it deterministic would stop testing the real generator.
    expect(suffixes[0]).not.toBe(suffixes[1]);
    for (const suffix of suffixes) expect(suffix).toMatch(/^[0-9a-f]{4}$/);
  });
});

describe('TaskWriterService.adoptFolder', () => {
  it('gives a carrier-less folder a task.md keyed on the FOLDER NAME', async () => {
    const { fs, writer } = makeWriter();
    await fs.createDirectory(path.join(specsDir(), 'TASK_2026_155'));

    const result = await writer.adoptFolder(ROOT, 'TASK_2026_155', {
      title: 'Adopted task',
      type: 'REFACTORING',
      status: 'done',
      statusInferred: true,
    });

    expect(result.success).toBe(true);
    if (!result.success) return;
    expect(result.task.id).toBe('TASK_2026_155');
    expect(result.task.status).toBe('done');

    const raw = await fs.readFile(
      path.join(specsDir(), 'TASK_2026_155', 'task.md'),
    );
    expect(raw).toContain('status_inferred: true');
  });

  it('ABORTS on an existing carrier and never reaches the id allocator', async () => {
    const { fs, writer } = makeWriter();
    const created = await writer.create(ROOT, {
      title: 'already here',
      type: 'FEATURE',
    });
    expect(created.success).toBe(true);
    if (!created.success) return;

    // The allocator is a pure module function, so spy on the module export —
    // this is the assertion the task hinges on: adoption must have NO path
    // into id allocation, not merely "usually not take one".
    const allocSpy = jest.spyOn(idAllocator, 'allocateTaskId');
    fs.writeFile.mockClear();

    const result = await writer.adoptFolder(ROOT, created.task.id, {
      title: 'trying to re-adopt',
      type: 'BUGFIX',
      status: 'backlog',
      statusInferred: true,
    });

    expect(result.success).toBe(false);
    if (result.success) return;
    expect(result.error.code).toBe('CARRIER_EXISTS');
    expect(allocSpy).not.toHaveBeenCalled();
    // The existing carrier is untouched.
    expect(fs.writeFile).not.toHaveBeenCalled();

    allocSpy.mockRestore();
  });

  it('returns FOLDER_NOT_FOUND rather than creating anything for a missing folder', async () => {
    const { fs, writer } = makeWriter();
    const allocSpy = jest.spyOn(idAllocator, 'allocateTaskId');

    const result = await writer.adoptFolder(ROOT, 'TASK_2026_404', {
      title: 'nope',
      type: 'FEATURE',
      status: 'backlog',
    });

    expect(result.success).toBe(false);
    if (result.success) return;
    expect(result.error.code).toBe('FOLDER_NOT_FOUND');
    expect(allocSpy).not.toHaveBeenCalled();
    expect(fs.createDirectory).not.toHaveBeenCalled();
    expect(fs.createDirectoryExclusive).not.toHaveBeenCalled();

    allocSpy.mockRestore();
  });
});

describe('TaskWriterService.updateStatus', () => {
  it('preserves the body while refreshing status + updated', async () => {
    const { fs, writer } = makeWriter();
    const created = await writer.create(ROOT, {
      title: 'Body task',
      type: 'FEATURE',
      description: 'Keep this body intact.',
    });
    expect(created.success).toBe(true);
    if (!created.success) return;
    const id = created.task.id;
    const carrier = path.join(specsDir(), id, 'task.md');

    // Body = everything after the closing `---` of the frontmatter block. The
    // whole body must survive byte-for-byte across a status transition.
    // The opening `---` sits at index 0 with no newline before it, so the FIRST
    // `\n---\n` is the closing fence.
    const before = await fs.readFile(carrier);
    const fence = '\n---\n';
    const body = before.slice(before.indexOf(fence) + fence.length);
    expect(body).toContain(CARRIER_BANNER);
    expect(body).toContain('./context.md');

    // `updated` is stamped as `new Date().toISOString()` — millisecond
    // resolution. Against the in-memory fs, create + updateStatus can both
    // land inside the SAME millisecond, and the `not.toBe` below then fails
    // on a correct writer. Cross a millisecond boundary deliberately.
    await new Promise((r) => setTimeout(r, 5));

    const result = await writer.updateStatus(ROOT, id, 'in_progress');

    expect(result.success).toBe(true);
    if (!result.success) return;
    expect(result.task.status).toBe('in_progress');

    const after = await fs.readFile(carrier);
    expect(after.endsWith(body)).toBe(true);
    const reparsed = parseTaskFile(id, after);
    expect(reparsed.kind).toBe('task');
    if (reparsed.kind !== 'task') return;
    expect(reparsed.task.status).toBe('in_progress');
    expect(reparsed.task.updated).not.toBe(created.task.updated);
  });

  it('returns TASK_NOT_FOUND for a missing folder', async () => {
    const { writer } = makeWriter();
    const result = await writer.updateStatus(ROOT, 'TASK_2026_999', 'done');
    expect(result.success).toBe(false);
    if (result.success) return;
    expect(result.error.code).toBe('TASK_NOT_FOUND');
  });

  it('returns TASK_EXCLUDED for an invalid-frontmatter carrier', async () => {
    const { fs, writer } = makeWriter();
    const carrier = path.join(specsDir(), 'TASK_2026_500', 'task.md');
    await fs.writeFile(carrier, '---\nstatus: wip\ntitle: bad\n---\nbody');

    const result = await writer.updateStatus(ROOT, 'TASK_2026_500', 'done');

    expect(result.success).toBe(false);
    if (result.success) return;
    expect(result.error.code).toBe('TASK_EXCLUDED');
  });

  it('returns TASK_CONFLICT and preserves the external write when the carrier changes mid-update', async () => {
    const { fs, writer } = makeWriter();
    const created = await writer.create(ROOT, {
      title: 'Contended task',
      type: 'FEATURE',
    });
    expect(created.success).toBe(true);
    if (!created.success) return;
    const id = created.task.id;
    const carrier = path.join(specsDir(), id, 'task.md');

    // Simulate the exact loss interleaving: an external whole-file write (an
    // agent's raw `Edit`, a second host) lands AFTER the writer takes its
    // snapshot but BEFORE it writes back.
    const external = await fs.readFile(carrier);
    const externalWrite = external.replace(
      'status: backlog',
      'status: blocked',
    );
    expect(externalWrite).not.toBe(external);

    const realReadFile = fs.readFile.getMockImplementation();
    if (!realReadFile) throw new Error('mock readFile implementation missing');
    let carrierReads = 0;
    fs.readFile.mockImplementation(async (target: string) => {
      const content = (await realReadFile(target)) as string;
      if (target === carrier && ++carrierReads === 1) {
        // The other writer commits between our snapshot read and our re-read.
        await fs.writeFile(carrier, externalWrite);
      }
      return content;
    });

    const result = await writer.updateStatus(ROOT, id, 'in_progress');

    expect(result.success).toBe(false);
    if (result.success) return;
    expect(result.error.code).toBe('TASK_CONFLICT');

    // The external write survives untouched — we refused rather than clobbered.
    fs.readFile.mockImplementation(realReadFile);
    const onDisk = await fs.readFile(carrier);
    expect(onDisk).toBe(externalWrite);
    const reparsed = parseTaskFile(id, onDisk);
    expect(reparsed.kind).toBe('task');
    if (reparsed.kind !== 'task') return;
    expect(reparsed.task.status).toBe('blocked');
  });

  it('notifies the index after mutating the file (write-order)', async () => {
    const fs = createMockFileSystemProvider();
    const notifier = new NoOpTaskIndexNotifier();
    const spy = jest.spyOn(notifier, 'applyFolderChange');
    const writer = new TaskWriterService(
      fs,
      makeLogger(),
      notifier,
      new NoOpTaskFolderVisibility(),
    );

    const created = await writer.create(ROOT, {
      title: 't',
      type: 'FEATURE',
    });
    expect(created.success).toBe(true);
    if (!created.success) return;

    await writer.updateStatus(ROOT, created.task.id, 'done');

    expect(spy).toHaveBeenCalledWith(
      normalizeWorkspaceRoot(ROOT),
      created.task.id,
    );
  });
});

describe('TaskWriterService carrier writes with notify: false (P3 hygiene batch)', () => {
  function makeNotifyingWriter() {
    const fs = createMockFileSystemProvider();
    const applyFolderChange = jest.fn(async () => undefined);
    const writer = new TaskWriterService(
      fs,
      makeLogger(),
      { applyFolderChange },
      new NoOpTaskFolderVisibility(),
    );
    return { fs, writer, applyFolderChange };
  }

  const BROKEN = '# Task: Broken carrier\n\n**Status:** in_progress\n\nBody stays.\n';
  const FIXED =
    '---\nstatus: in_progress\ntitle: Broken carrier\n---\n# Task: Broken carrier\n\nBody stays.\n';

  async function seed(fs: ReturnType<typeof createMockFileSystemProvider>, raw: string) {
    const folder = path.join(specsDir(), 'TASK_2026_900');
    await fs.createDirectory(folder);
    await fs.writeFile(path.join(folder, 'task.md'), raw);
    return path.join(folder, 'task.md');
  }

  it('replaceCarrier writes the replacement and skips the index notify when notify is false', async () => {
    const { fs, writer, applyFolderChange } = makeNotifyingWriter();
    const carrier = await seed(fs, BROKEN);

    const result = await writer.replaceCarrier(ROOT, 'TASK_2026_900', BROKEN, FIXED, { notify: false });

    expect(result.success).toBe(true);
    expect(await fs.readFile(carrier)).toBe(FIXED);
    expect(applyFolderChange).not.toHaveBeenCalled();
    expect(parseTaskFile('TASK_2026_900', FIXED).kind).toBe('task');
  });

  it('replaceCarrier notifies by default', async () => {
    const { fs, writer, applyFolderChange } = makeNotifyingWriter();
    await seed(fs, BROKEN);

    const result = await writer.replaceCarrier(ROOT, 'TASK_2026_900', BROKEN, FIXED);

    expect(result.success).toBe(true);
    expect(applyFolderChange).toHaveBeenCalledWith(normalizeWorkspaceRoot(ROOT), 'TASK_2026_900');
  });

  it('replaceCarrier refuses with TASK_CONFLICT when the carrier changed since preview', async () => {
    const { fs, writer } = makeNotifyingWriter();
    const carrier = await seed(fs, BROKEN + 'edited by hand\n');

    const result = await writer.replaceCarrier(ROOT, 'TASK_2026_900', BROKEN, FIXED, { notify: false });

    expect(result).toMatchObject({ success: false, error: { code: 'TASK_CONFLICT' } });
    expect(await fs.readFile(carrier)).toBe(BROKEN + 'edited by hand\n');
  });

  it('replaceCarrier refuses a replacement that would not parse, before any write', async () => {
    const { fs, writer } = makeNotifyingWriter();
    const carrier = await seed(fs, BROKEN);

    const result = await writer.replaceCarrier(ROOT, 'TASK_2026_900', BROKEN, BROKEN + 'x', { notify: false });

    expect(result).toMatchObject({ success: false, error: { code: 'INVALID_CARRIER' } });
    expect(await fs.readFile(carrier)).toBe(BROKEN);
  });

  it('replaceCarrier refuses a folder name that is not a single path segment', async () => {
    const { writer } = makeNotifyingWriter();

    const result = await writer.replaceCarrier(ROOT, '../escape', BROKEN, FIXED);

    expect(result).toMatchObject({ success: false, error: { code: 'INVALID_PARAMS' } });
  });

  it('replaceCarrier reports TASK_NOT_FOUND when the folder has no carrier', async () => {
    const { fs, writer } = makeNotifyingWriter();
    await fs.createDirectory(path.join(specsDir(), 'TASK_2026_901'));

    const result = await writer.replaceCarrier(ROOT, 'TASK_2026_901', BROKEN, FIXED);

    expect(result).toMatchObject({ success: false, error: { code: 'TASK_NOT_FOUND' } });
  });

  it('adoptFolder with notify: false writes the carrier without an index notify', async () => {
    const { fs, writer, applyFolderChange } = makeNotifyingWriter();
    await fs.createDirectory(path.join(specsDir(), 'TASK_2026_902'));

    const result = await writer.adoptFolder(
      ROOT,
      'TASK_2026_902',
      { title: 'Adopted quietly', type: 'FEATURE', status: 'backlog', statusInferred: true },
      { notify: false },
    );

    expect(result.success).toBe(true);
    expect(applyFolderChange).not.toHaveBeenCalled();
  });
});

describe('TaskWriterService carrier containment', () => {
  const VALID_CARRIER =
    '---\nid: TASK_2026_701\ntitle: Contained task\ntype: FEATURE\nstatus: backlog\ncreated: 2026-12-01T00:00:00.000Z\nupdated: 2026-12-01T00:00:00.000Z\n---\n\nBody.\n';

  function makeRealFsAdapter(): IFileSystemProvider {
    return {
      exists: async (target: string) => {
        try {
          await fsPromises.access(target);
          return true;
        } catch {
          return false;
        }
      },
      readFile: (target: string) => fsPromises.readFile(target, 'utf8'),
      writeFile: (target: string, content: string) =>
        fsPromises.writeFile(target, content, 'utf8'),
      realpath: (target: string) => fsPromises.realpath(target),
    } as unknown as IFileSystemProvider;
  }

  it('refuses a real junction/symlinked task folder pointing outside the checkout', async () => {
    const base = await fsPromises.mkdtemp(path.join(os.tmpdir(), 'ptah-writer-contain-'));
    try {
      const checkout = path.join(base, 'checkout');
      const specs = path.join(checkout, '.ptah', 'specs');
      const outside = path.join(base, 'outside-task');
      const outsideCarrier = path.join(outside, 'task.md');
      const linkedFolder = path.join(specs, 'TASK_2026_701');
      await fsPromises.mkdir(specs, { recursive: true });
      await fsPromises.mkdir(outside, { recursive: true });
      await fsPromises.writeFile(outsideCarrier, VALID_CARRIER, 'utf8');

      try {
        await fsPromises.symlink(
          outside,
          linkedFolder,
          process.platform === 'win32' ? 'junction' : 'dir',
        );
      } catch (error: unknown) {
        const code = (error as NodeJS.ErrnoException)?.code;
        if (code === 'EPERM' || code === 'EACCES') return;
        throw error;
      }

      const realFs = makeRealFsAdapter();
      const readSpy = jest.spyOn(realFs, 'readFile');
      const writeSpy = jest.spyOn(realFs, 'writeFile');
      const writer = new TaskWriterService(
        realFs,
        makeLogger(),
        new NoOpTaskIndexNotifier(),
        new NoOpTaskFolderVisibility(),
      );

      const statusResult = await writer.updateStatus(checkout, 'TASK_2026_701', 'done');
      expect(statusResult).toMatchObject({ success: false, error: { code: 'WRITE_FAILED' } });

      const metadataResult = await writer.updateMetadata(checkout, 'TASK_2026_701', {
        labels: ['escape'],
      });
      expect(metadataResult).toMatchObject({ success: false, error: { code: 'WRITE_FAILED' } });

      const replaceResult = await writer.replaceCarrier(
        checkout,
        'TASK_2026_701',
        VALID_CARRIER,
        VALID_CARRIER.replace('status: backlog', 'status: done'),
      );
      expect(replaceResult).toMatchObject({ success: false, error: { code: 'WRITE_FAILED' } });

      expect(readSpy).not.toHaveBeenCalled();
      expect(writeSpy).not.toHaveBeenCalled();
      expect(await fsPromises.readFile(outsideCarrier, 'utf8')).toBe(VALID_CARRIER);
    } finally {
      await fsPromises.rm(base, { recursive: true, force: true });
    }
  });

  it('reads and writes the same resolved canonical carrier destination', async () => {
    const base = await fsPromises.mkdtemp(path.join(os.tmpdir(), 'ptah-writer-canon-'));
    try {
      const checkout = path.join(base, 'checkout');
      const alias = path.join(base, 'checkout-alias');
      const taskFolder = path.join(checkout, '.ptah', 'specs', 'TASK_2026_701');
      const carrier = path.join(taskFolder, 'task.md');
      await fsPromises.mkdir(taskFolder, { recursive: true });
      await fsPromises.writeFile(carrier, VALID_CARRIER, 'utf8');

      try {
        await fsPromises.symlink(
          checkout,
          alias,
          process.platform === 'win32' ? 'junction' : 'dir',
        );
      } catch (error: unknown) {
        const code = (error as NodeJS.ErrnoException)?.code;
        if (code === 'EPERM' || code === 'EACCES') return;
        throw error;
      }

      const canonicalCarrier = await fsPromises.realpath(carrier);
      const realFs = makeRealFsAdapter();
      const readSpy = jest.spyOn(realFs, 'readFile');
      const writeSpy = jest.spyOn(realFs, 'writeFile');
      const writer = new TaskWriterService(
        realFs,
        makeLogger(),
        new NoOpTaskIndexNotifier(),
        new NoOpTaskFolderVisibility(),
      );

      const result = await writer.updateMetadata(alias, 'TASK_2026_701', { status: 'done' });
      expect(result.success).toBe(true);
      expect(readSpy).toHaveBeenCalled();
      expect(writeSpy).toHaveBeenCalledTimes(1);
      for (const [target] of readSpy.mock.calls) {
        expect(target).toBe(canonicalCarrier);
      }
      expect(writeSpy.mock.calls[0][0]).toBe(canonicalCarrier);
    } finally {
      await fsPromises.rm(base, { recursive: true, force: true });
    }
  });

  it('refuses when realpath redirects the spec root, task folder, or carrier outside the checkout', async () => {
    const { fs, writer } = makeWriter();
    const taskId = 'TASK_2026_701';
    const specs = specsDir();
    const folder = path.join(specs, taskId);
    const carrier = path.join(folder, 'task.md');
    await fs.createDirectory(folder);
    await fs.writeFile(carrier, VALID_CARRIER);

    const outside = path.resolve(normalizeWorkspaceRoot(ROOT), '..', 'outside-checkout');
    const readSpy = jest.spyOn(fs, 'readFile');
    const writeSpy = jest.spyOn(fs, 'writeFile');

    for (const escapedTarget of [specs, folder, carrier]) {
      readSpy.mockClear();
      writeSpy.mockClear();
      jest.spyOn(fs, 'realpath').mockImplementation(async (target) =>
        target === escapedTarget
          ? escapedTarget === carrier
            ? path.join(outside, 'task.md')
            : outside
          : target,
      );

      const result = await writer.updateMetadata(ROOT, taskId, { status: 'done' });
      expect(result).toMatchObject({ success: false, error: { code: 'WRITE_FAILED' } });
      expect(readSpy).not.toHaveBeenCalled();
      expect(writeSpy).not.toHaveBeenCalled();
    }
  });

  it('refuses to write if the carrier redirects between read and pre-write verification', async () => {
    const { fs, writer } = makeWriter();
    const taskId = 'TASK_2026_701';
    const folder = path.join(specsDir(), taskId);
    const carrier = path.join(folder, 'task.md');
    await fs.createDirectory(folder);
    await fs.writeFile(carrier, VALID_CARRIER);

    const outside = path.resolve(normalizeWorkspaceRoot(ROOT), '..', 'outside-toctou');
    let swapped = false;
    jest.spyOn(fs, 'readFile').mockImplementationOnce(async () => {
      swapped = true;
      return VALID_CARRIER;
    });
    jest.spyOn(fs, 'realpath').mockImplementation(async (target) =>
      swapped && target === folder ? outside : target,
    );
    const writeSpy = jest.spyOn(fs, 'writeFile');
    writeSpy.mockClear();

    const result = await writer.updateMetadata(ROOT, taskId, { status: 'done' });
    expect(result).toMatchObject({ success: false, error: { code: 'WRITE_FAILED' } });
    expect(writeSpy).not.toHaveBeenCalled();
  });
});
