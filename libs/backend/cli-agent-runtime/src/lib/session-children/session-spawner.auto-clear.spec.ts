// Load the harness before the spawner so its filesystem mocks apply.
import { makeHarness, PARENT } from './session-spawner.service.spec';
import { CLI_AGENT_RUNTIME_TOKENS } from '../di/tokens';
import { SESSION_CHILD_GRACE_MS } from './session-spawner.service';

const flush = async () => {
  for (let i = 0; i < 5; i++) await Promise.resolve();
};

/**
 * P6 (TASK_2026_2529_f5c5) replaced P5's delivery-time auto-clear trigger:
 * `ptah.agentSessions.autoClearFinished` now closes linked child sessions at
 * task close-out (after PR merge), never on result delivery before review.
 */
describe('delivery-time auto-clear disabled (replaced by task close-out in P6)', () => {
  it('retains a delivered and ended child even when agentSessions.autoClearFinished is true', async () => {
    const config = { 'agentSessions.autoClearFinished': true };
    const h = makeHarness({ config });
    const closeTabs = jest.fn().mockResolvedValue([]);
    h.scope.register(CLI_AGENT_RUNTIME_TOKENS.CHILD_TAB_CLOSER, {
      useValue: { closeTabs },
    });
    const clear = jest.spyOn(h.spawner, 'clearFinishedAndCloseTabs');
    const { childSessionId: id, workspaceRoot } = await h.startChild({
      taskId: 'TASK_2026_1234',
      branch: 'feat/pr-in-review',
    });
    const envelope = {
      childSessionId: id,
      turn: 1,
      text: 'PR opened',
      verdict: 'delivered',
    } as const;
    h.notifier.signalSessionChild.mockResolvedValue({
      delivered: true,
      parentSessionId: PARENT,
      envelope,
    });

    h.turnEnded(id);
    await flush();
    expect(h.registry.get(id)?.lastCompletion).toMatchObject({
      delivered: true,
    });
    expect(clear).not.toHaveBeenCalled();
    expect(closeTabs).not.toHaveBeenCalled();

    h.active.delete(id);
    h.sessionEnd.notifyAll({
      sessionId: id,
      workspaceRoot,
      cause: 'user-stop',
    });
    jest.advanceTimersByTime(SESSION_CHILD_GRACE_MS);
    await flush();

    // Still present until explicit ptah_session_close or task close-out runs.
    expect(h.registry.get(id)?.terminalStatus).toBe('ended');
    expect(clear).not.toHaveBeenCalled();
    expect(closeTabs).not.toHaveBeenCalled();
  });
});
