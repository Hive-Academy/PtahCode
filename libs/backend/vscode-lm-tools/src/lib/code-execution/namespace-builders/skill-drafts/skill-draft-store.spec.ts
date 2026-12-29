import 'reflect-metadata';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'fs';
import { open as fsOpen, unlink as fsUnlink } from 'fs/promises';
import { tmpdir } from 'os';
import * as path from 'path';
import { acquireFileLock } from '@ptah-extension/harness-sync';
import {
  assertNoSkillDestinationConflict,
  checkSkillDraftConflict,
  computeSkillDraftContentHash,
  MAX_SKILL_DRAFT_CONTENT_BYTES,
  MAX_SKILL_DRAFTS_STORED,
  renderHarnessSkillMarkdown,
  SKILL_DESTINATION_UNSAFE_ERROR_MESSAGE,
  SKILL_DRAFT_CHANGED_ERROR_MESSAGE,
  SKILL_DRAFTS_BUSY_MESSAGE,
  SKILL_EXISTS_ERROR_MESSAGE,
  SkillDraftRefusalError,
  SkillDraftStore,
  TOO_MANY_SKILL_DRAFTS_MESSAGE,
  TOO_MANY_SKILL_DRAFTS_PER_SESSION_MESSAGE,
  TOO_MANY_SKILL_DRAFTS_STORED_MESSAGE,
  validateAllowedTools,
  verifySkillDraftHash,
  writeHarnessSkillSource,
  type SkillDraftRecord,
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
    ).rejects.toThrow(TOO_MANY_SKILL_DRAFTS_PER_SESSION_MESSAGE);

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
    ).rejects.toThrow(TOO_MANY_SKILL_DRAFTS_PER_SESSION_MESSAGE);

    // Session limit spans workspaces and uses the session-specific message.
    await expect(
      store.save(
        makeSaveInput({
          skillId: 'null-skill-ws-b',
          workspaceRoot: workspaceB,
          sessionId: null,
        }),
      ),
    ).rejects.toThrow(TOO_MANY_SKILL_DRAFTS_PER_SESSION_MESSAGE);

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
      message: TOO_MANY_SKILL_DRAFTS_PER_SESSION_MESSAGE,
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
      message:
        'A skill with this name already exists. Pick a different name, or ask the user to edit the existing skill.',
    });
    expect(await store.list(workspaceA)).toEqual([]);
  });

  it('scopes the 20-draft review queue limit per visible queue and enforces MAX_SKILL_DRAFTS_STORED', async () => {
    expect(MAX_SKILL_DRAFTS_STORED).toBe(200);

    // Fill workspaceA with 20 drafts across 4 sessions.
    for (let i = 0; i < 20; i += 1) {
      await store.save(
        makeSaveInput({
          skillId: `ws-a-${i}`,
          scope: 'workspace',
          workspaceRoot: workspaceA,
          sessionId: `sess-a-${Math.floor(i / 5)}`,
        }),
      );
    }

    // A 21st draft in workspaceA is blocked.
    await expect(
      store.save(
        makeSaveInput({
          skillId: 'ws-a-20',
          scope: 'workspace',
          workspaceRoot: workspaceA,
          sessionId: 'sess-a-extra',
        }),
      ),
    ).rejects.toThrow(TOO_MANY_SKILL_DRAFTS_MESSAGE);

    // A user-scoped draft is also blocked while workspaceA already has 20 drafts.
    await expect(
      store.save(
        makeSaveInput({
          skillId: 'user-blocked-by-ws-a',
          scope: 'user',
          workspaceRoot: null,
          sessionId: 'sess-u-blocked',
        }),
      ),
    ).rejects.toThrow(TOO_MANY_SKILL_DRAFTS_MESSAGE);

    // workspaceB has an empty queue and is not blocked by workspaceA for workspace-scoped saves.
    await expect(
      store.save(
        makeSaveInput({
          skillId: 'ws-b-0',
          scope: 'workspace',
          workspaceRoot: workspaceB,
          sessionId: 'sess-b-0',
        }),
      ),
    ).resolves.toBeDefined();

    // User-scope save counts user drafts + largest workspace draft count across workspaces.
    const queueDir = path.join(rootDir, 'queue-mix-drafts');
    const queueStore = new SkillDraftStore({ draftsDir: queueDir, logger });
    for (let i = 0; i < 15; i += 1) {
      await queueStore.save(
        makeSaveInput({
          skillId: `mix-ws-a-${i}`,
          scope: 'workspace',
          workspaceRoot: workspaceA,
          sessionId: `sess-mix-a-${Math.floor(i / 5)}`,
        }),
      );
    }
    for (let i = 0; i < 5; i += 1) {
      await queueStore.save(
        makeSaveInput({
          skillId: `mix-user-${i}`,
          scope: 'user',
          workspaceRoot: null,
          sessionId: `sess-mix-u-${i}`,
        }),
      );
    }
    // workspaceA now has 15 + 5 = 20 visible drafts; a 6th user-scope save is refused.
    await expect(
      queueStore.save(
        makeSaveInput({
          skillId: 'mix-user-5',
          scope: 'user',
          workspaceRoot: null,
          sessionId: 'sess-mix-u-extra',
        }),
      ),
    ).rejects.toThrow(TOO_MANY_SKILL_DRAFTS_MESSAGE);

    // Replacing one of the existing user-scope drafts still succeeds at the 20 limit.
    await expect(
      queueStore.save(
        makeSaveInput({
          skillId: 'mix-user-0',
          scope: 'user',
          workspaceRoot: null,
          sessionId: 'sess-mix-u-0',
          content: '# updated user skill\n',
        }),
      ),
    ).resolves.toBeDefined();

    // workspaceB with 15 workspace drafts + 5 user drafts also reaches 20 and blocks a 16th.
    for (let i = 0; i < 15; i += 1) {
      await queueStore.save(
        makeSaveInput({
          skillId: `mix-ws-b-${i}`,
          scope: 'workspace',
          workspaceRoot: workspaceB,
          sessionId: `sess-mix-b-${Math.floor(i / 5)}`,
        }),
      );
    }
    await expect(
      queueStore.save(
        makeSaveInput({
          skillId: 'mix-ws-b-15',
          scope: 'workspace',
          workspaceRoot: workspaceB,
          sessionId: 'sess-mix-b-extra',
        }),
      ),
    ).rejects.toThrow(TOO_MANY_SKILL_DRAFTS_MESSAGE);

    // Overall disk cap MAX_SKILL_DRAFTS_STORED (200) still bounds total stored drafts.
    const capDir = path.join(rootDir, 'cap-drafts');
    const capStore = new SkillDraftStore({ draftsDir: capDir, logger });
    mkdirSync(capDir, { recursive: true });
    for (let w = 0; w < 10; w += 1) {
      const ws = path.join(rootDir, `cap-ws-${w}`);
      mkdirSync(ws, { recursive: true });
      for (let i = 0; i < 20; i += 1) {
        const skillId = `cap-${w}-${i}`;
        const pluginId = `ptah-harness-${skillId}`;
        const destinationPath = path.join(
          ws,
          '.ptah',
          'plugins',
          pluginId,
          'skills',
          skillId,
          'SKILL.md',
        );
        const content = `# ${skillId}\n`;
        const draftId = `draft-${w}-${i}`;
        const record: SkillDraftRecord = {
          draftId,
          skillId,
          name: skillId,
          description: 'desc',
          allowedTools: [],
          scope: 'workspace',
          workspaceRoot: ws,
          destinationPath,
          pluginId,
          content,
          proposedBy: { kind: 'agent', sessionId: `sess-${w}-${i}` },
          createdAt: new Date().toISOString(),
          contentHash: computeSkillDraftContentHash({
            scope: 'workspace',
            workspaceRoot: ws,
            destinationPath,
            skillId,
            name: skillId,
            description: 'desc',
            allowedTools: [],
            content,
          }),
        };
        writeFileSync(
          path.join(capDir, `${draftId}.json`),
          JSON.stringify(record),
          'utf8',
        );
      }
    }
    const extraWs = path.join(rootDir, 'cap-ws-extra');
    mkdirSync(extraWs, { recursive: true });
    await expect(
      capStore.save(
        makeSaveInput({
          skillId: 'cap-201',
          scope: 'workspace',
          workspaceRoot: extraWs,
          sessionId: 'sess-201',
        }),
      ),
    ).rejects.toThrow(TOO_MANY_SKILL_DRAFTS_STORED_MESSAGE);
  });

  it('recovers when two drafts share a slot by preferring the newest and deleting all older duplicates on saveWithReplaced', async () => {
    mkdirSync(draftsDir, { recursive: true });
    const skillId = 'dup-slot';
    const pluginId = `ptah-harness-${skillId}`;
    const destinationPath = path.join(
      workspaceA,
      '.ptah',
      'plugins',
      pluginId,
      'skills',
      skillId,
      'SKILL.md',
    );
    const writeRawDraft = (
      draftId: string,
      createdAt: string,
      content: string,
    ): SkillDraftRecord => {
      const record: SkillDraftRecord = {
        draftId,
        skillId,
        name: 'Dup Slot',
        description: 'desc',
        allowedTools: [],
        scope: 'workspace',
        workspaceRoot: workspaceA,
        destinationPath,
        pluginId,
        content,
        proposedBy: { kind: 'agent', sessionId: 'sess-dup' },
        createdAt,
        contentHash: computeSkillDraftContentHash({
          scope: 'workspace',
          workspaceRoot: workspaceA,
          destinationPath,
          skillId,
          name: 'Dup Slot',
          description: 'desc',
          allowedTools: [],
          content,
        }),
      };
      writeFileSync(
        path.join(draftsDir, `${draftId}.json`),
        JSON.stringify(record),
        'utf8',
      );
      return record;
    };

    const older = writeRawDraft(
      'draft-older',
      '2026-01-01T00:00:00.000Z',
      '# older\n',
    );
    const newer = writeRawDraft(
      'draft-newer',
      '2026-01-02T00:00:00.000Z',
      '# newer\n',
    );

    expect(await store.list(workspaceA)).toEqual([newer]);
    expect(await store.get(older.draftId)).toBeNull();
    expect(await store.get(newer.draftId)).toEqual(newer);
    expect(
      await store.acceptExclusive(older.draftId, async (draft) => draft),
    ).toBeNull();

    // Tie-break on identical createdAt matches list sort (smaller draftId wins).
    const tieTime = '2026-01-03T00:00:00.000Z';
    const tieWinner = writeRawDraft('draft-aaa', tieTime, '# tie-a\n');
    const tieLoser = writeRawDraft('draft-zzz', tieTime, '# tie-z\n');
    expect(await store.list(workspaceA)).toEqual([tieWinner]);
    expect(await store.get(tieLoser.draftId)).toBeNull();
    expect(await store.get(tieWinner.draftId)).toEqual(tieWinner);

    const replacement = await store.saveWithReplaced(
      makeSaveInput({
        skillId,
        workspaceRoot: workspaceA,
        content: '# final\n',
      }),
    );

    expect(replacement.replacedDraftIds.sort()).toEqual(
      [
        older.draftId,
        newer.draftId,
        tieWinner.draftId,
        tieLoser.draftId,
      ].sort(),
    );
    expect(await store.list(workspaceA)).toEqual([replacement.draft]);
    for (const id of replacement.replacedDraftIds) {
      expect(existsSync(path.join(draftsDir, `${id}.json`))).toBe(false);
    }
  });

  it('writeHarnessSkillSource unlinks SKILL.md if writing or closing fails after open and preserves existing file on EEXIST', async () => {
    const draft = await store.save(
      makeSaveInput({
        skillId: 'atomic-skill',
        workspaceRoot: workspaceA,
      }),
    );

    // 1. Write failure after open('wx') creates the file: file is unlinked and error is rethrown.
    const writeError = Object.assign(new Error('ENOSPC: no space'), {
      code: 'ENOSPC',
    });
    await expect(
      writeHarnessSkillSource(draft, {
        currentWorkspaceRoot: workspaceA,
        ptahHomeDir,
        open: async (filePath, flags, mode) => {
          const realHandle = await fsOpen(filePath, flags, mode);
          return {
            writeFile: jest.fn().mockRejectedValueOnce(writeError),
            close: () => realHandle.close(),
          } as unknown as Awaited<ReturnType<typeof fsOpen>>;
        },
      }),
    ).rejects.toThrow('ENOSPC: no space');
    expect(existsSync(draft.destinationPath)).toBe(false);

    // 2. Close failure after open('wx') and write: file is unlinked and error is rethrown.
    const closeError = Object.assign(new Error('EIO: close failed'), {
      code: 'EIO',
    });
    await expect(
      writeHarnessSkillSource(draft, {
        currentWorkspaceRoot: workspaceA,
        ptahHomeDir,
        open: async (filePath, flags, mode) => {
          const realHandle = await fsOpen(filePath, flags, mode);
          return {
            writeFile: realHandle.writeFile.bind(realHandle),
            close: async () => {
              await realHandle.close();
              throw closeError;
            },
          } as unknown as Awaited<ReturnType<typeof fsOpen>>;
        },
      }),
    ).rejects.toThrow('EIO: close failed');
    expect(existsSync(draft.destinationPath)).toBe(false);

    // 3. EEXIST from open maps to SKILL_EXISTS and never unlinks the existing file.
    mkdirSync(path.dirname(draft.destinationPath), { recursive: true });
    writeFileSync(draft.destinationPath, '# keep existing', 'utf8');
    await expect(
      writeHarnessSkillSource(draft, {
        currentWorkspaceRoot: workspaceA,
        ptahHomeDir,
      }),
    ).rejects.toMatchObject({
      errorCode: 'SKILL_EXISTS',
      message: SKILL_EXISTS_ERROR_MESSAGE,
    });
    expect(readFileSync(draft.destinationPath, 'utf8')).toBe('# keep existing');
  });

  it('keeps the newest save as the winner when two saves share a millisecond and the old file cannot be removed', async () => {
    const nowSpy = jest.spyOn(Date, 'now').mockReturnValue(1_800_000_000_000);
    try {
      const first = await store.saveWithReplaced(
        makeSaveInput({
          skillId: 'tie-slot',
          name: 'Tie Slot',
          workspaceRoot: workspaceA,
          content: '# v1\n',
        }),
      );
      const failingStore = new SkillDraftStore({
        draftsDir,
        logger,
        unlink: async (targetPath) => {
          if (String(targetPath).endsWith(`${first.draft.draftId}.json`)) {
            throw Object.assign(new Error('EBUSY: resource busy'), {
              code: 'EBUSY',
            });
          }
          return fsUnlink(targetPath);
        },
      });
      const second = await failingStore.saveWithReplaced(
        makeSaveInput({
          skillId: 'tie-slot',
          name: 'Tie Slot',
          workspaceRoot: workspaceA,
          content: '# v2\n',
        }),
      );

      expect(second.draft.createdAt > first.draft.createdAt).toBe(true);
      const listed = await failingStore.list(workspaceA);
      expect(listed.map((draft) => draft.draftId)).toEqual([
        second.draft.draftId,
      ]);
      expect(await failingStore.get(second.draft.draftId)).not.toBeNull();
    } finally {
      nowSpy.mockRestore();
    }
  });

  it('keeps the newest draft and rejects the discard when an older same-slot draft cannot be removed', async () => {
    const first = await store.saveWithReplaced(
      makeSaveInput({
        skillId: 'retire-slot',
        name: 'Retire Slot',
        workspaceRoot: workspaceA,
        content: '# v1\n',
      }),
    );
    // Keep the older file on disk by making its removal fail during the second save.
    let blockOlder = true;
    const failingStore = new SkillDraftStore({
      draftsDir,
      logger,
      unlink: async (targetPath) => {
        if (
          blockOlder &&
          String(targetPath).endsWith(`${first.draft.draftId}.json`)
        ) {
          throw Object.assign(new Error('EBUSY: resource busy'), {
            code: 'EBUSY',
          });
        }
        return fsUnlink(targetPath);
      },
    });
    const second = await failingStore.saveWithReplaced(
      makeSaveInput({
        skillId: 'retire-slot',
        name: 'Retire Slot',
        workspaceRoot: workspaceA,
        content: '# v2\n',
      }),
    );

    await expect(failingStore.discard(second.draft.draftId)).rejects.toThrow(
      'EBUSY',
    );
    expect(
      (await failingStore.list(workspaceA)).map((draft) => draft.draftId),
    ).toEqual([second.draft.draftId]);

    blockOlder = false;
    await expect(failingStore.discard(second.draft.draftId)).resolves.toBe(
      true,
    );
    expect(await failingStore.list(workspaceA)).toEqual([]);
  });

  describe('with a second host process on the same drafts folder', () => {
    const lockFile = (): string => path.join(draftsDir, '.drafts.lock');

    it('makes save and accept wait for a lock held by another process, and accepts only the draft that was saved last', async () => {
      const first = await store.saveWithReplaced(
        makeSaveInput({
          skillId: 'shared-slot',
          name: 'Shared Slot',
          workspaceRoot: workspaceA,
          content: '# v1\n',
        }),
      );

      // A second process holds the same lock file that this store takes.
      const otherProcess = await acquireFileLock(lockFile());
      expect(otherProcess.acquired).toBe(true);

      const secondStore = new SkillDraftStore({ draftsDir, logger });
      let acceptRan = false;
      const accept = store.acceptExclusive(
        first.draft.draftId,
        async (loaded) => {
          acceptRan = true;
          return loaded?.content ?? null;
        },
      );
      const save = secondStore.saveWithReplaced(
        makeSaveInput({
          skillId: 'shared-slot',
          name: 'Shared Slot',
          workspaceRoot: workspaceA,
          content: '# v2\n',
        }),
      );

      await new Promise((resolve) => setTimeout(resolve, 200));
      expect(acceptRan).toBe(false);
      expect(
        existsSync(path.join(draftsDir, `${first.draft.draftId}.json`)),
      ).toBe(true);

      otherProcess.release();
      const [acceptedContent, saved] = await Promise.all([accept, save]);

      // The accept saw the draft as it was on disk once it held the lock; the
      // newer save then replaced it, so the old draft cannot be accepted again.
      expect(acceptedContent).toBe('# v1\n');
      expect(saved.replacedDraftIds).toEqual([first.draft.draftId]);
      expect(
        (await store.list(workspaceA)).map((draft) => draft.content),
      ).toEqual(['# v2\n']);
      const stale = await secondStore.acceptExclusive(
        first.draft.draftId,
        async (loaded) => loaded,
      );
      expect(stale).toBeNull();
    });

    it('refuses with a neutral message when the other process keeps the lock too long', async () => {
      const otherProcess = await acquireFileLock(lockFile());
      const impatient = new SkillDraftStore({
        draftsDir,
        logger,
        lockMaxWaitMs: 100,
      });

      const error = await impatient
        .saveWithReplaced(
          makeSaveInput({
            skillId: 'busy-slot',
            name: 'Busy Slot',
            workspaceRoot: workspaceA,
            content: '# busy\n',
          }),
        )
        .catch((e: unknown) => e);
      otherProcess.release();

      expect(error).toBeInstanceOf(Error);
      expect((error as Error).message).toBe(SKILL_DRAFTS_BUSY_MESSAGE);
      expect(await store.list(workspaceA)).toEqual([]);
    });
  });

  it('removes the accepted draft first and ignores a failing older record on accept', async () => {
    const first = await store.saveWithReplaced(
      makeSaveInput({
        skillId: 'accept-slot',
        name: 'Accept Slot',
        workspaceRoot: workspaceA,
        content: '# v1\n',
      }),
    );
    const failingStore = new SkillDraftStore({
      draftsDir,
      logger,
      unlink: async (targetPath) => {
        if (String(targetPath).endsWith(`${first.draft.draftId}.json`)) {
          throw Object.assign(new Error('EBUSY: resource busy'), {
            code: 'EBUSY',
          });
        }
        return fsUnlink(targetPath);
      },
    });
    const second = await failingStore.saveWithReplaced(
      makeSaveInput({
        skillId: 'accept-slot',
        name: 'Accept Slot',
        workspaceRoot: workspaceA,
        content: '# v2\n',
      }),
    );

    const removed = await failingStore.acceptExclusive(
      second.draft.draftId,
      async (_loaded, discardDraft) => discardDraft(),
    );

    expect(removed).toBe(true);
    expect(
      existsSync(path.join(draftsDir, `${second.draft.draftId}.json`)),
    ).toBe(false);
  });

  it('orders a stored createdAt without milliseconds by time', async () => {
    mkdirSync(draftsDir, { recursive: true });
    const first = await store.saveWithReplaced(
      makeSaveInput({
        skillId: 'order-slot',
        name: 'Order Slot',
        workspaceRoot: workspaceA,
        content: '# v1\n',
      }),
    );
    const file = path.join(draftsDir, `${first.draft.draftId}.json`);
    const record = JSON.parse(readFileSync(file, 'utf8')) as SkillDraftRecord;
    record.createdAt = '2999-01-01T00:00:00Z';
    writeFileSync(file, JSON.stringify(record), 'utf8');

    const second = await store.saveWithReplaced(
      makeSaveInput({
        skillId: 'order-slot',
        name: 'Order Slot',
        workspaceRoot: workspaceA,
        content: '# v2\n',
      }),
    );

    expect(Date.parse(second.draft.createdAt)).toBeGreaterThan(
      Date.parse('2999-01-01T00:00:00Z'),
    );
    expect(
      (await store.list(workspaceA)).map((draft) => draft.draftId),
    ).toEqual([second.draft.draftId]);
  });

  it('removes older same-slot records on discard and accept while never removing newer ones', async () => {
    mkdirSync(draftsDir, { recursive: true });
    const skillId = 'cleanup-slot';
    const pluginId = `ptah-harness-${skillId}`;
    const destinationPath = path.join(
      workspaceA,
      '.ptah',
      'plugins',
      pluginId,
      'skills',
      skillId,
      'SKILL.md',
    );
    const writeRaw = (
      draftId: string,
      createdAt: string,
      content: string,
    ): SkillDraftRecord => {
      const record: SkillDraftRecord = {
        draftId,
        skillId,
        name: 'Cleanup Slot',
        description: 'desc',
        allowedTools: [],
        scope: 'workspace',
        workspaceRoot: workspaceA,
        destinationPath,
        pluginId,
        content,
        proposedBy: { kind: 'agent', sessionId: 'sess-cleanup' },
        createdAt,
        contentHash: computeSkillDraftContentHash({
          scope: 'workspace',
          workspaceRoot: workspaceA,
          destinationPath,
          skillId,
          name: 'Cleanup Slot',
          description: 'desc',
          allowedTools: [],
          content,
        }),
      };
      writeFileSync(
        path.join(draftsDir, `${draftId}.json`),
        JSON.stringify(record),
        'utf8',
      );
      return record;
    };

    // 1. Discarding the newest draft removes older same-slot files too -> list() empty.
    const olderA = writeRaw(
      'slot-older-a',
      '2026-01-01T00:00:00.000Z',
      '# a1\n',
    );
    const newerA = writeRaw(
      'slot-newer-a',
      '2026-01-02T00:00:00.000Z',
      '# a2\n',
    );
    expect(await store.discard(newerA.draftId)).toBe(true);
    expect(await store.list(workspaceA)).toEqual([]);
    expect(existsSync(path.join(draftsDir, `${olderA.draftId}.json`))).toBe(
      false,
    );
    expect(existsSync(path.join(draftsDir, `${newerA.draftId}.json`))).toBe(
      false,
    );

    // 2. Discarding an older draft never removes a newer same-slot file.
    const olderB = writeRaw(
      'slot-older-b',
      '2026-01-01T00:00:00.000Z',
      '# b1\n',
    );
    const newerB = writeRaw(
      'slot-newer-b',
      '2026-01-02T00:00:00.000Z',
      '# b2\n',
    );
    expect(await store.discard(olderB.draftId)).toBe(true);
    expect(await store.list(workspaceA)).toEqual([newerB]);
    expect(existsSync(path.join(draftsDir, `${olderB.draftId}.json`))).toBe(
      false,
    );
    expect(existsSync(path.join(draftsDir, `${newerB.draftId}.json`))).toBe(
      true,
    );

    // 3. Accept discard callback removes both the accepted newest draft and older same-slot files -> list() empty.
    const olderC = writeRaw(
      'slot-older-c',
      '2026-01-01T00:00:00.000Z',
      '# c1\n',
    );
    const accepted = await store.acceptExclusive(
      newerB.draftId,
      async (loaded, discardDraft) => {
        expect(loaded?.draftId).toBe(newerB.draftId);
        return discardDraft();
      },
    );
    expect(accepted).toBe(true);
    expect(await store.list(workspaceA)).toEqual([]);
    expect(existsSync(path.join(draftsDir, `${olderC.draftId}.json`))).toBe(
      false,
    );
    expect(existsSync(path.join(draftsDir, `${newerB.draftId}.json`))).toBe(
      false,
    );
  });

  it('logs and succeeds in saveWithReplaced when deleting superseded or duplicate drafts fails with a non-ENOENT error', async () => {
    mkdirSync(draftsDir, { recursive: true });
    const skillId = 'cleanup-warn-slot';
    const pluginId = `ptah-harness-${skillId}`;
    const destinationPath = path.join(
      workspaceA,
      '.ptah',
      'plugins',
      pluginId,
      'skills',
      skillId,
      'SKILL.md',
    );
    const writeRaw = (
      draftId: string,
      createdAt: string,
      content: string,
    ): SkillDraftRecord => {
      const record: SkillDraftRecord = {
        draftId,
        skillId,
        name: 'Cleanup Warn Slot',
        description: 'desc',
        allowedTools: [],
        scope: 'workspace',
        workspaceRoot: workspaceA,
        destinationPath,
        pluginId,
        content,
        proposedBy: { kind: 'agent', sessionId: 'sess-warn' },
        createdAt,
        contentHash: computeSkillDraftContentHash({
          scope: 'workspace',
          workspaceRoot: workspaceA,
          destinationPath,
          skillId,
          name: 'Cleanup Warn Slot',
          description: 'desc',
          allowedTools: [],
          content,
        }),
      };
      writeFileSync(
        path.join(draftsDir, `${draftId}.json`),
        JSON.stringify(record),
        'utf8',
      );
      return record;
    };

    const older = writeRaw('warn-older', '2026-01-01T00:00:00.000Z', '# v1\n');
    const newerIdentical = writeRaw(
      'warn-newer',
      '2026-01-02T00:00:00.000Z',
      '# v2\n',
    );

    const eperm = Object.assign(new Error('EPERM: operation not permitted'), {
      code: 'EPERM',
    });
    const warnStore = new SkillDraftStore({
      draftsDir,
      logger,
      unlink: async (targetPath) => {
        if (String(targetPath).endsWith(`${older.draftId}.json`)) {
          throw eperm;
        }
        return fsUnlink(targetPath);
      },
    });

    // 1. Identical-draft branch logs warning and returns the identical draft when duplicate unlink fails.
    logger.warn.mockClear();
    const identicalRes = await warnStore.saveWithReplaced(
      makeSaveInput({
        skillId,
        name: 'Cleanup Warn Slot',
        description: 'desc',
        workspaceRoot: workspaceA,
        content: '# v2\n',
      }),
    );
    expect(identicalRes.draft.draftId).toBe(newerIdentical.draftId);
    expect(identicalRes.replacedDraftIds).toEqual([]);
    expect(logger.warn).toHaveBeenCalledWith(
      expect.stringContaining(
        `Failed to delete duplicate draft ${older.draftId}`,
      ),
      expect.objectContaining({ error: 'EPERM: operation not permitted' }),
    );
    expect(await warnStore.list(workspaceA)).toEqual([newerIdentical]);

    // 2. Superseded cleanup branch logs warning and returns the new draft when superseded unlink fails.
    logger.warn.mockClear();
    const replacedRes = await warnStore.saveWithReplaced(
      makeSaveInput({
        skillId,
        name: 'Cleanup Warn Slot',
        description: 'desc',
        workspaceRoot: workspaceA,
        content: '# v3\n',
      }),
    );
    expect(replacedRes.draft.content).toBe('# v3\n');
    expect(replacedRes.replacedDraftIds).toEqual([newerIdentical.draftId]);
    expect(logger.warn).toHaveBeenCalledWith(
      expect.stringContaining(
        `Failed to delete superseded draft ${older.draftId}`,
      ),
      expect.objectContaining({ error: 'EPERM: operation not permitted' }),
    );
    expect(await warnStore.list(workspaceA)).toEqual([replacedRes.draft]);
  });

  it('counts superseded files that cannot be deleted toward the storage limit, and recovers when they can', async () => {
    let locked = true;
    const lockedStore = new SkillDraftStore({
      draftsDir,
      logger,
      unlink: async (targetPath) => {
        if (locked && !path.basename(String(targetPath)).startsWith('.')) {
          throw Object.assign(new Error('EPERM: operation not permitted'), {
            code: 'EPERM',
          });
        }
        return fsUnlink(targetPath);
      },
    });
    const saveVersion = (version: number) =>
      lockedStore.saveWithReplaced(
        makeSaveInput({ content: `# version ${version}\n` }),
      );
    const storedFiles = () =>
      readdirSync(draftsDir).filter((name) => name.endsWith('.json'));

    const base = await lockedStore.save(
      makeSaveInput({ content: '# version 0\n' }),
    );
    // Stand in for many earlier replacements whose cleanup failed.
    for (let i = 1; i < MAX_SKILL_DRAFTS_STORED; i += 1) {
      const draftId = `stuck-${i}`;
      writeFileSync(
        path.join(draftsDir, `${draftId}.json`),
        JSON.stringify({
          ...base,
          draftId,
          createdAt: '2020-01-01T00:00:00.000Z',
        }),
        'utf8',
      );
    }

    // At the limit one replacement still works; its old file stays on disk.
    const { draft: latest } = await saveVersion(1);
    expect(storedFiles()).toHaveLength(MAX_SKILL_DRAFTS_STORED + 1);

    await expect(saveVersion(2)).rejects.toThrow(
      TOO_MANY_SKILL_DRAFTS_STORED_MESSAGE,
    );
    expect(storedFiles()).toHaveLength(MAX_SKILL_DRAFTS_STORED + 1);
    expect(await lockedStore.list(workspaceA)).toEqual([latest]);

    locked = false;
    const { draft: final, replacedDraftIds } = await saveVersion(3);
    expect(replacedDraftIds).toHaveLength(MAX_SKILL_DRAFTS_STORED + 1);
    expect(storedFiles()).toEqual([`${final.draftId}.json`]);
  });
});
