import { randomUUID } from 'crypto';

import { FileType } from '@ptah-extension/platform-core';
import { createMockFileSystemProvider } from '@ptah-extension/platform-core/testing';
import type { MockFileSystemProvider } from '@ptah-extension/platform-core/testing';
import { PROJECT_STATE_LIMITS } from '@ptah-extension/shared';
import type { ProjectState } from '@ptah-extension/shared';
import {
  buildSeedProjectState,
  getBlueprint,
  parseProjectStateUpdate,
} from '@ptah-extension/shared/schemas';
import type { ProjectStateUpdate } from '@ptah-extension/shared/schemas';

import {
  PROJECT_STATE_RENAME_RETRIES,
  projectStateFilePath,
  readProjectState,
  seedProjectStateFile,
  updateProjectState,
} from './project-state-io';

const ROOT = '/work/shop';
const FILE = projectStateFilePath(ROOT);
const NOW = '2026-05-06T07:08:09.000Z';
const noSleep = jest.fn(async () => undefined);

function seed(): ProjectState {
  const result = buildSeedProjectState(
    { what: 'A shop for woodworkers' },
    '2026-01-01T00:00:00.000Z',
    randomUUID,
  );
  if (result.kind !== 'ok') throw new Error(JSON.stringify(result.issues));
  return result.state;
}

function patch(raw: unknown): ProjectStateUpdate {
  const parsed = parseProjectStateUpdate(raw);
  if (!parsed.ok) throw new Error(JSON.stringify(parsed.issues));
  return parsed.update;
}

function store(fs: MockFileSystemProvider, text: string): void {
  fs.__state.files.set(FILE, new TextEncoder().encode(text));
}

function stored(fs: MockFileSystemProvider): ProjectState {
  const bytes = fs.__state.files.get(FILE);
  if (!bytes) throw new Error('no file');
  return JSON.parse(new TextDecoder().decode(bytes)) as ProjectState;
}

function newFact(id: string): Record<string, unknown> {
  return { id, label: id, value: 'v', source: 'agent' };
}

function errno(code: string): Error {
  return Object.assign(new Error(code), { code });
}

const TOKEN = 'tok';
const TMP = `${FILE}.${TOKEN}.tmp`;
const options = { now: () => NOW, sleep: noSleep, tmpToken: () => TOKEN };

/** Make `lstat` report these paths as links; every other path answers as before. */
function plantLinks(fs: MockFileSystemProvider, links: string[]): void {
  const original = fs.lstat.getMockImplementation();
  fs.lstat.mockImplementation(async (target: string) => {
    if (links.includes(target)) {
      return { type: FileType.SymbolicLink, ctime: 0, mtime: 0, size: 0 };
    }
    return original ? original(target) : fs.stat(target);
  });
}

/** The build-path decision as the agent writes it: open, with no recommendation. */
function agentBuildPathDecision(): Record<string, unknown> {
  const shared = getBlueprint('paid-community')?.decisions.find(
    (item) => item.kind === 'build-path',
  );
  if (shared === undefined) throw new Error('no build-path decision');
  return {
    id: shared.id,
    kind: 'build-path',
    title: shared.title,
    explain: shared.explain,
    expensive: true,
    affects: [],
    options: shared.options.map(({ recommended: _cleared, ...rest }) => rest),
    status: 'open',
    source: 'agent',
  };
}

function recommendedIds(state: ProjectState): string[] {
  const decision = state.decisions.find((item) => item.id === 'build-path');
  return (decision?.options ?? [])
    .filter((option) => option.recommended === true)
    .map((option) => option.id);
}

