import type { KnowledgeStore } from '../store/knowledge.store';
import { StoreKnowledgeProjectBinding } from './store-project-binding';

describe('StoreKnowledgeProjectBinding', () => {
  function setup(enabled: Record<string, string>) {
    const enabledBinding = jest.fn((key: string) =>
      enabled[key]
        ? { baseId: enabled[key], disclosureAckAt: 1, decisionBranch: null }
        : null,
    );
    return new StoreKnowledgeProjectBinding({
      enabledBinding,
    } as unknown as KnowledgeStore);
  }

  it.each([
    ['the workspace first', 'root', 's1', 'by-root'],
    ['the session without a workspace', null, 's1', 'by-session'],
    ['the global scope without either', null, null, 'by-global'],
    ['nothing for a project with no enabled base', 'other', 's1', null],
  ])('answers %s', async (_label, workspaceRoot, sessionId, expected) => {
    const binding = setup({
      root: 'by-root',
      'session:s1': 'by-session',
      global: 'by-global',
    });
    expect(await binding.enabledBaseId({ workspaceRoot, sessionId })).toBe(
      expected,
    );
  });
});
