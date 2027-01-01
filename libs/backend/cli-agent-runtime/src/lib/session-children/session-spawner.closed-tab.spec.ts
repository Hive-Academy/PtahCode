// Load the harness before the spawner so its filesystem mocks apply.
import { makeHarness } from './session-spawner.service.spec';

const SDK_ID = '77777777-7777-4777-8777-777777777777';

describe('listUiDescriptors after the tab of a child was closed', () => {
  async function idleChild() {
    const h = makeHarness();
    const { childSessionId: id, workspaceRoot } = await h.startChild();
    h.idResolved.notifyAll({
      tabId: id,
      realSessionId: SDK_ID,
      timestamp: 1,
    });
    return { h, id, workspaceRoot };
  }

  const listed = (h: ReturnType<typeof makeHarness>): string[] =>
    h.spawner.listUiDescriptors().map((child) => child.tabId);

  it('does not offer the closed tab again while the end grace runs', async () => {
    const { h, id, workspaceRoot } = await idleChild();
    h.active.add(id);
    expect(listed(h)).toEqual([id]);

    h.active.delete(id);
    h.sessionEnd.notifyAll({
      sessionId: SDK_ID,
      workspaceRoot,
      cause: 'tab-close',
    });

    expect(h.registry.get(id)?.terminalStatus).toBeUndefined();
    expect(listed(h)).toEqual([]);
  });

  it('offers the child again once the user resumed it', async () => {
    const { h, id, workspaceRoot } = await idleChild();
    h.active.delete(id);
    h.sessionEnd.notifyAll({
      sessionId: SDK_ID,
      workspaceRoot,
      cause: 'tab-close',
    });

    h.active.add(id);
    expect(listed(h)).toEqual([id]);
  });

  it('does not offer a child that was stopped after a turn and then closed', async () => {
    const { h, id } = await idleChild();
    h.registry.update(id, { turnsSettled: 1 });
    // A stopped Codex session is gone without a session-end event.
    h.active.delete(id);

    expect(listed(h)).toEqual([]);
  });

  it('does not offer a stopped child whose first turn still has background work', async () => {
    const { h, id } = await idleChild();
    h.active.add(id);
    h.turnEnded(SDK_ID, {
      backgroundTasks: [
        { id: 'task', type: 'shell', status: 'running', description: 'build' },
      ],
    });
    expect(h.registry.get(id)?.turnsSettled).toBe(0);
    // A stopped Codex session is gone without a session-end event.
    h.active.delete(id);

    expect(listed(h)).toEqual([]);
  });

  it('keeps offering a paused child and a child that has not run yet', async () => {
    const { h, id } = await idleChild();
    h.active.delete(id);
    expect(listed(h)).toEqual([id]);

    h.registry.update(id, { turnsSettled: 1, paused: true });
    expect(listed(h)).toEqual([id]);
  });
});
