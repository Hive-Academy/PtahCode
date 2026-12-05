import { CodexActiveSkillCatalog } from './codex-active-skill-catalog';
import type { CodexContext } from './codex-runtime.types';

describe('CodexActiveSkillCatalog', () => {
  it('lists only enabled names reported by the matching active context', async () => {
    const catalog = new CodexActiveSkillCatalog();
    const first = { listSkillCommands: jest.fn().mockResolvedValue(['first']) } as unknown as CodexContext;
    const second = { listSkillCommands: jest.fn().mockResolvedValue(['second']) } as unknown as CodexContext;
    catalog.register(first, '/workspace/first');
    catalog.register(second, '/workspace/second');

    await expect(catalog.list('/workspace/second')).resolves.toEqual(['second']);
    expect(first.listSkillCommands).not.toHaveBeenCalled();
    catalog.unregister(second);
    await expect(catalog.list('/workspace/second')).resolves.toEqual([]);
  });
});
