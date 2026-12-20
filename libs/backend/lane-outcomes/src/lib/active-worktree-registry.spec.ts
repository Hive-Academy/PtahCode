import { ActiveWorktreeRegistry } from './active-worktree-registry';

describe('ActiveWorktreeRegistry', () => {
  it('marks both live runs through the last snapshot, independently of completion order', () => {
    const registry = new ActiveWorktreeRegistry();
    const first = registry.register('/repo', 'one', 'implement');
    expect(registry.register('/repo', 'one', 'implement')).toBe(first);
    expect(first.overlapped).toBe(false);
    const second = registry.register('/repo/.', 'two', 'tests');
    second.unregister();
    expect(first.overlapped).toBe(true);
    expect(second.overlapped).toBe(true);
    first.unregister();
    expect(registry.register('/repo', 'one', null).overlapped).toBe(false);
  });

  it('leaves a review run unjoined and its own coverage unknown', () => {
    const registry = new ActiveWorktreeRegistry();
    const first = registry.register('/repo', 'one', 'batch');
    for (const kind of ['review', 'document-review', 'visual-review'] as const) {
      expect(registry.register('/repo', kind, kind).overlapped).toBeNull();
    }
    expect(registry.register('/other', 'two', 'implement').overlapped).toBe(false);
    expect(first.overlapped).toBe(false);
  });
});
