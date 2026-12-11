import { AppShellComponent } from './app-shell.component';

describe('AppShellComponent.openInEditor', () => {
  const createShell = () => {
    const tab: {
      id: string;
      claudeSessionId: string;
      name: string;
      status: 'idle' | 'streaming' | 'resuming';
    } = {
      id: 'tab-1',
      claudeSessionId: 'session-1',
      name: 'Chat',
      status: 'idle',
    };
    let pendingPrompt = false;
    let finishOpen: (() => void) | undefined;
    const opening = new Promise<void>((resolve) => { finishOpen = resolve; });
    const rpc = { call: jest.fn().mockReturnValue(opening) };
    const tabManager = {
      activeTab: jest.fn(() => tab),
      findTabByIdAcrossWorkspaces: jest.fn(() => ({ tab, workspacePath: '/workspace' })),
      forceCloseTab: jest.fn(),
    };
    const permissionHandler = {
      hasPendingPromptForTab: jest.fn(() => pendingPrompt),
    };
    const shell = Object.assign(Object.create(AppShellComponent.prototype), {
      tabManager,
      rpcService: rpc,
      permissionHandler,
    }) as AppShellComponent;
    return {
      shell,
      tab,
      rpc,
      tabManager,
      setPendingPrompt: (pending: boolean) => { pendingPrompt = pending; },
      finishOpen: () => finishOpen?.(),
    };
  };

  it('keeps the original tab when an approval arrives while the panel opens', async () => {
    const h = createShell();
    const result = h.shell.openInEditor();
    expect(h.rpc.call).toHaveBeenCalledTimes(1);

    h.setPendingPrompt(true);
    h.finishOpen();
    await result;

    expect(h.tabManager.forceCloseTab).not.toHaveBeenCalled();
  });

  it('keeps the original tab when streaming starts while the panel opens', async () => {
    const h = createShell();
    const result = h.shell.openInEditor();

    h.tab.status = 'streaming';
    h.finishOpen();
    await result;

    expect(h.tabManager.forceCloseTab).not.toHaveBeenCalled();
  });

  it('closes the unchanged idle tab after the panel opens', async () => {
    const h = createShell();
    const result = h.shell.openInEditor();

    h.finishOpen();
    await result;

    expect(h.tabManager.forceCloseTab).toHaveBeenCalledWith('tab-1');
  });

  it('does not open a panel while an approval is already pending', async () => {
    const h = createShell();
    h.setPendingPrompt(true);
    const warning = jest.spyOn(console, 'warn').mockImplementation(() => undefined);
    try {
      await h.shell.openInEditor();
      expect(h.rpc.call).not.toHaveBeenCalled();
      expect(h.tabManager.forceCloseTab).not.toHaveBeenCalled();
    } finally {
      warning.mockRestore();
    }
  });
});
