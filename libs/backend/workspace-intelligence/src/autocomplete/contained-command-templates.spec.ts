import 'reflect-metadata';
import {
  mkdirSync,
  mkdtempSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { RpcUserError } from '@ptah-extension/vscode-core';
import { ContainedCommandTemplates } from './contained-command-templates';

describe('ContainedCommandTemplates', () => {
  let root: string;
  let workspaceRoot: string;
  let homeDir: string;
  let outsideDir: string;
  let templates: ContainedCommandTemplates;

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'contained-cmd-templates-'));
    workspaceRoot = join(root, 'workspace');
    homeDir = join(root, 'home');
    outsideDir = join(root, 'outside');
    mkdirSync(workspaceRoot, { recursive: true });
    mkdirSync(homeDir, { recursive: true });
    mkdirSync(outsideDir, { recursive: true });
    templates = new ContainedCommandTemplates({
      homeDir: () => homeDir,
    });
  });

  afterEach(() => {
    rmSync(root, { recursive: true, force: true });
  });

  function writeProjectCmd(relPath: string, content: string): string {
    const target = join(workspaceRoot, '.claude', 'commands', relPath);
    mkdirSync(join(target, '..'), { recursive: true });
    writeFileSync(target, content, 'utf8');
    return target;
  }

  function writeUserCmd(relPath: string, content: string): string {
    const target = join(homeDir, '.claude', 'commands', relPath);
    mkdirSync(join(target, '..'), { recursive: true });
    writeFileSync(target, content, 'utf8');
    return target;
  }

  it('treats absent optional command directories as empty without scan failure', async () => {
    const listed = await templates.list({
      workspaceRoot,
      providerId: 'antigravity-cli',
      sessionId: 's1',
    });
    expect(listed).toEqual([]);

    const scan = await templates.scanForDispatch({
      workspaceRoot,
      providerId: 'antigravity-cli',
      sessionId: 's1',
    });
    expect(scan.scanFailed).toBe(false);
    expect(scan.entries.size).toBe(0);
    expect(scan.errored.size).toBe(0);
  });

  it('scans project and user .claude/commands recursively, never .claude/skills, with project winning', async () => {
    writeProjectCmd(
      'nested/review.v2.md',
      '---\ndescription: Project review\n---\nRun project review on $ARGUMENTS',
    );
    writeUserCmd(
      'review.v2.md',
      '---\ndescription: User review\n---\nRun user review',
    );
    writeUserCmd('helper.md', 'Help with: $ARGUMENTS');

    const skillDir = join(workspaceRoot, '.claude', 'skills', 'hidden-skill');
    mkdirSync(skillDir, { recursive: true });
    writeFileSync(join(skillDir, 'SKILL.md'), 'Skill body', 'utf8');

    const listed = await templates.list({
      workspaceRoot,
      providerId: 'antigravity-cli',
      sessionId: 's1',
    });
    expect(
      listed.map((r) => ({
        name: r.name,
        scope: r.scope,
        description: r.description,
      })),
    ).toEqual([
      { name: 'review.v2', scope: 'project', description: 'Project review' },
      { name: 'helper', scope: 'user', description: 'Help with: $ARGUMENTS' },
    ]);

    const scan = await templates.scanForDispatch({
      workspaceRoot,
      providerId: 'antigravity-cli',
      sessionId: 's1',
    });
    expect(scan.entries.has('hidden-skill')).toBe(false);
    const reviewRef = scan.entries.get('review.v2');
    if (!reviewRef) throw new Error('Expected review.v2 template ref');
    await expect(templates.read(reviewRef)).resolves.toBe(
      'Run project review on $ARGUMENTS',
    );
  });

  it('gives each template the file that was read', async () => {
    const inner = writeProjectCmd('nested.md/nested.md', 'Inner text');
    const target = writeUserCmd('folder/target.md', 'Linked text');
    symlinkSync(target, join(homeDir, '.claude', 'commands', 'linked.md'));

    const listed = await templates.list({ workspaceRoot });
    const identity = (file: string) => {
      const { dev, ino } = statSync(file);
      return { realPath: realpathSync(file), dev, ino };
    };
    const files = new Map(listed.map((ref) => [ref.name, ref.file]));
    expect(files.get('nested')).toEqual(identity(inner));
    expect(files.get('linked')).toEqual(identity(target));
  });

  it('rejects escaping project and user symlinks without falling back to user and without leaking paths', async () => {
    const secretFile = join(outsideDir, 'secret.md');
    writeFileSync(secretFile, 'Top secret', 'utf8');

    const projCommandsDir = join(workspaceRoot, '.claude', 'commands');
    mkdirSync(projCommandsDir, { recursive: true });
    symlinkSync(secretFile, join(projCommandsDir, 'evil.md'));
    writeUserCmd('evil.md', 'Safe user fallback');

    const userCommandsDir = join(homeDir, '.claude', 'commands');
    mkdirSync(userCommandsDir, { recursive: true });
    symlinkSync(secretFile, join(userCommandsDir, 'user-evil.md'));

    // Also symlink to a workspace file outside .claude/commands
    const outsideCmds = join(workspaceRoot, 'notes.md');
    writeFileSync(outsideCmds, 'Workspace note', 'utf8');
    symlinkSync(outsideCmds, join(projCommandsDir, 'escape-commands.md'));

    const listed = await templates.list({
      workspaceRoot,
      providerId: 'antigravity-cli',
      sessionId: 's1',
    });
    expect(listed).toEqual([]);

    const scan = await templates.scanForDispatch({
      workspaceRoot,
      providerId: 'antigravity-cli',
      sessionId: 's1',
    });
    expect(scan.entries.size).toBe(0);
    expect(scan.errored.has('evil')).toBe(true);
    expect(scan.errored.has('user-evil')).toBe(true);
    expect(scan.errored.has('escape-commands')).toBe(true);
  });

  it.each(['outside', 'missing'])(
    'keeps valid commands when other links lead %s the command folders',
    async (kind) => {
      writeProjectCmd('review.md', 'Project review');
      const pack = join(outsideDir, 'pack');
      if (kind === 'outside') {
        mkdirSync(join(pack, 'commands'), { recursive: true });
        writeFileSync(join(pack, 'commands', 'secret.md'), 'Secret', 'utf8');
      }
      symlinkSync(pack, join(workspaceRoot, '.claude', 'commands', 'pack'));
      symlinkSync(pack, join(homeDir, '.claude'));

      const scan = await templates.scanForDispatch({
        workspaceRoot,
        providerId: 'antigravity-cli',
        sessionId: 's1',
      });
      expect([...scan.entries.keys()]).toEqual(['review']);
      expect(scan.scanFailed).toBe(false);
    },
  );

  it.each([
    '.claude',
    '.claude/commands',
    '.claude/commands/shared',
    '.claude/commands/pack.md',
  ])(
    'does not run a user command when the project folder %s leads outside',
    async (link) => {
      const nested = link.startsWith('.claude/commands/');
      if (nested) writeProjectCmd('review.md', 'Project review');
      writeUserCmd('deploy.md', 'User deploy');
      mkdirSync(join(workspaceRoot, link, '..'), { recursive: true });
      symlinkSync(outsideDir, join(workspaceRoot, link));
      const scope = {
        workspaceRoot,
        providerId: 'antigravity-cli',
        sessionId: 's1',
      };
      const winners = nested ? ['review'] : [];

      const listed = await templates.list(scope);
      expect(listed.map((command) => command.name)).toEqual(winners);
      const scan = await templates.scanForDispatch(scope);
      expect([...scan.entries.keys()]).toEqual(winners);
      expect(scan.errored.has('deploy')).toBe(true);
      expect(scan.scanFailed).toBe(false);
    },
  );

  it('ignores an editor lock link, which leads to nothing', async () => {
    writeProjectCmd('review.md', 'Project review');
    writeUserCmd('deploy.md', 'User deploy');
    symlinkSync(
      'user@host.1234',
      join(workspaceRoot, '.claude', 'commands', '.#review.md'),
    );
    const scan = await templates.scanForDispatch({
      workspaceRoot,
      providerId: 'antigravity-cli',
      sessionId: 's1',
    });
    expect([...scan.entries.keys()].sort()).toEqual(['deploy', 'review']);
    expect(scan.scanFailed).toBe(false);
  });

  it('keeps only project winners when the user scan fails, and none when the project scan fails', async () => {
    writeProjectCmd('review.md', 'Project review');
    writeUserCmd('helper.md', 'User helper');
    const loop = (base: string) =>
      symlinkSync('loop', join(base, '.claude', 'commands', 'loop'));
    const scope = {
      workspaceRoot,
      providerId: 'antigravity-cli',
      sessionId: 's1',
    };

    loop(homeDir);
    const userFailed = await templates.scanForDispatch(scope);
    expect(userFailed.scanFailed).toBe(true);
    expect([...userFailed.entries.keys()]).toEqual(['review']);

    loop(workspaceRoot);
    const projectFailed = await templates.scanForDispatch(scope);
    expect(projectFailed.scanFailed).toBe(true);
    expect(projectFailed.entries.size).toBe(0);
  });

  it('lists only commands that dispatch accepts when a scan fails', async () => {
    writeProjectCmd('review.md', 'Project review');
    writeUserCmd('helper.md', 'User helper');
    const loop = (base: string) =>
      symlinkSync('loop', join(base, '.claude', 'commands', 'loop'));
    const scope = {
      workspaceRoot,
      providerId: 'antigravity-cli',
      sessionId: 's1',
    };

    loop(homeDir);
    expect((await templates.list(scope)).map((ref) => ref.name)).toEqual([
      'review',
    ]);
    const scan = await templates.scanForDispatch(scope);
    expect([...scan.entries.keys()]).toEqual(['review']);

    loop(workspaceRoot);
    expect(await templates.list(scope)).toEqual([]);
  });

  it.each([
    'js',
    'javascript',
    'JS',
    'JavaScript',
    ' js',
    'js ',
    '\rjs',
    '\rJavaScript',
    'coffee',
    'json',
    'toml',
    'constructor',
  ])(
    'accepts only YAML frontmatter and reads "---%s" as text',
    async (language) => {
      const probe = '__ptahFrontmatterProbe';
      const globals = globalThis as unknown as Record<string, unknown>;
      delete globals[probe];
      const content = `---${language}\n(globalThis.${probe} = true, { description: 'from code' })\n---\nBody`;
      writeProjectCmd('probe.md', content);
      const scope = {
        workspaceRoot,
        providerId: 'antigravity-cli',
        sessionId: 's1',
      };
      try {
        const listed = await templates.list(scope);
        expect(listed.map((ref) => ref.name)).toEqual(['probe']);
        expect(listed[0].description).not.toBe('from code');
        const scan = await templates.scanForDispatch(scope);
        const ref = scan.entries.get('probe');
        if (!ref) throw new Error('Expected the probe template');
        expect(await templates.read(ref)).toContain('Body');
        expect(globals[probe]).toBeUndefined();
      } finally {
        delete globals[probe];
      }
    },
  );

  it.each(['yaml', 'yml', ' YAML'])(
    'still reads "---%s" as YAML frontmatter',
    async (language) => {
      writeProjectCmd(
        'typed.md',
        `---${language}\ndescription: Typed\n---\nBody`,
      );
      const listed = await templates.list({
        workspaceRoot,
        providerId: 'antigravity-cli',
      });
      expect(listed[0].description).toBe('Typed');
    },
  );

  it('marks same-scope folded-name duplicates as errored without falling back to user', async () => {
    writeProjectCmd('a/Review.md', 'One');
    writeProjectCmd('b/review.md', 'Two');
    writeUserCmd('review.md', 'User fallback');

    const listed = await templates.list({
      workspaceRoot,
      providerId: 'antigravity-cli',
      sessionId: 's1',
    });
    expect(listed).toEqual([]);

    const scan = await templates.scanForDispatch({
      workspaceRoot,
      providerId: 'antigravity-cli',
      sessionId: 's1',
    });
    expect(scan.entries.has('review')).toBe(false);
    expect(scan.errored.has('review')).toBe(true);
  });

  it('detects deleted project winner even after another session refreshes and falls back to user', async () => {
    const projectFoo = writeProjectCmd('foo.md', 'Project foo');
    writeUserCmd('foo.md', 'User foo');

    // Session 1 lists project/foo.md as the winner.
    const s1List = await templates.list({
      workspaceRoot,
      providerId: 'antigravity-cli',
      sessionId: 'session-1',
    });
    expect(s1List.map((r) => r.scope)).toEqual(['project']);

    // Project file is deleted; user file remains.
    unlinkSync(projectFoo);

    // Session 2 refreshes and sees user/foo.md.
    const s2List = await templates.list({
      workspaceRoot,
      providerId: 'antigravity-cli',
      sessionId: 'session-2',
    });
    expect(s2List.map((r) => r.scope)).toEqual(['user']);

    // Session 1's dispatch MUST reject 'foo' rather than silently switching to user/foo.md.
    const s1Scan = await templates.scanForDispatch({
      workspaceRoot,
      providerId: 'antigravity-cli',
      sessionId: 'session-1',
    });
    expect(s1Scan.entries.has('foo')).toBe(false);
    expect(s1Scan.errored.has('foo')).toBe(true);

    // Session 2's dispatch succeeds with its own user winner.
    const s2Scan = await templates.scanForDispatch({
      workspaceRoot,
      providerId: 'antigravity-cli',
      sessionId: 'session-2',
    });
    const s2FooRef = s2Scan.entries.get('foo');
    expect(s2FooRef?.scope).toBe('user');
    if (!s2FooRef) throw new Error('Expected user foo ref');
    await expect(templates.read(s2FooRef)).resolves.toBe('User foo');
  });

  it('rejects a file swapped between scan and read via contained dev/ino check without leaking paths', async () => {
    const filePath = writeProjectCmd('swap.md', 'Original');
    const scan = await templates.scanForDispatch({
      workspaceRoot,
      providerId: 'antigravity-cli',
      sessionId: 's1',
    });
    const ref = scan.entries.get('swap');
    if (!ref) throw new Error('Expected swap ref');

    // Keep the first file: a deleted file can give its inode to the new one.
    renameSync(filePath, join(outsideDir, 'swap.md'));
    writeFileSync(filePath, 'Swapped content', 'utf8');

    let caught: unknown;
    try {
      await templates.read(ref);
    } catch (err) {
      caught = err;
    }
    expect(caught).toBeInstanceOf(RpcUserError);
    const rpcErr = caught as RpcUserError;
    expect(rpcErr.errorCode).toBe('PROVIDER_SESSION_UNSUPPORTED_OPTION');
    expect(rpcErr.message).toContain('/swap');
    expect(rpcErr.message).not.toContain(workspaceRoot);
    expect(rpcErr.message).not.toContain(filePath);
  });

  it('strips frontmatter leniently and rejects frontmatter-only or blank files with pathless RpcUserError', async () => {
    writeProjectCmd(
      'fm-only.md',
      '---\ndescription: Step: (1) only metadata\n---\n   \n',
    );
    writeProjectCmd('blank.md', '   \n\t\n');
    writeProjectCmd(
      'valid.md',
      '---\ndescription: Works: with colon\n---\nBody text here',
    );

    const scan = await templates.scanForDispatch({
      workspaceRoot,
      providerId: 'antigravity-cli',
      sessionId: 's1',
    });

    const fmOnlyRef = scan.entries.get('fm-only');
    expect(fmOnlyRef?.description).toBe('Step: (1) only metadata');
    if (!fmOnlyRef) throw new Error('Expected fm-only ref');
    await expect(templates.read(fmOnlyRef)).rejects.toMatchObject({
      name: 'RpcUserError',
      errorCode: 'PROVIDER_SESSION_UNSUPPORTED_OPTION',
    });

    const blankRef = scan.entries.get('blank');
    if (!blankRef) throw new Error('Expected blank ref');
    await expect(templates.read(blankRef)).rejects.toMatchObject({
      name: 'RpcUserError',
      errorCode: 'PROVIDER_SESSION_UNSUPPORTED_OPTION',
    });

    const validRef = scan.entries.get('valid');
    expect(validRef?.description).toBe('Works: with colon');
    if (!validRef) throw new Error('Expected valid ref');
    await expect(templates.read(validRef)).resolves.toBe('Body text here');
  });

  it('ignores stale list completions so an older scan cannot overwrite a newer ledger', async () => {
    const projectFoo = writeProjectCmd('foo.md', 'Project foo');
    writeUserCmd('foo.md', 'User foo');

    let releaseSlow!: () => void;
    const slowGate = new Promise<void>((resolve) => {
      releaseSlow = resolve;
    });
    let reachGate!: () => void;
    const atGate = new Promise<void>((resolve) => {
      reachGate = resolve;
    });

    let slowCall = true;
    const gatedTemplates = new ContainedCommandTemplates({
      homeDir: () => homeDir,
      onBeforeScanDir: async () => {
        if (slowCall) {
          slowCall = false;
          reachGate();
          await slowGate;
        }
      },
    });

    // Start slow list #1 while project/foo.md exists.
    const list1 = gatedTemplates.list({
      workspaceRoot,
      providerId: 'antigravity-cli',
      sessionId: 's1',
    });

    // List #1 must hold the gate, or list #2 can take it and never end.
    await atGate;

    // Delete project/foo.md and run fast list #2.
    unlinkSync(projectFoo);
    const list2Result = await gatedTemplates.list({
      workspaceRoot,
      providerId: 'antigravity-cli',
      sessionId: 's1',
    });
    expect(list2Result.map((r) => r.scope)).toEqual(['user']);

    // Release slow list #1; its stale completion must not overwrite ledger with project scope.
    releaseSlow();
    await list1;

    const scan = await gatedTemplates.scanForDispatch({
      workspaceRoot,
      providerId: 'antigravity-cli',
      sessionId: 's1',
    });
    expect(scan.entries.get('foo')?.scope).toBe('user');
  });

  describe('adoptDraft', () => {
    it('refuses a listed project command deleted (with same-name user file) between draft menu and first send', async () => {
      const projectFoo = writeProjectCmd('foo.md', 'Project foo');
      writeUserCmd('foo.md', 'User foo');

      // Draft menu lists under __draft__ (no sessionId).
      const draftList = await templates.list({
        workspaceRoot,
        providerId: 'antigravity-cli',
      });
      expect(draftList.map((r) => r.scope)).toEqual(['project']);

      // Project command is deleted before the first send creates session-1.
      unlinkSync(projectFoo);

      templates.adoptDraft({
        workspaceRoot,
        providerId: 'antigravity-cli',
        sessionId: 'session-1',
      });

      const scan = await templates.scanForDispatch({
        workspaceRoot,
        providerId: 'antigravity-cli',
        sessionId: 'session-1',
      });
      expect(scan.entries.has('foo')).toBe(false);
      expect(scan.errored.has('foo')).toBe(true);
    });

    it('refuses a listed command swapped between draft menu and first send', async () => {
      const projectFoo = writeProjectCmd('foo.md', 'Original');

      await templates.list({
        workspaceRoot,
        providerId: 'antigravity-cli',
      });

      // Keep the first file: a deleted file can give its inode to the new one.
      renameSync(projectFoo, join(outsideDir, 'foo.md'));
      writeFileSync(projectFoo, 'Swapped content', 'utf8');

      templates.adoptDraft({
        workspaceRoot,
        providerId: 'antigravity-cli',
        sessionId: 'session-1',
      });

      const scan = await templates.scanForDispatch({
        workspaceRoot,
        providerId: 'antigravity-cli',
        sessionId: 'session-1',
      });
      expect(scan.entries.has('foo')).toBe(false);
      expect(scan.errored.has('foo')).toBe(true);
    });

    it('never replaces an existing session ledger and copies rather than sharing/deleting the draft ledger', async () => {
      const projectFoo = writeProjectCmd('foo.md', 'Project foo');
      writeUserCmd('foo.md', 'User foo');

      // Draft sees project/foo.md.
      await templates.list({
        workspaceRoot,
        providerId: 'antigravity-cli',
      });

      // Delete project/foo.md, then session-existing lists user/foo.md directly.
      unlinkSync(projectFoo);
      await templates.list({
        workspaceRoot,
        providerId: 'antigravity-cli',
        sessionId: 'session-existing',
      });

      // Calling adoptDraft for session-existing must NOT replace its user ledger with draft's project ledger.
      templates.adoptDraft({
        workspaceRoot,
        providerId: 'antigravity-cli',
        sessionId: 'session-existing',
      });
      const existingScan = await templates.scanForDispatch({
        workspaceRoot,
        providerId: 'antigravity-cli',
        sessionId: 'session-existing',
      });
      expect(existingScan.entries.get('foo')?.scope).toBe('user');
      expect(existingScan.errored.has('foo')).toBe(false);

      // Draft ledger was neither deleted nor shared: another new draft session still adopts it independently.
      templates.adoptDraft({
        workspaceRoot,
        providerId: 'antigravity-cli',
        sessionId: 'session-fresh-1',
      });
      // Mutating session-fresh-1 via list must not affect draft or session-fresh-2.
      await templates.list({
        workspaceRoot,
        providerId: 'antigravity-cli',
        sessionId: 'session-fresh-1',
      });
      templates.adoptDraft({
        workspaceRoot,
        providerId: 'antigravity-cli',
        sessionId: 'session-fresh-2',
      });
      const fresh2Scan = await templates.scanForDispatch({
        workspaceRoot,
        providerId: 'antigravity-cli',
        sessionId: 'session-fresh-2',
      });
      expect(fresh2Scan.entries.has('foo')).toBe(false);
      expect(fresh2Scan.errored.has('foo')).toBe(true);
    });

    it('is a no-op when no draft ledger exists or when sessionId is omitted', async () => {
      writeUserCmd('foo.md', 'User foo');

      templates.adoptDraft({
        workspaceRoot,
        providerId: 'antigravity-cli',
      });
      templates.adoptDraft({
        workspaceRoot,
        providerId: 'antigravity-cli',
        sessionId: 'session-no-draft',
      });

      const scan = await templates.scanForDispatch({
        workspaceRoot,
        providerId: 'antigravity-cli',
        sessionId: 'session-no-draft',
      });
      expect(scan.entries.get('foo')?.scope).toBe('user');
      expect(scan.errored.size).toBe(0);
    });

    it('does not adopt a draft from a different providerId or workspaceRoot', async () => {
      const otherWorkspace = join(root, 'workspace-other');
      mkdirSync(otherWorkspace, { recursive: true });
      const projectFoo = writeProjectCmd('foo.md', 'Project foo');
      writeUserCmd('foo.md', 'User foo');

      // Draft listed under workspaceRoot + antigravity-cli.
      await templates.list({
        workspaceRoot,
        providerId: 'antigravity-cli',
      });
      unlinkSync(projectFoo);

      // Different providerId on same workspaceRoot must not adopt.
      templates.adoptDraft({
        workspaceRoot,
        providerId: 'gemini-api',
        sessionId: 'sess-other-provider',
      });
      const otherProviderScan = await templates.scanForDispatch({
        workspaceRoot,
        providerId: 'gemini-api',
        sessionId: 'sess-other-provider',
      });
      expect(otherProviderScan.entries.get('foo')?.scope).toBe('user');
      expect(otherProviderScan.errored.has('foo')).toBe(false);

      // Different workspaceRoot with same providerId must not adopt.
      templates.adoptDraft({
        workspaceRoot: otherWorkspace,
        providerId: 'antigravity-cli',
        sessionId: 'sess-other-ws',
      });
      const otherWsScan = await templates.scanForDispatch({
        workspaceRoot: otherWorkspace,
        providerId: 'antigravity-cli',
        sessionId: 'sess-other-ws',
      });
      expect(otherWsScan.entries.get('foo')?.scope).toBe('user');
      expect(otherWsScan.errored.has('foo')).toBe(false);
    });
  });
});
