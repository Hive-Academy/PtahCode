import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'fs';
import { tmpdir } from 'os';
import * as path from 'path';
import {
  assertNoSkillDestinationConflict,
  checkSkillDraftConflict,
  computeSkillDraftContentHash,
  MAX_SKILL_DRAFT_CONTENT_BYTES,
  renderHarnessSkillMarkdown,
  SKILL_DESTINATION_UNSAFE_ERROR_MESSAGE,
  SKILL_DRAFT_CHANGED_ERROR_MESSAGE,
  SKILL_EXISTS_ERROR_MESSAGE,
  SkillDraftRefusalError,
  SkillDraftStore,
  TOO_MANY_SKILL_DRAFTS_MESSAGE,
  validateAllowedTools,
  verifySkillDraftHash,
  writeHarnessSkillSource,
} from './skill-draft-store';

describe('SkillDraftStore & writeHarnessSkillSource', () => {
  let rootDir: string;
  let draftsDir: string;
  let ptahHomeDir: string;
  let workspaceA: string;
  let workspaceB: string;
  let store: SkillDraftStore;
  let logger: { warn: jest.Mock };

  beforeEach(() => {
    rootDir = mkdtempSync(path.join(tmpdir(), 'ptah-skill-draft-test-'));
    draftsDir = path.join(rootDir, 'skill-drafts');
    ptahHomeDir = path.join(rootDir, 'ptah-home');
    workspaceA = path.join(rootDir, 'ws-a');
    workspaceB = path.join(rootDir, 'ws-b');
    mkdirSync(ptahHomeDir, { recursive: true });
    mkdirSync(workspaceA, { recursive: true });
    mkdirSync(workspaceB, { recursive: true });
    logger = { warn: jest.fn() };
    store = new SkillDraftStore({ draftsDir, logger });
  });

  afterEach(() => {
    rmSync(rootDir, { recursive: true, force: true });
  });

  function makeSaveInput(
    overrides: Partial<Parameters<SkillDraftStore['save']>[0]> = {},
  ): Parameters<SkillDraftStore['save']>[0] {
    const scope = overrides.scope ?? 'workspace';
    const skillId = overrides.skillId ?? 'house-style';
    const workspaceRoot =
      overrides.workspaceRoot !== undefined
        ? overrides.workspaceRoot
        : scope === 'workspace'
          ? workspaceA
          : null;
    const pluginId = overrides.pluginId ?? `ptah-harness-${skillId}`;
    const destinationPath =
      overrides.destinationPath ??
      (scope === 'workspace'
        ? path.join(
            workspaceRoot as string,
            '.ptah',
            'plugins',
            pluginId,
            'skills',
            skillId,
            'SKILL.md',
          )
        : path.join(
            ptahHomeDir,
            'plugins',
            pluginId,
            'skills',
            skillId,
            'SKILL.md',
          ));
    return {
      skillId,
      name: 'House Style',
      description: 'Repo conventions',
      allowedTools: [],
      scope,
      workspaceRoot,
      destinationPath,
      pluginId,
      content:
        '---\nname: "House Style"\ndescription: "Repo conventions"\nsource: harness\n---\n\n# Body\n',
      sessionId: 'sess-1',
      ...overrides,
    };
  }

  it('saves a draft atomically with 0o700 dir and 0o600 file mode and verifies hash', async () => {
    const saved = await store.save(makeSaveInput());

    expect(saved.draftId).toBeTruthy();
    expect(saved.proposedBy).toEqual({ kind: 'agent', sessionId: 'sess-1' });
    expect(store.verifyHash(saved)).toBe(true);
    expect(verifySkillDraftHash(saved)).toBe(true);

    const filePath = path.join(draftsDir, `${saved.draftId}.json`);
    expect(existsSync(filePath)).toBe(true);
    if (process.platform !== 'win32') {
      expect(statSync(draftsDir).mode & 0o777).toBe(0o700);
      expect(statSync(filePath).mode & 0o777).toBe(0o600);
    }

    const loaded = await store.get(saved.draftId);
    expect(loaded).toEqual(saved);
  });

  it('is idempotent for identical scope + workspaceRoot + skillId + contentHash', async () => {
    const input = makeSaveInput();
    const first = await store.save(input);
    const second = await store.save(input);

    expect(second).toEqual(first);
    expect(await store.list(workspaceA)).toHaveLength(1);
  });

  it('replaces an older pending draft for the same scope + workspaceRoot + skillId when content changes', async () => {
    const first = await store.save(makeSaveInput());
    const second = await store.save(
      makeSaveInput({
        content: '---\nname: "House Style"\n---\n\n# Updated Body\n',
      }),
    );

    expect(second.draftId).not.toBe(first.draftId);
    expect(second.contentHash).not.toBe(first.contentHash);
    expect(await store.get(first.draftId)).toBeNull();
    expect(await store.list(workspaceA)).toEqual([second]);
  });

  it('lists user drafts alongside workspace drafts matching the requested workspaceRoot', async () => {
    const wsADraft = await store.save(
      makeSaveInput({
        skillId: 'ws-a-skill',
        scope: 'workspace',
        workspaceRoot: workspaceA,
      }),
    );
    await store.save(
      makeSaveInput({
        skillId: 'ws-b-skill',
        scope: 'workspace',
        workspaceRoot: workspaceB,
      }),
    );
    const userDraft = await store.save(
      makeSaveInput({
        skillId: 'global-skill',
        scope: 'user',
        workspaceRoot: null,
      }),
    );

    const listedA = await store.list(workspaceA);
    expect(listedA.map((d) => d.draftId).sort()).toEqual(
      [wsADraft.draftId, userDraft.draftId].sort(),
    );

    const listedNone = await store.list(null);
    expect(listedNone.map((d) => d.draftId)).toEqual([userDraft.draftId]);
  });

  it('enforces the 64 KB content limit, 5-per-session limit, and 20-total limit', async () => {
    const tooLarge = 'a'.repeat(MAX_SKILL_DRAFT_CONTENT_BYTES + 1);
    await expect(
      store.save(makeSaveInput({ content: tooLarge })),
    ).rejects.toThrow(/64 KB/);

    for (let i = 0; i < 5; i += 1) {
      await store.save(
        makeSaveInput({ skillId: `skill-${i}`, sessionId: 'sess-a' }),
      );
    }
    await expect(
      store.save(makeSaveInput({ skillId: 'skill-5', sessionId: 'sess-a' })),
    ).rejects.toThrow(TOO_MANY_SKILL_DRAFTS_MESSAGE);

    // Replacing an existing draft in the same session does not exceed the 5-draft limit.
    await expect(
      store.save(
        makeSaveInput({
          skillId: 'skill-0',
          sessionId: 'sess-a',
          content: '---\n---\nupdated',
        }),
      ),
    ).resolves.toBeDefined();

    for (let i = 5; i < 20; i += 1) {
      await store.save(
        makeSaveInput({
          skillId: `skill-${i}`,
          sessionId: `sess-${Math.floor(i / 5)}`,
        }),
      );
    }
    await expect(
      store.save(
        makeSaveInput({ skillId: 'skill-20', sessionId: 'sess-other' }),
      ),
    ).rejects.toThrow(TOO_MANY_SKILL_DRAFTS_MESSAGE);
  });

  it('counts null-session drafts together under the 5-per-session limit', async () => {
    for (let i = 0; i < 5; i += 1) {
      await store.save(
        makeSaveInput({ skillId: `null-skill-${i}`, sessionId: null }),
      );
    }

    await expect(
      store.save(makeSaveInput({ skillId: 'null-skill-5', sessionId: null })),
    ).rejects.toThrow(TOO_MANY_SKILL_DRAFTS_MESSAGE);

    // A draft from a named session is still accepted when total drafts < 20.
    await expect(
      store.save(
        makeSaveInput({ skillId: 'named-skill-0', sessionId: 'sess-named' }),
      ),
    ).resolves.toBeDefined();
  });

  it('skips and logs malformed JSON or invalid schema files on read-back', async () => {
    mkdirSync(draftsDir, { recursive: true });
    writeFileSync(path.join(draftsDir, 'broken.json'), '{not json', 'utf8');
    writeFileSync(
      path.join(draftsDir, 'invalid.json'),
      JSON.stringify({ draftId: 'invalid', bad: true }),
      'utf8',
    );
    const valid = await store.save(makeSaveInput());
    logger.warn.mockClear();

    const listed = await store.list(workspaceA);
    expect(listed).toEqual([valid]);
    expect(logger.warn).toHaveBeenCalledTimes(2);
    expect(await store.get('broken')).toBeNull();
  });

  it('discards drafts and rejects path-traversal draftIds', async () => {
    const saved = await store.save(makeSaveInput());
    expect(await store.discard('../escape')).toBe(false);
    expect(await store.get('../escape')).toBeNull();
    expect(await store.discard(saved.draftId)).toBe(true);
    expect(await store.discard(saved.draftId)).toBe(false);
    expect(await store.get(saved.draftId)).toBeNull();
  });

  it('detects a changed draft via verifyHash', async () => {
    const saved = await store.save(makeSaveInput({ allowedTools: ['Read'] }));
    expect(
      store.verifyHash({ ...saved, content: `${saved.content}\n# extra` }),
    ).toBe(false);
    expect(store.verifyHash({ ...saved, name: 'Changed Name' })).toBe(false);
    expect(store.verifyHash({ ...saved, description: 'Changed Desc' })).toBe(
      false,
    );
    expect(store.verifyHash({ ...saved, allowedTools: ['Read', 'Bash'] })).toBe(
      false,
    );
    expect(computeSkillDraftContentHash(saved)).toBe(saved.contentHash);
  });

  it('validates allowedTools strictly and escapes frontmatter fields', () => {
    expect(
      validateAllowedTools([
        'Read',
        'Bash(git status)',
        'mcp__ptah__execute_code',
      ]),
    ).toEqual(['Read', 'Bash(git status)', 'mcp__ptah__execute_code']);
    expect(() => validateAllowedTools(['Read\nevil: true'])).toThrow(
      /Invalid allowedTools entry/,
    );
    expect(() => validateAllowedTools(['   '])).toThrow(
      /Invalid allowedTools entry/,
    );

    const rendered = renderHarnessSkillMarkdown({
      name: 'My "Skill"\nExtra: yes',
      description: 'Line 1\nLine 2',
      content: '# Body',
      allowedTools: ['Read'],
    });
    expect(rendered).toContain('name: "My \\"Skill\\"\\nExtra: yes"');
    expect(rendered).toContain('description: "Line 1\\nLine 2"');
    expect(rendered).toContain('source: harness\nallowed_tools:\n  - "Read"');

    const withSpecialTools = renderHarnessSkillMarkdown({
      name: 'Quoted Tools',
      description: 'Escapes YAML scalars',
      content: '# Body',
      allowedTools: ['*alias', 'Bash(git status): ok', '-item'],
    });
    expect(withSpecialTools).toContain(
      'allowed_tools:\n' +
        '  - "*alias"\n' +
        '  - "Bash(git status): ok"\n' +
        '  - "-item"',
    );
  });

  it('writeHarnessSkillSource writes exclusive SKILL.md and refuses existing skills without overwriting', async () => {
    const draft = await store.save(makeSaveInput());
    const written = await writeHarnessSkillSource(draft, {
      currentWorkspaceRoot: workspaceA,
      ptahHomeDir,
    });

    expect(written.skillMdPath).toBe(draft.destinationPath);
    expect(readFileSync(draft.destinationPath, 'utf8')).toBe(draft.content);
    expect(checkSkillDraftConflict(draft, workspaceA, ptahHomeDir)).toBe(
      'exists',
    );

    // Never overwrites, even with identical content.
    await expect(
      writeHarnessSkillSource(draft, {
        currentWorkspaceRoot: workspaceA,
        ptahHomeDir,
      }),
    ).rejects.toMatchObject({
      name: 'SkillDraftRefusalError',
      errorCode: 'SKILL_EXISTS',
      message: SKILL_EXISTS_ERROR_MESSAGE,
    });

    // Opposite scope clash is also refused with SKILL_EXISTS.
    const userDraft = await store.save(
      makeSaveInput({
        skillId: 'house-style',
        scope: 'user',
        workspaceRoot: null,
      }),
    );
    expect(checkSkillDraftConflict(userDraft, workspaceA, ptahHomeDir)).toBe(
      'exists-other-scope',
    );
    await expect(
      writeHarnessSkillSource(userDraft, {
        currentWorkspaceRoot: workspaceA,
        ptahHomeDir,
      }),
    ).rejects.toMatchObject({
      name: 'SkillDraftRefusalError',
      errorCode: 'SKILL_EXISTS',
      message: SKILL_EXISTS_ERROR_MESSAGE,
    });

    expect(() =>
      assertNoSkillDestinationConflict(
        {
          name: 'House Style',
          skillId: 'house-style',
          scope: 'user',
          workspaceRoot: workspaceA,
        },
        { ptahHomeDir },
      ),
    ).toThrow(/already exists in the workspace scope/);
  });

  it('rejects invalid skillId or mismatched pluginId on read-back and in writeHarnessSkillSource', async () => {
    mkdirSync(draftsDir, { recursive: true });
    const invalidSkillId = '../../../escape';
    const invalidPluginId = `ptah-harness-${invalidSkillId}`;
    const invalidDest = path.join(
      workspaceA,
      '.ptah',
      'plugins',
      invalidPluginId,
      'skills',
      invalidSkillId,
      'SKILL.md',
    );
    const content = '---\nname: "Escape"\n---\n# Body\n';
    const contentHash = computeSkillDraftContentHash({
      scope: 'workspace',
      workspaceRoot: workspaceA,
      destinationPath: invalidDest,
      skillId: invalidSkillId,
      name: 'Escape',
      description: 'd',
      allowedTools: [],
      content,
    });

    const invalidRecord = {
      draftId: 'invalid-path-id',
      skillId: invalidSkillId,
      name: 'Escape',
      description: 'd',
      allowedTools: [],
      scope: 'workspace' as const,
      workspaceRoot: workspaceA,
      destinationPath: invalidDest,
      pluginId: invalidPluginId,
      content,
      proposedBy: { kind: 'agent' as const, sessionId: 'sess-1' },
      createdAt: new Date().toISOString(),
      contentHash,
    };

    writeFileSync(
      path.join(draftsDir, 'invalid-path-id.json'),
      JSON.stringify(invalidRecord),
      'utf8',
    );
    expect(await store.get('invalid-path-id')).toBeNull();
    expect(await store.list(workspaceA)).toEqual([]);

    const badPluginRecord = {
      ...invalidRecord,
      draftId: 'bad-plugin-id',
      skillId: 'valid-slug',
      pluginId: 'other-plugin-id',
    };
    writeFileSync(
      path.join(draftsDir, 'bad-plugin-id.json'),
      JSON.stringify(badPluginRecord),
      'utf8',
    );
    expect(await store.get('bad-plugin-id')).toBeNull();

    await expect(
      writeHarnessSkillSource(invalidRecord, {
        currentWorkspaceRoot: workspaceA,
        ptahHomeDir,
      }),
    ).rejects.toMatchObject({
      name: 'SkillDraftRefusalError',
      errorCode: 'SKILL_DESTINATION_UNSAFE',
      message: SKILL_DESTINATION_UNSAFE_ERROR_MESSAGE,
    });

    const mismatchedDestDraft = await store.save(
      makeSaveInput({ skillId: 'dest-mismatch', name: 'Dest Mismatch' }),
    );
    await expect(
      writeHarnessSkillSource(
        {
          ...mismatchedDestDraft,
          destinationPath: path.join(workspaceA, 'other', 'SKILL.md'),
        },
        {
          currentWorkspaceRoot: workspaceA,
          ptahHomeDir,
        },
      ),
    ).rejects.toMatchObject({
      name: 'SkillDraftRefusalError',
      errorCode: 'SKILL_DRAFT_CHANGED',
      message: SKILL_DRAFT_CHANGED_ERROR_MESSAGE,
    });
  });

  it('refuses to write through a symlinked plugin directory in a workspace with SKILL_DESTINATION_UNSAFE', async () => {
    const outsideDir = path.join(rootDir, 'outside-target');
    mkdirSync(outsideDir, { recursive: true });

    const pluginsDir = path.join(workspaceA, '.ptah', 'plugins');
    mkdirSync(pluginsDir, { recursive: true });
    symlinkSync(outsideDir, path.join(pluginsDir, 'ptah-harness-sym-skill'));

    const draft = await store.save(
      makeSaveInput({
        skillId: 'sym-skill',
        name: 'Sym Skill',
      }),
    );

    const refusal = await writeHarnessSkillSource(draft, {
      currentWorkspaceRoot: workspaceA,
      ptahHomeDir,
    }).catch((error: unknown) => error);
    expect(refusal).toBeInstanceOf(SkillDraftRefusalError);
    expect(refusal).toMatchObject({
      errorCode: 'SKILL_DESTINATION_UNSAFE',
      message: SKILL_DESTINATION_UNSAFE_ERROR_MESSAGE,
    });
    expect((refusal as Error).message).not.toContain(rootDir);
    expect(
      existsSync(path.join(outsideDir, 'skills', 'sym-skill', 'SKILL.md')),
    ).toBe(false);
  });

  it('serializes concurrent saves so session limits and single-slot replacement are respected', async () => {
    // 1. Concurrent saves for the same slot leave exactly one draft on disk.
    const [first, second] = await Promise.all([
      store.save(
        makeSaveInput({
          skillId: 'concurrent-slot',
          content: '---\nname: "Concurrent"\n---\n# v1\n',
        }),
      ),
      store.save(
        makeSaveInput({
          skillId: 'concurrent-slot',
          content: '---\nname: "Concurrent"\n---\n# v2\n',
        }),
      ),
    ]);

    expect(first.draftId).not.toBe(second.draftId);
    const afterSlotRace = await store.list(workspaceA);
    expect(afterSlotRace).toHaveLength(1);
    expect(afterSlotRace[0].draftId).toBe(second.draftId);

    // 2. Concurrent saves at the 5-per-session cap enforce the limit strictly.
    await store.discard(second.draftId);
    for (let i = 0; i < 4; i += 1) {
      await store.save(
        makeSaveInput({ skillId: `cap-${i}`, sessionId: 'sess-race' }),
      );
    }

    const raceResults = await Promise.allSettled([
      store.save(makeSaveInput({ skillId: 'cap-4', sessionId: 'sess-race' })),
      store.save(makeSaveInput({ skillId: 'cap-5', sessionId: 'sess-race' })),
    ]);

    const fulfilled = raceResults.filter((r) => r.status === 'fulfilled');
    const rejected = raceResults.filter((r) => r.status === 'rejected');
    expect(fulfilled).toHaveLength(1);
    expect(rejected).toHaveLength(1);
    expect((rejected[0] as PromiseRejectedResult).reason).toMatchObject({
      message: TOO_MANY_SKILL_DRAFTS_MESSAGE,
    });
    expect(await store.list(workspaceA)).toHaveLength(5);
  });

  it('validates the new draft against the read-back schema before writing in saveWithReplaced', async () => {
    const older = await store.save(makeSaveInput({ skillId: 'valid-slot' }));
    const tooLongId = 'a'.repeat(257);

    await expect(
      store.saveWithReplaced(
        makeSaveInput({
          skillId: tooLongId,
          pluginId: `ptah-harness-${tooLongId}`,
        }),
      ),
    ).rejects.toThrow();

    await expect(
      store.saveWithReplaced(
        makeSaveInput({
          skillId: 'valid-slot',
          pluginId: 'mismatched-plugin-id',
        }),
      ),
    ).rejects.toThrow(/pluginId/);

    expect(await store.get(older.draftId)).toEqual(older);
  });

  it('writes the replacement draft before removing superseded drafts so write failures keep the older draft', async () => {
    const older = await store.save(
      makeSaveInput({
        skillId: 'replace-safe',
        description: 'v1',
        content: '# v1',
      }),
    );

    const failingWrite = jest
      .fn()
      .mockRejectedValueOnce(new Error('ENOSPC: no space left on device'));
    const failingStore = new SkillDraftStore({
      draftsDir,
      logger,
      writeFile: failingWrite,
    });

    await expect(
      failingStore.saveWithReplaced(
        makeSaveInput({
          skillId: 'replace-safe',
          description: 'v2',
          content: '# v2',
        }),
      ),
    ).rejects.toThrow(/ENOSPC/);

    expect(failingWrite).toHaveBeenCalledTimes(1);
    const listed = await store.list(workspaceA);
    expect(listed).toEqual([older]);
  });

  it('acceptExclusive serializes accept with saveWithReplaced for the same slot', async () => {
    const draftA = await store.save(
      makeSaveInput({
        skillId: 'race-slot',
        content: '---\nname: "Race Slot"\n---\n# version A\n',
      }),
    );

    let enteredAccept!: () => void;
    const enteredAcceptPromise = new Promise<void>((resolve) => {
      enteredAccept = resolve;
    });
    let releaseAcceptWrite!: () => void;
    const releaseAcceptWritePromise = new Promise<void>((resolve) => {
      releaseAcceptWrite = resolve;
    });

    let saveSettled = false;

    const acceptPromise = store.acceptExclusive(
      draftA.draftId,
      async (draft, discardDraft) => {
        expect(draft).toEqual(draftA);
        if (!draft) {
          throw new Error('Expected draft to be present');
        }
        enteredAccept();
        await releaseAcceptWritePromise;
        const written = await writeHarnessSkillSource(draft, {
          currentWorkspaceRoot: workspaceA,
          ptahHomeDir,
        });
        await discardDraft();
        return written;
      },
    );

    await enteredAcceptPromise;

    const saveBPromise = store
      .saveWithReplaced(
        makeSaveInput({
          skillId: 'race-slot',
          content: '---\nname: "Race Slot"\n---\n# version B\n',
        }),
      )
      .finally(() => {
        saveSettled = true;
      });

    await Promise.resolve();
    expect(saveSettled).toBe(false);

    releaseAcceptWrite();
    const written = await acceptPromise;
    expect(readFileSync(written.skillMdPath, 'utf8')).toBe(draftA.content);

    await expect(saveBPromise).rejects.toMatchObject({
      errorCode: 'SKILL_EXISTS',
    });
    expect(await store.list(workspaceA)).toEqual([]);
  });
});
