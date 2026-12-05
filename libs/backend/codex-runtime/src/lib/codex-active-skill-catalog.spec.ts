import { join, resolve } from 'node:path';
import { realpath } from 'node:fs/promises';
import { CodexActiveSkillCatalog } from './codex-active-skill-catalog';
import type { CodexContext } from './codex-runtime.types';

jest.mock('node:fs/promises', () => ({
  ...jest.requireActual('node:fs/promises'),
  realpath: jest.fn(async (path: string) => path),
}));

// Absolute on every platform (a bare '/workspace' is not absolute on win32).
const root = resolve('/workspace-root');

describe('CodexActiveSkillCatalog', () => {
  beforeEach(() => {
    jest.mocked(realpath).mockImplementation((async (path: string) => path) as never);
  });

  it('lists only enabled names reported by the matching active context', async () => {
    const catalog = new CodexActiveSkillCatalog();
    const first = { listSkillCommands: jest.fn().mockResolvedValue(['first']) } as unknown as CodexContext;
    const second = { listSkillCommands: jest.fn().mockResolvedValue(['second']) } as unknown as CodexContext;
    catalog.register(first, join(root, 'first'));
    catalog.register(second, join(root, 'second'));

    await expect(catalog.list(join(root, 'second'))).resolves.toEqual(['second']);
    expect(first.listSkillCommands).not.toHaveBeenCalled();
    catalog.unregister(second);
    await expect(catalog.list(join(root, 'second'))).resolves.toEqual([]);
  });

  it('matches a symlinked picker root to the context registered at its real path', async () => {
    const real = join(root, 'real');
    const link = join(root, 'link');
    jest.mocked(realpath).mockImplementation((async (path: string) =>
      path === link ? real : path) as never);
    const catalog = new CodexActiveSkillCatalog();
    const context = { listSkillCommands: jest.fn().mockResolvedValue(['skill']) } as unknown as CodexContext;
    catalog.register(context, real);

    await expect(catalog.list(link)).resolves.toEqual(['skill']);
    expect(context.listSkillCommands).toHaveBeenCalledWith(link);
  });

  it('falls back to the given root when it cannot be resolved', async () => {
    jest.mocked(realpath).mockRejectedValue(new Error('ENOENT'));
    const catalog = new CodexActiveSkillCatalog();
    const context = { listSkillCommands: jest.fn().mockResolvedValue(['skill']) } as unknown as CodexContext;
    catalog.register(context, join(root, 'gone'));

    await expect(catalog.list(join(root, 'gone'))).resolves.toEqual(['skill']);
  });
});