describe('project-state-io', () => {
  let fs: MockFileSystemProvider;

  beforeEach(() => {
    fs = createMockFileSystemProvider();
    noSleep.mockClear();
  });

  describe('readProjectState', () => {
    it('reports a missing file', async () => {
      expect(await readProjectState(fs, ROOT)).toEqual({ kind: 'missing' });
    });

    it('reads a valid file', async () => {
      const state = seed();
      store(fs, JSON.stringify(state));
      expect(await readProjectState(fs, ROOT)).toEqual({ kind: 'ok', state });
    });

    it('reports a corrupt file without echoing its text', async () => {
      store(fs, '{"secret": "do-not-echo"');
      const result = await readProjectState(fs, ROOT);
      expect(result.kind).toBe('invalid');
      expect(JSON.stringify(result)).not.toContain('do-not-echo');
    });

    it('reports a file that fails the schema as invalid', async () => {
      store(fs, JSON.stringify({ ...seed(), unknownKey: 1 }));
      expect((await readProjectState(fs, ROOT)).kind).toBe('invalid');
    });

    it('reports a newer schema version with the update message', async () => {
      store(fs, JSON.stringify({ schemaVersion: 2 }));
      const result = await readProjectState(fs, ROOT);
      expect(result).toMatchObject({ kind: 'invalid', newerVersion: true });
      expect(JSON.stringify(result)).toContain('newer Ptah');
    });

    it('refuses a file over maxFileBytes through the bounded read', async () => {
      store(fs, ' '.repeat(PROJECT_STATE_LIMITS.maxFileBytes + 1));
      const result = await readProjectState(fs, ROOT);
      expect(result.kind).toBe('invalid');
      expect(JSON.stringify(result)).toContain('larger than');
      expect(fs.readFileBoundedNoFollow).toHaveBeenCalledWith(
        FILE,
        PROJECT_STATE_LIMITS.maxFileBytes,
      );
      expect(fs.readFile).not.toHaveBeenCalled();
    });
  });

  describe('readProjectState link and size safety', () => {
    it('does not read a state file that is a link', async () => {
      store(fs, JSON.stringify(seed()));
      plantLinks(fs, [FILE]);
      const result = await readProjectState(fs, ROOT);
      expect(result.kind).toBe('invalid');
      expect(fs.readFile).not.toHaveBeenCalled();
      expect(fs.readFileBoundedNoFollow).not.toHaveBeenCalled();
    });

    it('does not read a path that is a device or another non-regular file', async () => {
      // A character device answers `stat` with size 0, so only the type stops the read.
      fs.lstat.mockImplementation(async (target: string) =>
        target === FILE
          ? { type: FileType.Unknown, ctime: 0, mtime: 0, size: 0 }
          : fs.stat(target),
      );
      const result = await readProjectState(fs, ROOT);
      expect(result.kind).toBe('invalid');
      expect(fs.readFileBoundedNoFollow).not.toHaveBeenCalled();
    });

    it('reads through the bounded no-follow read with the file cap', async () => {
      const state = seed();
      store(fs, JSON.stringify(state));
      expect(await readProjectState(fs, ROOT)).toEqual({ kind: 'ok', state });
      expect(fs.readFileBoundedNoFollow).toHaveBeenCalledWith(
        FILE,
        PROJECT_STATE_LIMITS.maxFileBytes,
      );
      expect(fs.readFile).not.toHaveBeenCalled();
    });

    it('refuses a file that grew past the cap after the size was known', async () => {
      // Every stat call reports size 0 (as a stale or device answer would), so
      // only the truncated flag of the bounded read can refuse the file.
      store(fs, ' '.repeat(PROJECT_STATE_LIMITS.maxFileBytes + 1));
      const realStat =
        fs.stat.getMockImplementation() ??
        (async () => ({
          type: FileType.Directory,
          ctime: 0,
          mtime: 0,
          size: 0,
        }));
      const small = async (target: string) =>
        target === FILE
          ? { type: FileType.File, ctime: 0, mtime: 0, size: 0 }
          : realStat(target);
      fs.stat.mockImplementation(small);
      fs.lstat.mockImplementation(small);
      const result = await readProjectState(fs, ROOT);
      expect(result.kind).toBe('invalid');
      expect(JSON.stringify(result)).toContain('larger than');
      expect(fs.readFileBoundedNoFollow).toHaveBeenCalledWith(
        FILE,
        PROJECT_STATE_LIMITS.maxFileBytes,
      );
    });

    it('does not read a state file when the .ptah folder is a link', async () => {
      store(fs, JSON.stringify(seed()));
      plantLinks(fs, [`${ROOT}/.ptah`]);
      const result = await readProjectState(fs, ROOT);
      expect(result.kind).toBe('invalid');
      expect(JSON.stringify(result)).toContain('.ptah');
      expect(fs.readFileBoundedNoFollow).not.toHaveBeenCalled();
      expect(fs.readFile).not.toHaveBeenCalled();
    });

    it('reports a file that vanishes between the check and the read as missing', async () => {
      store(fs, JSON.stringify(seed()));
      fs.readFileBoundedNoFollow.mockRejectedValueOnce(errno('ENOENT'));
      expect(await readProjectState(fs, ROOT)).toEqual({ kind: 'missing' });
    });
  });

  describe('updateProjectState', () => {
    it('writes through a temp file and leaves none behind', async () => {
      store(fs, JSON.stringify(seed()));
      const result = await updateProjectState(
        fs,
        ROOT,
        patch({ upsert: { facts: [newFact('goal')] } }),
        options,
      );
      expect(result.kind).toBe('written');
      expect(fs.writeFileExclusive).toHaveBeenCalledWith(
        TMP,
        expect.any(String),
      );
      expect(fs.writeFile).not.toHaveBeenCalled();
      expect(fs.rename).toHaveBeenCalledWith(TMP, FILE);
      expect(fs.__state.files.has(TMP)).toBe(false);
      expect(stored(fs).revision).toBe(2);
      expect(stored(fs).facts.map((fact) => fact.id)).toContain('goal');
    });

    it('retries a rename that fails with EPERM and succeeds on the second try', async () => {
      store(fs, JSON.stringify(seed()));
      fs.rename.mockRejectedValueOnce(errno('EPERM'));
      const result = await updateProjectState(
        fs,
        ROOT,
        patch({ upsert: { facts: [newFact('goal')] } }),
        options,
      );
      expect(result.kind).toBe('written');
      expect(fs.rename).toHaveBeenCalledTimes(2);
      expect(noSleep).toHaveBeenCalledWith(50);
    });

    it('gives up after the retries and removes the temp file', async () => {
      const before = seed();
      store(fs, JSON.stringify(before));
      fs.rename.mockRejectedValue(errno('EBUSY'));
      const result = await updateProjectState(
        fs,
        ROOT,
        patch({ upsert: { facts: [newFact('goal')] } }),
        options,
      );
      expect(result.kind).toBe('io-error');
      expect(fs.rename).toHaveBeenCalledTimes(PROJECT_STATE_RENAME_RETRIES + 1);
      expect(noSleep).toHaveBeenCalledTimes(PROJECT_STATE_RENAME_RETRIES);
      expect(fs.delete).toHaveBeenCalledWith(TMP);
      expect(fs.__state.files.has(TMP)).toBe(false);
      expect(stored(fs)).toEqual(before);
    });

    it('does not retry a rename error that is not EPERM or EBUSY', async () => {
      store(fs, JSON.stringify(seed()));
      fs.rename.mockRejectedValue(errno('EACCES'));
      const result = await updateProjectState(
        fs,
        ROOT,
        patch({ upsert: { facts: [newFact('goal')] } }),
        options,
      );
      expect(result).toMatchObject({ kind: 'io-error' });
      expect(fs.rename).toHaveBeenCalledTimes(1);
    });

    it('runs writers of one root one after the other, whatever the spelling', async () => {
      store(fs, JSON.stringify(seed()));
      const order: string[] = [];
      let release: () => void = () => undefined;
      const gate = new Promise<void>((resolve) => {
        release = resolve;
      });
      const realWrite = fs.writeFileExclusive.getMockImplementation();
      if (!realWrite) throw new Error('mock has no writeFileExclusive');
      fs.writeFileExclusive.mockImplementationOnce(async (path, content) => {
        order.push('first-start');
        await gate;
        await realWrite(path, content);
        order.push('first-end');
      });
      const first = updateProjectState(
        fs,
        ROOT,
        patch({ upsert: { facts: [newFact('one')] } }),
        options,
      );
      // Same root, another spelling: the trailing slash must share the queue.
      const second = updateProjectState(
        fs,
        `${ROOT}/`,
        patch({ upsert: { facts: [newFact('two')] } }),
        options,
      );
      await new Promise((resolve) => setImmediate(resolve));
      expect(order).toEqual(['first-start']);
      release();
      const results = await Promise.all([first, second]);
      expect(results.map((r) => r.kind)).toEqual(['written', 'written']);
      expect(order).toEqual(['first-start', 'first-end']);
      const ids = stored(fs).facts.map((fact) => fact.id);
      expect(ids).toEqual(expect.arrayContaining(['one', 'two']));
      expect(stored(fs).revision).toBe(3);
    });

    it('keeps the queue alive after a failed writer', async () => {
      store(fs, JSON.stringify(seed()));
      fs.createDirectory.mockRejectedValueOnce(errno('EIO'));
      const failed = await updateProjectState(
        fs,
        ROOT,
        patch({ upsert: { facts: [newFact('one')] } }),
        options,
      );
      expect(failed.kind).toBe('io-error');
      const next = await updateProjectState(
        fs,
        ROOT,
        patch({ upsert: { facts: [newFact('two')] } }),
        options,
      );
      expect(next.kind).toBe('written');
    });

    it('rejects a stale baseRevision and returns the current state', async () => {
      const state = seed();
      store(fs, JSON.stringify(state));
      const result = await updateProjectState(
        fs,
        ROOT,
        patch({ baseRevision: 9, upsert: { facts: [newFact('goal')] } }),
        options,
      );
      expect(result).toMatchObject({ kind: 'rejected', current: state });
      expect(stored(fs)).toEqual(state);
    });

    it('merges by id when baseRevision is absent', async () => {
      store(fs, JSON.stringify(seed()));
      await updateProjectState(
        fs,
        ROOT,
        patch({ upsert: { facts: [newFact('a')] } }),
        options,
      );
      const second = await updateProjectState(
        fs,
        ROOT,
        patch({ upsert: { facts: [newFact('b')] } }),
        options,
      );
      expect(second.kind).toBe('written');
      expect(stored(fs).facts.map((fact) => fact.id)).toEqual(
        expect.arrayContaining(['a', 'b']),
      );
    });

    it('refuses to overwrite a corrupt file', async () => {
      store(fs, 'not json');
      const result = await updateProjectState(
        fs,
        ROOT,
        patch({ upsert: { facts: [newFact('goal')] } }),
        options,
      );
      expect(result.kind).toBe('rejected');
      expect(new TextDecoder().decode(fs.__state.files.get(FILE))).toBe(
        'not json',
      );
    });

    it('recovers a corrupt file with baseRevision 0 and a new stateId', async () => {
      store(fs, 'not json');
      const result = await updateProjectState(
        fs,
        ROOT,
        patch({
          baseRevision: 0,
          set: {
            stage: { index: 1, total: 4, label: 'Start' },
            status: 'working',
          },
          upsert: { facts: [newFact('goal')] },
        }),
        options,
      );
      expect(result.kind).toBe('written');
      const state = stored(fs);
      expect(state.revision).toBe(1);
      expect(state.gate.briefConfirmed).toBe(true);
      expect(state.stateId).toMatch(/^[0-9a-f-]{36}$/);
    });

    it('creates a missing file with baseRevision 0', async () => {
      const result = await updateProjectState(
        fs,
        ROOT,
        patch({
          baseRevision: 0,
          set: {
            stage: { index: 1, total: 4, label: 'Start' },
            status: 'working',
          },
        }),
        { ...options, newId: () => '11111111-1111-4111-8111-111111111111' },
      );
      expect(result.kind).toBe('written');
      expect(stored(fs).stateId).toBe('11111111-1111-4111-8111-111111111111');
      expect(fs.createDirectory).toHaveBeenCalledWith('/work/shop/.ptah');
    });

    it('refuses a write when the file is from a newer Ptah', async () => {
      store(fs, JSON.stringify({ schemaVersion: 2 }));
      const result = await updateProjectState(
        fs,
        ROOT,
        patch({
          baseRevision: 0,
          set: {
            stage: { index: 1, total: 4, label: 'Start' },
            status: 'working',
          },
        }),
        options,
      );
      expect(result.kind).toBe('rejected');
      expect(JSON.stringify(result)).toContain('newer Ptah');
      expect(fs.writeFile).not.toHaveBeenCalled();
    });

    it('reports an IO failure without file content', async () => {
      store(fs, JSON.stringify(seed()));
      fs.readFileBoundedNoFollow.mockRejectedValueOnce(errno('EACCES'));
      const result = await updateProjectState(fs, ROOT, patch({}), options);
      expect(result).toMatchObject({ kind: 'io-error' });
      expect(JSON.stringify(result)).toContain('EACCES');
    });

    it('writes indented JSON when it fits the byte cap', async () => {
      store(fs, JSON.stringify(seed()));
      await updateProjectState(
        fs,
        ROOT,
        patch({ upsert: { facts: [newFact('a')] } }),
        options,
      );
      const text = new TextDecoder().decode(fs.__state.files.get(FILE));
      expect(text).toContain('\n  ');
    });

    it('refuses a write the reader would refuse, with multi-byte text, and keeps the old file', async () => {
      const base = seed();
      store(fs, JSON.stringify(base));
      // About 94k characters (inside maxStateChars) that are about 270k bytes.
      const value = '字'.repeat(1450);
      const facts = Array.from({ length: 60 }, (_, i) => ({
        id: `f${i}`,
        label: `fact ${i}`,
        value,
        source: 'agent',
      }));
      const result = await updateProjectState(
        fs,
        ROOT,
        patch({ upsert: { facts } }),
        options,
      );
      expect(result.kind).toBe('rejected');
      if (result.kind !== 'rejected') return;
      expect(result.issues[0].message).toContain(
        `${PROJECT_STATE_LIMITS.maxFileBytes} bytes`,
      );
      expect(stored(fs)).toEqual(base);
      expect(fs.writeFile).not.toHaveBeenCalled();
    });

    it('does not write on a read', async () => {
      store(fs, JSON.stringify(seed()));
      const result = await updateProjectState(fs, ROOT, patch({}), options);
      expect(result.kind).toBe('read');
      expect(fs.writeFile).not.toHaveBeenCalled();
    });

    it('refreshes the build-path suggestion from the facts after each patch', async () => {
      store(fs, JSON.stringify(seed()));
      await updateProjectState(
        fs,
        ROOT,
        patch({ upsert: { decisions: [agentBuildPathDecision()] } }),
        options,
      );
      const before = stored(fs).decisions.find((d) => d.id === 'build-path');
      expect(recommendedIds(stored(fs))).toEqual([]);
      expect(before?.simple?.why).toContain('Not enough facts yet');

      const facts = [
        {
          id: 'relational',
          label: 'Relational data',
          value:
            'We know SQL well and want plain Postgres, with reports for the finance team.',
          source: 'agent',
        },
        {
          id: 'scale',
          label: 'Scale',
          value: 'About 2,000 members in the first year',
          source: 'agent',
        },
        {
          id: 'budget',
          label: 'Budget',
          value: 'Our budget is tight',
          source: 'agent',
        },
      ];
      const result = await updateProjectState(
        fs,
        ROOT,
        patch({ upsert: { facts } }),
        options,
      );
      expect(result.kind).toBe('written');
      const after = stored(fs);
      expect(recommendedIds(after)).toEqual(['supabase']);
      expect(
        after.decisions.find((d) => d.id === 'build-path')?.simple?.why,
      ).toContain('Ptah suggests Supabase');
      expect((await readProjectState(fs, ROOT)).kind).toBe('ok');
    });

    it('does not create a build-path decision or touch an answered one', async () => {
      store(fs, JSON.stringify(seed()));
      await updateProjectState(
        fs,
        ROOT,
        patch({ upsert: { facts: [newFact('goal')] } }),
        options,
      );
      expect(stored(fs).decisions).toEqual([]);

      await updateProjectState(
        fs,
        ROOT,
        patch({
          upsert: {
            decisions: [
              {
                ...agentBuildPathDecision(),
                status: 'decided',
                answer: 'custom',
              },
            ],
          },
        }),
        options,
      );
      await updateProjectState(
        fs,
        ROOT,
        patch({ upsert: { facts: [newFact('more')] } }),
        options,
      );
      const decision = stored(fs).decisions.find((d) => d.id === 'build-path');
      expect(decision?.answer).toBe('custom');
      expect(recommendedIds(stored(fs))).toEqual([]);
    });
  });

  describe('link safety', () => {
    it('refuses a temp path that already exists as a link and writes nothing through it', async () => {
      store(fs, JSON.stringify(seed()));
      fs.__state.files.set(TMP, new TextEncoder().encode('outside'));
      plantLinks(fs, [TMP]);
      const result = await updateProjectState(
        fs,
        ROOT,
        patch({ upsert: { facts: [newFact('goal')] } }),
        options,
      );
      expect(result.kind).toBe('io-error');
      expect(new TextDecoder().decode(fs.__state.files.get(TMP))).toBe(
        'outside',
      );
      expect(fs.delete).not.toHaveBeenCalledWith(TMP);
      expect(fs.rename).not.toHaveBeenCalled();
    });

    it('refuses a .ptah folder that is a link', async () => {
      const before = seed();
      store(fs, JSON.stringify(before));
      plantLinks(fs, ['/work/shop/.ptah']);
      const result = await updateProjectState(
        fs,
        ROOT,
        patch({ upsert: { facts: [newFact('goal')] } }),
        options,
      );
      // The read refuses the link first, so nothing is written. It is an
      // io-error, not a rejection: the agent has no patch to fix.
      expect(result).toMatchObject({ kind: 'io-error' });
      expect(JSON.stringify(result)).not.toContain('/work/shop');
      expect(fs.createDirectory).not.toHaveBeenCalled();
      expect(fs.writeFileExclusive).not.toHaveBeenCalled();
      expect(stored(fs)).toEqual(before);
    });

    it('refuses an update when the state file itself is a link and writes nothing', async () => {
      const before = seed();
      store(fs, JSON.stringify(before));
      plantLinks(fs, [FILE]);
      const result = await updateProjectState(
        fs,
        ROOT,
        patch({ upsert: { facts: [newFact('goal')] } }),
        options,
      );
      expect(result).toMatchObject({ kind: 'io-error' });
      expect(JSON.stringify(result)).not.toContain('/work/shop');
      expect(fs.writeFileExclusive).not.toHaveBeenCalled();
      expect(fs.rename).not.toHaveBeenCalled();
      expect(stored(fs)).toEqual(before);
    });

    it('refuses a .ptah link on a seed write', async () => {
      plantLinks(fs, ['/work/shop/.ptah']);
      const result = await seedProjectStateFile(fs, ROOT, seed(), options);
      expect(result).toMatchObject({ kind: 'io-error' });
      expect(fs.writeFileExclusive).not.toHaveBeenCalled();
    });

    it('refuses a .ptah that is a link planted while the folder is created', async () => {
      fs.createDirectory.mockImplementationOnce(async () => {
        plantLinks(fs, ['/work/shop/.ptah']);
      });
      const result = await seedProjectStateFile(fs, ROOT, seed(), options);
      expect(result).toMatchObject({ kind: 'io-error' });
      expect(fs.writeFileExclusive).not.toHaveBeenCalled();
    });

    it('aborts before rename if the directory becomes a link after temp creation', async () => {
      const write = fs.writeFileExclusive.getMockImplementation();
      fs.writeFileExclusive.mockImplementationOnce(async (...args) => {
        await write?.(...args);
        plantLinks(fs, [`${ROOT}/.ptah`]);
      });

      const result = await seedProjectStateFile(fs, ROOT, seed(), options);

      expect(result).toMatchObject({ kind: 'io-error', message: expect.stringContaining('EUNSAFE_PATH') });
      expect(fs.rename).not.toHaveBeenCalled();
      expect(fs.delete).not.toHaveBeenCalled();
    });

    it('writes a missing state file normally when nothing is a link', async () => {
      const result = await updateProjectState(
        fs,
        ROOT,
        patch({
          baseRevision: 0,
          set: {
            stage: { index: 1, total: 4, label: 'Start' },
            status: 'working',
          },
        }),
        options,
      );
      expect(result.kind).toBe('written');
      expect(fs.createDirectory).toHaveBeenCalledWith('/work/shop/.ptah');
      expect(fs.rename).toHaveBeenCalledWith(TMP, FILE);
      expect(stored(fs).revision).toBe(1);
    });
  });

  describe('seedProjectStateFile', () => {
    it('writes the seed and shares the queue with updates', async () => {
      const state = seed();
      const [seeded, updated] = await Promise.all([
        seedProjectStateFile(fs, ROOT, state, options),
        updateProjectState(
          fs,
          ROOT,
          patch({ upsert: { facts: [newFact('goal')] } }),
          options,
        ),
      ]);
      expect(seeded).toEqual({ kind: 'ok', archivedPrevious: false });
      expect(updated.kind).toBe('written');
      expect(stored(fs).stateId).toBe(state.stateId);
      expect(stored(fs).revision).toBe(2);
    });

    it('moves an existing file to project-state.previous.json', async () => {
      const earlier = seed();
      await fs.writeFile(FILE, JSON.stringify(earlier));
      const next = seed();
      const result = await seedProjectStateFile(fs, ROOT, next, options);
      expect(result).toEqual({ kind: 'ok', archivedPrevious: true });
      const previous = fs.__state.files.get(
        '/work/shop/.ptah/project-state.previous.json',
      );
      expect(JSON.parse(new TextDecoder().decode(previous))).toEqual(earlier);
      expect(stored(fs).stateId).toBe(next.stateId);
    });

    it('does not archive the old state when .ptah is a link', async () => {
      store(fs, JSON.stringify(seed()));
      plantLinks(fs, ['/work/shop/.ptah']);
      const result = await seedProjectStateFile(fs, ROOT, seed(), options);
      expect(result).toMatchObject({ kind: 'io-error' });
      expect(fs.rename).not.toHaveBeenCalled();
      expect(
        fs.__state.files.has('/work/shop/.ptah/project-state.previous.json'),
      ).toBe(false);
    });

    it('does not archive the old state when the new state is too large', async () => {
      const earlier = seed();
      store(fs, JSON.stringify(earlier));
      const value = '字'.repeat(1450);
      const tooLarge = {
        ...seed(),
        facts: Array.from({ length: 60 }, (_, i) => ({
          id: `f${i}`,
          label: `fact ${i}`,
          value,
          source: 'agent' as const,
        })),
      };
      const result = await seedProjectStateFile(fs, ROOT, tooLarge, options);
      expect(result).toMatchObject({ kind: 'io-error' });
      expect(fs.rename).not.toHaveBeenCalled();
      expect(stored(fs)).toEqual(earlier);
    });

    it('returns an io-error when the write fails', async () => {
      fs.writeFileExclusive.mockRejectedValueOnce(errno('ENOSPC'));
      const result = await seedProjectStateFile(fs, ROOT, seed(), options);
      expect(result).toMatchObject({ kind: 'io-error' });
    });
  });
});
