import 'reflect-metadata';
import {
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { CommandDiscoveryService } from './command-discovery.service';

const os = jest.requireActual<typeof import('os')>('os');
const fs = jest.requireActual<typeof import('node:fs/promises')>(
  'node:fs/promises',
);

function writeCommand(file: string, name: string, template: string): void {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(
    file,
    `---\nname: ${name}\ndescription: ${name} command\n---\n${template}\n`,
  );
}

function link(
  target: string,
  entry: string,
  type: 'file' | 'dir' = 'file',
): boolean {
  mkdirSync(dirname(entry), { recursive: true });
  try {
    symlinkSync(target, entry, type);
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EPERM') throw error;
    console.warn(
      `Skipping link test because symlinkSync returned EPERM for ${entry}`,
    );
    return false;
  }
}

describe('project command containment', () => {
  let temp: string;
  let root: string;
  let project: string;
  let skills: string;
  let user: string;
  let service: CommandDiscoveryService;
  let warn: jest.Mock;

  beforeEach(() => {
    temp = mkdtempSync(join(tmpdir(), 'command-discovery-'));
    root = join(temp, 'ws');
    project = join(root, '.claude', 'commands');
    skills = join(root, '.claude', 'skills');
    const home = join(temp, 'home');
    user = join(home, '.claude', 'commands');
    mkdirSync(skills, { recursive: true });
    mkdirSync(user, { recursive: true });
    jest.spyOn(os, 'homedir').mockReturnValue(home);
    warn = jest.fn();
    type Args = ConstructorParameters<typeof CommandDiscoveryService>;
    service = new CommandDiscoveryService(
      { getWorkspaceRoot: () => root } as Args[0],
      {} as Args[1],
      { captureException: jest.fn() } as unknown as Args[2],
      { warn, debug: jest.fn() } as unknown as Args[3],
    );
  });

  afterEach(() => {
    jest.restoreAllMocks();
    service.dispose();
    rmSync(temp, { recursive: true, force: true });
  });

  it('excludes outside commands from cold and warm searches without opening them', async () => {
    const outside = join(temp, 'outside.md');
    const name = 'private-outside-command';
    writeCommand(outside, name, 'private marker');
    if (!link(outside, join(project, name + '.md'))) return;
    const local = join(project, 'nested', 'local.md');
    writeCommand(local, 'local', 'local command');
    const discover = jest.spyOn(service, 'discoverCommands');
    const open = jest.spyOn(fs, 'open');

    for (let call = 0; call < 2; call++) {
      await expect(
        service.searchCommands({ query: name, workspaceRoot: root }),
      ).resolves.toEqual({ success: true, commands: [] });
    }
    const all = await service.searchCommands({ query: '', workspaceRoot: root });
    expect(discover).toHaveBeenCalledTimes(1);
    expect(all.commands?.filter((c) => c.scope === 'project')).toEqual([
      expect.objectContaining({ name: 'local', filePath: local }),
    ]);
    expect(JSON.stringify(all)).not.toContain('private marker');
    expect(open).toHaveBeenCalledTimes(1);
    expect(open.mock.calls[0][0]).toBe(await fs.realpath(local));
  });

  it('opens a contained command target and keeps the lexical name and path', async () => {
    const target = join(root, 'docs', 'real.md');
    const entry = join(project, 'alias.md');
    writeCommand(target, 'real', 'inside marker');
    if (!link(target, entry)) return;
    const open = jest.spyOn(fs, 'open');
    const result = await service.discoverCommands(root);
    expect(result.commands).toContainEqual(
      expect.objectContaining({
        scope: 'project',
        name: 'alias',
        template: expect.stringContaining('inside marker'),
        filePath: entry,
      }),
    );
    expect(open).toHaveBeenCalledWith(
      await fs.realpath(target),
      expect.any(Number),
    );
  });

  it('skips an escaping command directory before listing it and warns once', async () => {
    const outside = join(temp, 'outside');
    writeCommand(join(outside, 'hidden.md'), 'hidden', 'private');
    if (!link(outside, project, 'dir')) return;
    const readdir = jest.spyOn(fs, 'readdir');
    for (let call = 0; call < 2; call++) {
      const result = await service.discoverCommands(root);
      expect(result.success).toBe(true);
      expect(result.commands?.filter((c) => c.scope === 'project')).toEqual([]);
    }
    expect(readdir.mock.calls.map(([dir]) => dir)).toEqual([
      await fs.realpath(skills),
      user,
      await fs.realpath(skills),
      user,
    ]);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn).toHaveBeenCalledWith(
      expect.any(String),
      expect.objectContaining({ dir: project }),
    );
  });

  it('does not list a linked skills directory outside the workspace', async () => {
    const outside = join(temp, 'outside');
    writeCommand(join(outside, 'hidden', 'SKILL.md'), 'hidden', 'private');
    rmSync(skills, { recursive: true });
    if (!link(outside, skills, 'dir')) return;
    const readdir = jest.spyOn(fs, 'readdir');
    const result = await service.discoverCommands(root);
    expect(result.commands?.filter((c) => c.source === 'skill')).toEqual([]);
    expect(readdir.mock.calls).toEqual([[user, { withFileTypes: true }]]);
    expect(warn).toHaveBeenCalledWith(
      expect.any(String),
      expect.objectContaining({ dir: skills }),
    );
  });

  it('keeps only linked skills whose SKILL.md resolves inside the workspace', async () => {
    mkdirSync(project, { recursive: true });
    const outside = join(temp, 'outside');
    const inside = join(root, 'inside');
    writeCommand(join(outside, 'SKILL.md'), 'outside', 'private');
    writeCommand(join(inside, 'SKILL.md'), 'inside', 'available');
    if (!link(outside, join(skills, 'external'), 'dir')) return;
    if (!link(inside, join(skills, 'internal'), 'dir')) return;
    const open = jest.spyOn(fs, 'open');
    const result = await service.discoverCommands(root);
    expect(result.commands?.filter((c) => c.source === 'skill')).toEqual([
      expect.objectContaining({
        name: 'inside',
        filePath: join(skills, 'internal', 'SKILL.md'),
      }),
    ]);
    expect(open).toHaveBeenCalledTimes(1);
    expect(open.mock.calls[0][0]).toBe(
      await fs.realpath(join(inside, 'SKILL.md')),
    );
    expect(warn).toHaveBeenCalledWith(
      expect.any(String),
      expect.objectContaining({ dir: join(skills, 'external', 'SKILL.md') }),
    );
  });

  it('rejects a linked SKILL.md even in a real skill directory', async () => {
    const outside = join(temp, 'private.md');
    writeCommand(outside, 'private', 'private');
    if (!link(outside, join(skills, 'local', 'SKILL.md'))) return;
    const open = jest.spyOn(fs, 'open');
    const result = await service.discoverCommands(root);
    expect(result.commands?.filter((c) => c.source === 'skill')).toEqual([]);
    expect(open).not.toHaveBeenCalled();
  });

  it('follows user dotfile links outside home and the workspace', async () => {
    const target = join(temp, 'dotfiles', 'real.md');
    const entry = join(user, 'alias.md');
    writeCommand(target, 'real', 'user marker');
    if (!link(target, entry)) return;
    const result = await service.discoverCommands(root);
    expect(result.commands).toContainEqual(
      expect.objectContaining({ scope: 'user', filePath: entry }),
    );
  });

  it('lists only user commands after workspace realpath fails', async () => {
    writeCommand(join(project, 'project.md'), 'project', 'unavailable');
    writeCommand(join(skills, 'skill', 'SKILL.md'), 'skill', 'unavailable');
    const entry = join(user, 'user.md');
    writeCommand(entry, 'user', 'available');
    const resolve = jest.spyOn(fs, 'realpath').mockRejectedValue(
      Object.assign(new Error('permission denied'), { code: 'EACCES' }),
    );
    const readdir = jest.spyOn(fs, 'readdir');
    const result = await service.discoverCommands(root);
    expect(result.success).toBe(true);
    expect(resolve.mock.calls).toEqual([[root]]);
    expect(readdir.mock.calls).toEqual([[user, { withFileTypes: true }]]);
    expect(result.commands?.filter((c) => c.scope !== 'builtin')).toEqual([
      expect.objectContaining({ scope: 'user', name: 'user', filePath: entry }),
    ]);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn).toHaveBeenCalledWith(
      expect.any(String),
      expect.objectContaining({ dir: root }),
    );
  });
});
