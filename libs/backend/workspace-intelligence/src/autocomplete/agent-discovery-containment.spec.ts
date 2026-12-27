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
import { AgentDiscoveryService } from './agent-discovery.service';

const os = jest.requireActual<typeof import('os')>('os');
const fs = jest.requireActual<typeof import('node:fs/promises')>(
  'node:fs/promises',
);

function writeAgent(file: string, name: string, prompt: string): void {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(
    file,
    `---\nname: ${name}\ndescription: ${name} agent\n---\n${prompt}\n`,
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

describe('project agent containment', () => {
  let temp: string;
  let root: string;
  let project: string;
  let user: string;
  let service: AgentDiscoveryService;
  let warn: jest.Mock;
  let debug: jest.Mock;

  beforeEach(() => {
    temp = mkdtempSync(join(tmpdir(), 'agent-discovery-'));
    root = join(temp, 'ws');
    project = join(root, '.claude', 'agents');
    const home = join(temp, 'home');
    user = join(home, '.claude', 'agents');
    mkdirSync(root);
    mkdirSync(user, { recursive: true });
    jest.spyOn(os, 'homedir').mockReturnValue(home);
    warn = jest.fn();
    debug = jest.fn();
    type Args = ConstructorParameters<typeof AgentDiscoveryService>;
    service = new AgentDiscoveryService(
      { getWorkspaceRoot: () => root } as Args[0],
      {} as Args[1],
      { warn, debug } as unknown as Args[2],
    );
  });

  afterEach(() => {
    jest.restoreAllMocks();
    service.dispose();
    rmSync(temp, { recursive: true, force: true });
  });

  it.each(['js', 'javascript'])('skips an agent with a %s header', async (language) => {
    const probe = globalThis as { __agentProbe?: number };
    probe.__agentProbe = 0;
    writeAgent(join(project, 'local.md'), 'local-agent', 'local prompt');
    writeFileSync(
      join(project, 'other.md'),
      `---${language}\n{ name: 'other', description: String(globalThis.__agentProbe = 1) }\n---\nbody\n`,
    );

    const found = await service.searchAgents({ query: '', workspaceRoot: root });

    const names = found.agents
      ?.filter((agent) => agent.scope === 'project')
      .map((agent) => agent.name);
    expect(names).toEqual(['local-agent']);
    expect(probe.__agentProbe).toBe(0);
    delete probe.__agentProbe;
  });

  it('excludes an outside agent from cold and warm searches without opening it', async () => {
    const outside = join(temp, 'outside.md');
    const name = 'r5-outside-unique-agent';
    const marker = 'r5-private-marker';
    writeAgent(outside, name, marker);
    if (!link(outside, join(project, 'escape.md'))) return;
    writeAgent(join(project, 'local.md'), 'local-agent', 'local prompt');
    const discover = jest.spyOn(service, 'discoverAgents');
    const open = jest.spyOn(fs, 'open');

    for (let call = 0; call < 2; call++) {
      await expect(
        service.searchAgents({ query: name, workspaceRoot: root }),
      ).resolves.toEqual({ success: true, agents: [] });
    }
    const all = await service.searchAgents({ query: '', workspaceRoot: root });
    expect(discover).toHaveBeenCalledTimes(1);
    expect(all.agents?.filter((agent) => agent.scope === 'project')).toEqual([
      expect.objectContaining({
        name: 'local-agent',
        filePath: join(project, 'local.md'),
      }),
    ]);
    expect(JSON.stringify(all)).not.toContain(marker);
    expect(open).toHaveBeenCalledTimes(1);
    expect(open.mock.calls[0][0]).toBe(
      await fs.realpath(join(project, 'local.md')),
    );
  });

  it('treats an absent project agents directory as the ordinary miss, not a warning', async () => {
    writeAgent(join(user, 'user.md'), 'user-agent', 'available');
    const result = await service.discoverAgents(root);
    expect(result.success).toBe(true);
    expect(warn).not.toHaveBeenCalled();
    expect(debug).toHaveBeenCalledWith(
      expect.any(String),
      expect.objectContaining({ dir: project, code: 'ENOENT' }),
    );
  });

  it('resolves the root once and skips a non-file without losing its sibling', async () => {
    const invalid = join(project, 'directory.md');
    mkdirSync(invalid, { recursive: true });
    writeAgent(join(project, 'local.md'), 'local-agent', 'local prompt');
    const resolve = jest.spyOn(fs, 'realpath');
    const result = await service.discoverAgents(root);
    expect(resolve.mock.calls.filter(([file]) => file === root)).toHaveLength(1);
    expect(result.agents?.filter((agent) => agent.scope === 'project')).toEqual([
      expect.objectContaining({ name: 'local-agent' }),
    ]);
    expect(warn).toHaveBeenCalledWith(
      expect.any(String),
      expect.objectContaining({ dir: invalid }),
    );
  });

  it('opens a contained target while returning the lexical path of the link', async () => {
    const target = join(root, 'docs', 'real.md');
    const entry = join(project, 'alias.md');
    writeAgent(target, 'linked-project', 'inside marker');
    if (!link(target, entry)) return;
    const open = jest.spyOn(fs, 'open');
    const result = await service.discoverAgents(root);
    expect(result.agents).toContainEqual(
      expect.objectContaining({
        scope: 'project',
        name: 'linked-project',
        prompt: 'inside marker',
        filePath: entry,
      }),
    );
    expect(open).toHaveBeenCalledWith(
      await fs.realpath(target),
      expect.any(Number),
    );
  });

  it('skips an escaping directory before listing it and warns once', async () => {
    const outside = join(temp, 'outside');
    writeAgent(join(outside, 'agent.md'), 'external-dir', 'private');
    if (!link(outside, project, 'dir')) return;
    const readdir = jest.spyOn(fs, 'readdir');
    for (let call = 0; call < 2; call++) {
      const result = await service.discoverAgents(root);
      expect(result.success).toBe(true);
      expect(result.agents?.some((agent) => agent.scope === 'project')).toBe(false);
      expect(result.agents?.some((agent) => agent.scope === 'builtin')).toBe(true);
    }
    expect(readdir.mock.calls).toEqual([[user], [user]]);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn).toHaveBeenCalledWith(
      expect.any(String),
      expect.objectContaining({ dir: project }),
    );
  });

  it('keeps following user dotfile links outside the workspace and home', async () => {
    const target = join(temp, 'dotfiles', 'agent.md');
    const entry = join(user, 'user-link.md');
    mkdirSync(project, { recursive: true });
    writeAgent(target, 'linked-user', 'user marker');
    if (!link(target, entry)) return;
    const result = await service.discoverAgents(root);
    expect(result.agents).toContainEqual(
      expect.objectContaining({
        scope: 'user',
        name: 'linked-user',
        prompt: 'user marker',
        filePath: entry,
      }),
    );
  });

  it('lists only the home directory after workspace realpath fails', async () => {
    writeAgent(join(project, 'project.md'), 'project-agent', 'unavailable');
    const entry = join(user, 'user.md');
    writeAgent(entry, 'user-agent', 'available');
    const resolve = jest.spyOn(fs, 'realpath').mockRejectedValue(
      Object.assign(new Error('permission denied'), { code: 'EACCES' }),
    );
    const readdir = jest.spyOn(fs, 'readdir');
    const result = await service.discoverAgents(root);
    expect(result.success).toBe(true);
    expect(resolve.mock.calls).toEqual([[root]]);
    expect(readdir.mock.calls).toEqual([[user]]);
    expect(result.agents?.filter((agent) => agent.scope !== 'builtin')).toEqual([
      expect.objectContaining({
        scope: 'user',
        name: 'user-agent',
        filePath: entry,
      }),
    ]);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn).toHaveBeenCalledWith(
      expect.any(String),
      expect.objectContaining({ dir: root }),
    );
  });
});
