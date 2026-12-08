import 'reflect-metadata';
import { container as rootContainer } from 'tsyringe';
import { TOKENS } from '@ptah-extension/vscode-core';
import { MESSAGE_TYPES } from '@ptah-extension/shared';
import { UsageLedgerChangeNotifier, USAGE_LEDGER_PUSH_WINDOW_MS } from './usage-ledger-change-notifier';

function fixture(broadcastMessage = jest.fn(async () => undefined)) {
  const container = rootContainer.createChildContainer();
  container.register(TOKENS.WEBVIEW_MANAGER, { useValue: { broadcastMessage } });
  const logger = { debug: jest.fn() };
  return { broadcastMessage, logger, notifier: new UsageLedgerChangeNotifier(container, logger) };
}

describe('UsageLedgerChangeNotifier', () => {
  beforeEach(() => jest.useFakeTimers());
  afterEach(() => jest.useRealTimers());

  it('pushes the first change at once', () => {
    const { broadcastMessage, notifier } = fixture();
    notifier.notifyLedgerChanged('import');
    expect(broadcastMessage).toHaveBeenCalledWith(MESSAGE_TYPES.USAGE_LEDGER_CHANGED, { reason: 'import' });
  });

  it('folds a burst inside the window into one trailing push', () => {
    const { broadcastMessage, notifier } = fixture();
    notifier.notifyLedgerChanged('import');
    notifier.notifyLedgerChanged('import');
    notifier.notifyLedgerChanged('codex-warm');
    expect(broadcastMessage).toHaveBeenCalledTimes(1);
    jest.advanceTimersByTime(USAGE_LEDGER_PUSH_WINDOW_MS - 1);
    expect(broadcastMessage).toHaveBeenCalledTimes(1);
    jest.advanceTimersByTime(1);
    expect(broadcastMessage).toHaveBeenCalledTimes(2);
    expect(broadcastMessage).toHaveBeenLastCalledWith(MESSAGE_TYPES.USAGE_LEDGER_CHANGED, { reason: 'codex-warm' });
    // No further change: the next window closes without a push.
    jest.advanceTimersByTime(USAGE_LEDGER_PUSH_WINDOW_MS * 3);
    expect(broadcastMessage).toHaveBeenCalledTimes(2);
  });

  it('pushes at once again after a quiet window', () => {
    const { broadcastMessage, notifier } = fixture();
    notifier.notifyLedgerChanged('import');
    jest.advanceTimersByTime(USAGE_LEDGER_PUSH_WINDOW_MS);
    notifier.notifyLedgerChanged('import');
    expect(broadcastMessage).toHaveBeenCalledTimes(2);
  });

  it('drops a pending push on dispose', () => {
    const { broadcastMessage, notifier } = fixture();
    notifier.notifyLedgerChanged('import');
    notifier.notifyLedgerChanged('import');
    notifier.dispose();
    jest.advanceTimersByTime(USAGE_LEDGER_PUSH_WINDOW_MS);
    notifier.notifyLedgerChanged('import');
    expect(broadcastMessage).toHaveBeenCalledTimes(1);
  });

  it('logs a failed push at debug and keeps working', async () => {
    const broadcastMessage = jest.fn(async () => { throw new Error('window gone'); });
    const { logger, notifier } = fixture(broadcastMessage);
    notifier.notifyLedgerChanged('import');
    await Promise.resolve();
    await Promise.resolve();
    expect(logger.debug).toHaveBeenCalledWith(expect.stringContaining('push failed'), { error: 'window gone' });
  });

  it('does nothing while no webview manager is bound', () => {
    const notifier = new UsageLedgerChangeNotifier(rootContainer.createChildContainer(), { debug: jest.fn() });
    expect(() => notifier.notifyLedgerChanged('import')).not.toThrow();
  });
});
