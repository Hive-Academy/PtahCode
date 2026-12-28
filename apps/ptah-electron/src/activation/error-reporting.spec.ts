import type { IDisposable } from '@ptah-extension/platform-core';
import type { SentryInitOptions } from '@ptah-extension/vscode-core';
import {
  ERROR_REPORTING_SETTING_KEY,
  wireErrorReporting,
  type ErrorReportingOptions,
  type ErrorReportingSentry,
} from './error-reporting';

class FakeSentry implements ErrorReportingSentry {
  initialized = false;
  readonly initialize = jest.fn((options: SentryInitOptions) => {
    this.initialized = true;
    this.initCalls.push(options);
  });
  readonly initCalls: SentryInitOptions[] = [];
  readonly shutdown = jest.fn(async () => {
    this.initialized = false;
  });
  readonly isInitialized = jest.fn(() => this.initialized);
}

/** A hand-fired event source that records its listeners, like IEvent. */
function makeSource() {
  const listeners = new Set<() => void>();
  return {
    subscribe: (listener: () => void): IDisposable => {
      listeners.add(listener);
      return { dispose: () => listeners.delete(listener) };
    },
    fire: (): void => listeners.forEach((listener) => listener()),
    listenerCount: (): number => listeners.size,
  };
}

const DSN = 'https://public@example.ingest.sentry.io/1';

describe('wireErrorReporting', () => {
  let enabled: boolean;
  let sentry: FakeSentry;
  let source: ReturnType<typeof makeSource>;
  let errors: Error[];

  beforeEach(() => {
    enabled = false;
    sentry = new FakeSentry();
    source = makeSource();
    errors = [];
  });

  const wire = (overrides: Partial<ErrorReportingOptions> = {}): IDisposable =>
    wireErrorReporting({
      dsn: DSN,
      environment: 'production',
      release: '2.1.0',
      platform: 'electron',
      readEnabled: () => enabled,
      onDidChangeEnabled: source.subscribe,
      sentry,
      onError: (error) => errors.push(error),
      ...overrides,
    });

  it('names the file-based setting the host reads', () => {
    expect(ERROR_REPORTING_SETTING_KEY).toBe('sentry.enabled');
  });

  it('initializes nothing while the setting is off (the default)', () => {
    wire();
    expect(sentry.initialize).not.toHaveBeenCalled();
    source.fire();
    expect(sentry.initialize).not.toHaveBeenCalled();
  });

  it('initializes with the build DSN and host identity when the user opts in', () => {
    wire();
    enabled = true;
    source.fire();
    expect(sentry.initialize).toHaveBeenCalledTimes(1);
    expect(sentry.initCalls[0]).toEqual({
      dsn: DSN,
      environment: 'production',
      release: '2.1.0',
      platform: 'electron',
      extensionVersion: '2.1.0',
    });
  });

  it('starts immediately when the stored setting is already on', () => {
    enabled = true;
    wire();
    expect(sentry.initialize).toHaveBeenCalledTimes(1);
  });

  it('closes the client when the user turns it off, so nothing more is sent', async () => {
    enabled = true;
    wire();
    expect(sentry.initialized).toBe(true);
    enabled = false;
    source.fire();
    expect(sentry.shutdown).toHaveBeenCalledTimes(1);
    await Promise.resolve();
    expect(sentry.initialized).toBe(false);
  });

  it('initializes again after a re-enable', async () => {
    enabled = true;
    wire();
    enabled = false;
    source.fire();
    await Promise.resolve();
    enabled = true;
    source.fire();
    expect(sentry.initialize).toHaveBeenCalledTimes(2);
    expect(sentry.initialized).toBe(true);
  });

  it('never initializes without a DSN (development builds)', () => {
    enabled = true;
    wire({ dsn: '' });
    expect(sentry.initialize).not.toHaveBeenCalled();
    source.fire();
    expect(sentry.initialize).not.toHaveBeenCalled();
  });

  it('reports a failed start instead of throwing out of the setting change', () => {
    sentry.initialize.mockImplementationOnce(() => {
      throw new Error('sdk exploded');
    });
    wire();
    enabled = true;
    expect(() => source.fire()).not.toThrow();
    expect(errors.map((error) => error.message)).toEqual(['sdk exploded']);
  });

  it('reports a failed stop instead of leaving an unhandled rejection', async () => {
    sentry.shutdown.mockRejectedValueOnce(new Error('close timed out'));
    enabled = true;
    wire();
    enabled = false;
    source.fire();
    await Promise.resolve();
    await Promise.resolve();
    expect(errors.map((error) => error.message)).toEqual(['close timed out']);
  });

  it('treats an unreadable setting as off and reports it', () => {
    wire({
      readEnabled: () => {
        throw new Error('settings store not ready');
      },
    });
    expect(sentry.initialize).not.toHaveBeenCalled();
    expect(errors.map((e) => e.message)).toEqual(['settings store not ready']);
  });

  it('stops reacting to the setting once disposed', () => {
    const subscription = wire();
    subscription.dispose();
    enabled = true;
    source.fire();
    expect(sentry.initialize).not.toHaveBeenCalled();
    expect(source.listenerCount()).toBe(0);
  });
});
