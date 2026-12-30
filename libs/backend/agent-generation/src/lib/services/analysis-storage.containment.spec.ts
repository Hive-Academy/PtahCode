/** Phase files are read, checked and deleted only inside their analysis folder. */
import 'reflect-metadata';
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  jest,
} from '@jest/globals';
import { mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import * as fsp from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { FileType, type FileStat } from '@ptah-extension/platform-core';
import { createMockFileSystemProvider } from '@ptah-extension/platform-core/testing';

jest.mock('@ptah-extension/vscode-core', () => ({
  Logger: jest.fn(),
  TOKENS: { LOGGER: Symbol.for('Logger') },
}));

import type { WizardRecommendAnalysisSkillsResult } from '@ptah-extension/shared';
import type { EnhancedPromptTraceMetadata } from '../types/enhanced-prompts.types';
import type { GenerationCheckpointManifest } from '../types/generation-checkpoint.types';
import type { MultiPhaseManifestV3 } from '../types/multi-phase.types';
import { AnalysisStorageService } from './analysis-storage.service';

const PROFILE = '01-project-profile.md';
const OUTSIDE_TEXT = 'outside text';

interface EntryKind {
  isFile(): boolean;
  isDirectory(): boolean;
  isSymbolicLink(): boolean;
}

function fileType(entry: EntryKind): FileType {
  if (entry.isSymbolicLink()) return FileType.SymbolicLink;
  if (entry.isFile()) return FileType.File;
  return entry.isDirectory() ? FileType.Directory : FileType.Unknown;
}

function fileStat(stats: Awaited<ReturnType<typeof fsp.stat>>): FileStat {
  return {
    type: fileType(stats),
    ctime: Number(stats.ctimeMs),
    mtime: Number(stats.mtimeMs),
    size: Number(stats.size),
    nlink: Number(stats.nlink),
  };
}

/** Whether this account and platform can create a link of the given type. */
function canLink(type: 'file' | 'junction'): boolean {
  const dir = mkdtempSync(join(tmpdir(), 'ptah-link-'));
  try {
    const target = type === 'file' ? join(dir, 'file') : dir;
    if (type === 'file') writeFileSync(target, '');
    symlinkSync(target, join(dir, 'link'), type);
    return true;
  } catch {
    return false;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/** Shown as skipped where links are not available. */
const itFileLink = canLink('file') ? it : it.skip;
const itFolderLink = canLink('junction') ? it : it.skip;

/** The provider port on the real file system, so links are resolved for real. */
function diskFileSystem() {
  const fs = createMockFileSystemProvider();
  fs.readFile.mockImplementation((path) => fsp.readFile(path, 'utf-8'));
  fs.writeFile.mockImplementation((path, text) => fsp.writeFile(path, text));
  fs.createDirectory.mockImplementation(async (path) => {
    await fsp.mkdir(path, { recursive: true });
  });
  fs.readDirectory.mockImplementation(async (path) =>
    (await fsp.readdir(path, { withFileTypes: true })).map((entry) => ({
      name: entry.name,
      type: fileType(entry),
    })),
  );
  fs.stat.mockImplementation(async (path) => fileStat(await fsp.stat(path)));
  fs.lstat.mockImplementation(async (path) => fileStat(await fsp.lstat(path)));
  fs.realpath.mockImplementation((path) => fsp.realpath(path));
  fs.exists.mockImplementation((path) =>
    fsp.access(path).then(
      () => true,
      () => false,
    ),
  );
  fs.writeFileExclusive.mockImplementation((path, content) =>
    fsp.writeFile(path, content, { flag: 'wx' }),
  );
  fs.rename.mockImplementation((from, to) => fsp.rename(from, to));
  fs.delete.mockImplementation((path, options) =>
    fsp.rm(path, { force: true, recursive: options?.recursive ?? false }),
  );
  return fs;
}

function manifest(file: string, slug = 'demo') {
  const phase = (name: string, status: string) => ({
    status,
    file: name,
    durationMs: 1,
  });
  return {
    version: 3,
    runId: 'RUN-1',
    slug,
    analyzedAt: '2026-08-30T10:00:00.000Z',
    updatedAt: '2026-08-30T10:05:00.000Z',
    lifecycle: 'completed',
    model: 'test-model',
    totalDurationMs: 1,
    phases: {
      'project-profile': phase(file, 'completed'),
      'architecture-assessment': phase(
        '02-architecture-assessment.md',
        'pending',
      ),
      'quality-audit': phase('03-quality-audit.md', 'pending'),
      'elevation-plan': phase('04-elevation-plan.md', 'pending'),
    },
  };
}

function generation(): GenerationCheckpointManifest {
  return {
    version: 1,
    runId: 'GEN-1',
    createdAt: '2026-08-30T10:10:00.000Z',
    updatedAt: '2026-08-30T10:10:00.000Z',
    lifecycle: 'running',
    outputDirectory: '/out',
    selectedAgentIds: [],
    input: { threshold: 50 },
    agents: {},
  };
}

describe('AnalysisStorageService phase file containment', () => {
  const logger = {
    debug: jest.fn(),
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
  };
  let temp: string;
  let workspace: string;
  let slugDir: string;
  let outsideFile: string;
  let fs: ReturnType<typeof diskFileSystem>;
  let service: AnalysisStorageService;

  beforeEach(async () => {
    jest.clearAllMocks();
    temp = await fsp.mkdtemp(join(tmpdir(), 'ptah-analysis-'));
    workspace = join(temp, 'workspace');
    slugDir = join(workspace, '.ptah', 'analysis', 'demo');
    outsideFile = join(temp, 'outside.md');
    await fsp.mkdir(slugDir, { recursive: true });
    await fsp.writeFile(outsideFile, OUTSIDE_TEXT);
    fs = diskFileSystem();
    service = new AnalysisStorageService(logger as never, fs);
  });

  afterEach(() => fsp.rm(temp, { recursive: true, force: true }));

  const refusals = () =>
    logger.warn.mock.calls.filter(([message]) =>
      String(message).includes('File ignored'),
    );

  const saveManifest = (file: string, dir = slugDir) =>
    fsp.writeFile(join(dir, 'manifest.json'), JSON.stringify(manifest(file)));

  async function expectRefused(file: string): Promise<void> {
    await saveManifest(file);
    expect(
      (await service.loadMultiPhase(workspace, 'demo')).phaseContents,
    ).toEqual({});
    expect(refusals()).toHaveLength(1);
    expect(JSON.stringify(logger.warn.mock.calls)).not.toContain(OUTSIDE_TEXT);

    expect(await service.readPhaseFile(slugDir, file)).toBeNull();
    expect(await service.readPhaseFileMtime(slugDir, file)).toBeNull();
    expect(await service.phaseFileExists(slugDir, file)).toBe(false);
    expect(await service.tryRemovePhaseFile(slugDir, file)).toBe(false);
    expect(await fsp.readFile(outsideFile, 'utf-8')).toBe(OUTSIDE_TEXT);
  }

  it('loads a normal manifest and handles its phase file', async () => {
    await saveManifest(PROFILE);
    await service.writePhaseFile(slugDir, PROFILE, 'profile');

    expect(
      (await service.loadMultiPhase(workspace, 'demo')).phaseContents,
    ).toEqual({ 'project-profile': 'profile' });
    expect(
      (await service.loadByRunId(workspace, 'RUN-1'))?.phaseContents,
    ).toEqual({ 'project-profile': 'profile' });
    expect(await service.readPhaseFileMtime(slugDir, PROFILE)).not.toBeNull();
    expect(await service.phaseFileExists(slugDir, PROFILE)).toBe(true);
    expect(await service.tryRemovePhaseFile(slugDir, PROFILE)).toBe(true);
    expect(await service.phaseFileExists(slugDir, PROFILE)).toBe(false);
    expect(refusals()).toHaveLength(0);
  });

  itFolderLink('loads through a workspace path that is a link', async () => {
    const alias = join(temp, 'alias');
    await fsp.symlink(workspace, alias, 'junction');
    await saveManifest(PROFILE);
    await fsp.writeFile(join(slugDir, PROFILE), 'profile');
    expect((await service.loadMultiPhase(alias, 'demo')).phaseContents).toEqual(
      {
        'project-profile': 'profile',
      },
    );
  });

  it('treats a parent-relative name as missing', async () => {
    await expectRefused('../../../../outside.md');
    await expect(
      service.writePhaseFile(slugDir, '../../../../outside.md', 'new'),
    ).rejects.toThrow();
    expect(await fsp.readFile(outsideFile, 'utf-8')).toBe(OUTSIDE_TEXT);
  });

  it('treats an absolute name as missing', () => expectRefused(outsideFile));

  itFileLink('treats a linked phase file as missing', async () => {
    await fsp.symlink(outsideFile, join(slugDir, PROFILE), 'file');
    await expectRefused(PROFILE);
  });

  itFileLink(
    'replaces a linked phase file on write and keeps its target',
    async () => {
      const file = join(slugDir, PROFILE);
      await fsp.symlink(outsideFile, file, 'file');
      await service.writePhaseFile(slugDir, PROFILE, 'new');
      expect((await fsp.lstat(file)).isFile()).toBe(true);
      expect(await service.readPhaseFile(slugDir, PROFILE)).toBe('new');
      expect(await fsp.readFile(outsideFile, 'utf-8')).toBe(OUTSIDE_TEXT);
    },
  );

  itFileLink('removes only the link of a linked phase file', async () => {
    const file = join(slugDir, PROFILE);
    await fsp.symlink(outsideFile, file, 'file');
    await service.removeLinkedPhaseFile(slugDir, PROFILE);
    await expect(fsp.lstat(file)).rejects.toThrow();
    expect(await fsp.readFile(outsideFile, 'utf-8')).toBe(OUTSIDE_TEXT);

    await service.writePhaseFile(slugDir, PROFILE, 'regular');
    await service.removeLinkedPhaseFile(slugDir, PROFILE);
    expect(await service.readPhaseFile(slugDir, PROFILE)).toBe('regular');
  });

  itFileLink('ignores a run whose manifest is a link', async () => {
    const stored = join(temp, 'manifest.json');
    await fsp.writeFile(
      stored,
      JSON.stringify({ ...manifest(PROFILE), lifecycle: 'paused' }),
    );
    await fsp.symlink(stored, join(slugDir, 'manifest.json'), 'file');

    expect(await service.readManifest(slugDir)).toBeNull();
    expect(await service.list(workspace)).toEqual([]);
    expect(await service.findLatestMultiPhaseAnalysis(workspace)).toBeNull();
    expect(await service.loadByRunId(workspace, 'RUN-1')).toBeNull();
    await expect(service.loadMultiPhase(workspace, 'demo')).rejects.toThrow(
      'Invalid or missing analysis manifest',
    );
  });

  itFolderLink('keeps an analysis root that is a link working', async () => {
    const shared = join(temp, 'shared');
    await fsp.rename(join(workspace, '.ptah', 'analysis'), shared);
    await fsp.symlink(shared, join(workspace, '.ptah', 'analysis'), 'junction');
    await saveManifest(PROFILE);
    await service.writePhaseFile(slugDir, PROFILE, 'profile');
    await service.writeGenerationManifest(workspace, null, generation());

    expect(
      (await service.loadMultiPhase(workspace, 'demo')).phaseContents,
    ).toEqual({ 'project-profile': 'profile' });
    expect((await service.loadGenerationManifest(workspace, null))?.runId).toBe(
      'GEN-1',
    );
    expect(refusals()).toHaveLength(0);
  });

  describe('files stored beside the phase files', () => {
    const review = {
      skills: [],
      judge: {
        method: 'none',
        counts: { decision: 0, normal: 0, notJudged: 0 },
        items: [],
        candidates: [],
        proposals: [],
        stages: [],
      },
      analysisPair: null,
      detectedItems: [],
      unmatchedItems: [],
      searchFailures: [],
      summarySource: 'none',
    } as WizardRecommendAnalysisSkillsResult;
    const trace = {
      promptLength: 6,
      analysisPhaseIds: [],
    } as unknown as EnhancedPromptTraceMetadata;

    /** Move a stored file away and leave a link to it. */
    async function replaceWithLink(name: string): Promise<void> {
      const moved = join(temp, name);
      await fsp.rename(join(slugDir, name), moved);
      await fsp.symlink(moved, join(slugDir, name), 'file');
    }

    itFileLink(
      'reads and writes the skill review only as a regular file',
      async () => {
        await saveManifest(PROFILE);
        await service.writeSkillReview(workspace, 'RUN-1', review);
        expect(
          await service.readSkillReview(workspace, 'RUN-1'),
        ).not.toBeNull();
        await replaceWithLink('skill-review.json');
        const before = await fsp.readFile(
          join(temp, 'skill-review.json'),
          'utf-8',
        );

        expect(await service.readSkillReview(workspace, 'RUN-1')).toBeNull();
        await service.writeSkillReview(workspace, 'RUN-1', {
          ...review,
          warning: 'second',
        });
        expect(
          await service.readSkillReview(workspace, 'RUN-1'),
        ).not.toBeNull();
        expect(
          await fsp.readFile(join(temp, 'skill-review.json'), 'utf-8'),
        ).toBe(before);
      },
    );

    itFileLink(
      'reads and writes the generation checkpoint only as a regular file',
      async () => {
        await service.writeGenerationManifest(workspace, slugDir, generation());
        await replaceWithLink('generation-manifest.json');

        expect(
          await service.loadGenerationManifest(workspace, slugDir),
        ).toBeNull();
        await service.writeGenerationManifest(workspace, slugDir, {
          ...generation(),
          runId: 'GEN-2',
        });
        expect(
          (await service.loadGenerationManifest(workspace, slugDir))?.runId,
        ).toBe('GEN-2');
        expect(
          await fsp.readFile(join(temp, 'generation-manifest.json'), 'utf-8'),
        ).toContain('GEN-1');
      },
    );

    itFileLink('writes the prompt trace only as regular files', async () => {
      for (const name of ['enhanced-prompt.md', 'enhanced-prompt.json'])
        await fsp.symlink(outsideFile, join(slugDir, name), 'file');
      await service.writeEnhancedPromptTrace(
        workspace,
        slugDir,
        'prompt',
        trace,
      );
      expect(
        await fsp.readFile(join(slugDir, 'enhanced-prompt.md'), 'utf-8'),
      ).toBe('prompt');
      expect(await fsp.readFile(outsideFile, 'utf-8')).toBe(OUTSIDE_TEXT);
    });

    itFolderLink('does not use a linked run folder', async () => {
      const other = join(temp, 'other');
      await fsp.mkdir(other);
      await fsp.writeFile(
        join(other, 'generation-manifest.json'),
        JSON.stringify(generation()),
      );
      const linked = join(workspace, '.ptah', 'analysis', 'linked');
      await fsp.symlink(other, linked, 'junction');

      expect(
        await service.loadGenerationManifest(workspace, linked),
      ).toBeNull();
      await expect(
        service.writeGenerationManifest(workspace, linked, generation()),
      ).rejects.toThrow();
      await expect(
        service.writeEnhancedPromptTrace(workspace, linked, 'prompt', trace),
      ).rejects.toThrow();
      expect(await fsp.readdir(other)).toEqual(['generation-manifest.json']);
    });
  });

  it('authorizes only the analysis root and its direct children', () => {
    const root = join(workspace, '.ptah', 'analysis');
    expect(service.resolveAuthorizedAnalysisDir(workspace, root)).toBe(root);
    expect(service.resolveAuthorizedAnalysisDir(workspace, slugDir)).toBe(
      slugDir,
    );
    expect(
      service.resolveAuthorizedAnalysisDir(workspace, join(slugDir, 'sub')),
    ).toBeNull();
  });

  itFolderLink('treats a file in a linked subfolder as missing', async () => {
    await fsp.symlink(temp, join(slugDir, 'sub'), 'junction');
    await expectRefused('sub/outside.md');
  });

  itFolderLink('treats a linked analysis folder as missing', async () => {
    const other = join(temp, 'other');
    await fsp.mkdir(other);
    await saveManifest(PROFILE, other);
    await fsp.writeFile(join(other, PROFILE), OUTSIDE_TEXT);
    const linked = join(workspace, '.ptah', 'analysis', 'linked');
    await fsp.symlink(other, linked, 'junction');

    await expect(service.loadMultiPhase(workspace, 'linked')).rejects.toThrow(
      'Invalid or missing analysis manifest',
    );
    expect(await service.readPhaseFile(linked, PROFILE)).toBeNull();
    expect(await service.tryRemovePhaseFile(linked, PROFILE)).toBe(false);
    expect(await fsp.readFile(join(other, PROFILE), 'utf-8')).toBe(
      OUTSIDE_TEXT,
    );
  });

  itFolderLink(
    'does not write a manifest through a linked run folder',
    async () => {
      const other = join(temp, 'other');
      await fsp.mkdir(other);
      const linked = join(workspace, '.ptah', 'analysis', 'linked');
      await fsp.symlink(other, linked, 'junction');
      const stored = manifest(PROFILE) as unknown as MultiPhaseManifestV3;

      await expect(service.writeManifest(linked, stored)).rejects.toThrow();
      expect(await fsp.readdir(other)).toEqual([]);

      await service.writeManifest(slugDir, stored);
      expect((await service.loadManifest(slugDir))?.runId).toBe('RUN-1');
    },
  );

  itFolderLink(
    'replaces a linked run folder for a fresh run and keeps its target',
    async () => {
      const other = join(temp, 'other');
      await fsp.mkdir(other);
      await fsp.writeFile(join(other, PROFILE), OUTSIDE_TEXT);
      await fsp.symlink(
        other,
        join(workspace, '.ptah', 'analysis', 'linked'),
        'junction',
      );

      const created = await service.createSlugDir(workspace, 'linked');

      expect((await fsp.lstat(created.slugDir)).isDirectory()).toBe(true);
      expect(await fsp.readdir(created.slugDir)).toEqual([]);
      expect(await fsp.readFile(join(other, PROFILE), 'utf-8')).toBe(
        OUTSIDE_TEXT,
      );
    },
  );

  it.each(['EACCES', 'EIO'])(
    'logs %s from the file system once',
    async (code) => {
      await fsp.writeFile(join(slugDir, PROFILE), 'profile');
      fs.lstat.mockRejectedValueOnce(Object.assign(new Error(code), { code }));
      expect(await service.readPhaseFile(slugDir, PROFILE)).toBeNull();
      expect(logger.warn).toHaveBeenCalledTimes(1);
      expect(logger.warn).toHaveBeenCalledWith(
        expect.stringContaining('could not be inspected'),
        { dir: slugDir, code },
      );
    },
  );

  it('does not log a file that does not exist', async () => {
    expect(await service.readPhaseFile(slugDir, PROFILE)).toBeNull();
    expect(logger.warn).not.toHaveBeenCalled();
  });

  describe('run folder names', () => {
    it.each([
      ['Angular Nx Monorepo', 'angular-nx-monorepo'],
      ['PtahCode', 'ptahcode'],
      ['مشروع 7', '7'],
      ['a'.repeat(45), 'a'.repeat(40)],
    ])('keeps the slug of %s', (name, slug) => {
      expect(service.slugify(name)).toBe(slug);
    });

    it.each(['مشروع', '分析项目', '...', ''])(
      'gives the name "%s" its own stable folder',
      async (name) => {
        await saveManifest(PROFILE);
        const { slug, slugDir: created } = await service.createSlugDir(
          workspace,
          name,
        );
        expect(slug).toMatch(/^workspace-[0-9a-f]{12}$/);
        expect(service.slugify(name)).toBe(slug);
        expect(created).toBe(join(workspace, '.ptah', 'analysis', slug));
        expect((await service.ensureSlugDir(workspace, name)).slugDir).toBe(
          created,
        );
        expect((await service.loadManifest(slugDir))?.runId).toBe('RUN-1');
      },
    );

    it('ignores the letter case of a name without Latin letters', () => {
      expect(service.slugify('Проект')).toBe(service.slugify('проект'));
    });

    it('gives different names different folders', () => {
      expect(service.slugify('مشروع')).not.toBe(service.slugify('分析项目'));
    });
  });

  it.each(['', '.', '..', '../..', '../../../other', 'demo/nested'])(
    'refuses the folder name "%s"',
    async (slug) => {
      expect(() => service.getSlugDir(workspace, slug)).toThrow();
      await expect(service.loadMultiPhase(workspace, slug)).rejects.toThrow();
      jest.spyOn(service, 'slugify').mockReturnValue(slug);
      await expect(service.createSlugDir(workspace, 'x')).rejects.toThrow();
      await expect(service.ensureSlugDir(workspace, 'x')).rejects.toThrow();
      expect((await fsp.lstat(slugDir)).isDirectory()).toBe(true);
    },
  );
});
