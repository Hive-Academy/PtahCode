import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join, relative } from 'node:path';
import { resolveCustomAcpCommand } from './custom-acp-composition';

describe('custom ACP agent command lookup', () => {
  const previousPath = process.env['PATH'];
  const name = process.platform === 'win32' ? 'my-agent.cmd' : 'my-agent';
  let dir: string;
  let agent: string;

  beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), 'ptah-custom-acp-'));
    agent = join(dir, name);
    writeFileSync(agent, '');
    chmodSync(agent, 0o755);
    writeFileSync(join(dir, 'notes.txt'), '', { mode: 0o644 });
    process.env['PATH'] = [dir, previousPath].join(delimiter);
  });
  afterAll(() => {
    if (previousPath === undefined) delete process.env['PATH'];
    else process.env['PATH'] = previousPath;
    rmSync(dir, { recursive: true, force: true });
  });

  it('finds a bare name on PATH and accepts an absolute executable', async () => {
    expect(await resolveCustomAcpCommand(name)).toBe(agent);
    expect(await resolveCustomAcpCommand(agent)).toBe(agent);
  });

  it('refuses a missing, a non-executable and a relative command', async () => {
    expect(await resolveCustomAcpCommand('ptah-no-such-agent')).toBeUndefined();
    expect(await resolveCustomAcpCommand(join(dir, 'gone'))).toBeUndefined();
    expect(
      await resolveCustomAcpCommand(join(dir, 'notes.txt')),
    ).toBeUndefined();
    expect(
      await resolveCustomAcpCommand(`./${relative(process.cwd(), agent)}`),
    ).toBeUndefined();
  });

  it('never reads a command as shell text', async () => {
    expect(await resolveCustomAcpCommand(`${name} --acp`)).toBeUndefined();
  });
});
