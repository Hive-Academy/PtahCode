import { EventEmitter } from 'node:events';
import { TOKENS } from '@ptah-extension/vscode-core';
import { reportBootFailure } from './boot-trace';
import {
  installMainProcessErrorGuard,
  installMainProcessErrorGuardFrom,
  type GuardServiceSource,
} from './main-process-error-guard';

jest.mock('./boot-trace', () => ({
  ...jest.requireActual('./boot-trace'),
  reportBootFailure: jest.fn(),
}));

beforeEach(() => {
  jest.mocked(reportBootFailure).mockClear();
});

describe('installMainProcessErrorGuardFrom', () => {
  it('installs the guard from a container with Logger', () => {
    const events = new EventEmitter();
    const logger = { error: jest.fn() };
    const resolved: symbol[] = [];
    const container: GuardServiceSource = {
      isRegistered: () => true,
      resolve<T>(token: symbol): T {
        resolved.push(token);
        if (token !== TOKENS.LOGGER) throw new Error('unexpected token');
        return logger as T;
      },
    };
    const dispose = installMainProcessErrorGuardFrom(container, events);
    events.emit('uncaughtException', new Error('late'));
    expect(logger.error).toHaveBeenCalledTimes(1);
    expect(resolved).toEqual([TOKENS.LOGGER]);
    dispose?.();
    expect(events.listenerCount('uncaughtException')).toBe(0);
    expect(events.listenerCount('unhandledRejection')).toBe(0);
  });

  it('reports and returns null without a container', () => {
    const events = new EventEmitter();
    expect(installMainProcessErrorGuardFrom(null, events)).toBeNull();
    expect(events.listenerCount('uncaughtException')).toBe(0);
  });

  it('installs logging when only Logger is registered', () => {
    const events = new EventEmitter();
    const logger = { error: jest.fn() };
    const container: GuardServiceSource = {
      isRegistered: (token) => token === TOKENS.LOGGER,
      resolve<T>(token: symbol): T {
        if (token !== TOKENS.LOGGER) throw new Error('unexpected token');
        return logger as T;
      },
    };
    const dispose = installMainProcessErrorGuardFrom(container, events);
    expect(dispose).not.toBeNull();
    events.emit('uncaughtException', new Error('late'));
    expect(logger.error).toHaveBeenCalledTimes(1);
    dispose?.();
  });

  it('does not install without Logger', () => {
    const events = new EventEmitter();
    const container: GuardServiceSource = {
      isRegistered: () => false,
      resolve<T>(): T {
        throw new Error('unexpected resolve');
      },
    };
    expect(installMainProcessErrorGuardFrom(container, events)).toBeNull();
    expect(reportBootFailure).toHaveBeenCalledWith(
      'Post-boot error guard not installed',
      expect.any(Error),
    );
    expect(events.listenerCount('uncaughtException')).toBe(0);
  });

  it('never throws when resolving a service throws', () => {
    const events = new EventEmitter();
    const container: GuardServiceSource = {
      isRegistered: () => true,
      resolve<T>(): T {
        throw new Error('resolve failed');
      },
    };
    expect(() =>
      installMainProcessErrorGuardFrom(container, events),
    ).not.toThrow();
    expect(events.listenerCount('uncaughtException')).toBe(0);
  });
});

describe('installMainProcessErrorGuard', () => {
  it('logs a rejection once', () => {
    const events = new EventEmitter();
    const logger = { error: jest.fn() };
    const dispose = installMainProcessErrorGuard(logger, events);
    events.emit('unhandledRejection', 'late rejection');
    expect(logger.error).toHaveBeenCalledTimes(1);
    expect(logger.error).toHaveBeenCalledWith(
      '[Ptah Electron] unhandledRejection after boot',
      expect.any(Error),
    );
    expect(logger.error.mock.calls[0]?.[1]).toEqual(
      new Error('late rejection'),
    );
    expect(reportBootFailure).not.toHaveBeenCalled();
    dispose();
  });

  it('logs each post-boot event once without exiting, then disposes', () => {
    const events = new EventEmitter();
    const logger = { error: jest.fn() };
    const dispose = installMainProcessErrorGuard(logger, events);
    const destroyed = new TypeError('Object has been destroyed');
    events.emit('uncaughtException', destroyed);
    events.emit('unhandledRejection', 'late rejection');
    expect(logger.error).toHaveBeenNthCalledWith(
      1,
      '[Ptah Electron] uncaughtException after boot',
      destroyed,
    );
    expect(logger.error.mock.calls[1]?.[1]).toBeInstanceOf(Error);
    expect(logger.error).toHaveBeenCalledTimes(2);
    expect(reportBootFailure).not.toHaveBeenCalled();
    dispose();
    expect(events.listenerCount('uncaughtException')).toBe(0);
    expect(events.listenerCount('unhandledRejection')).toBe(0);
    events.emit('unhandledRejection', 'after dispose');
    expect(logger.error).toHaveBeenCalledTimes(2);
  });

  it('falls back to stderr without throwing when the logger fails', () => {
    const events = new EventEmitter();
    const logError = new Error('log write failed');
    const dispose = installMainProcessErrorGuard(
      {
        error: jest.fn(() => {
          throw logError;
        }),
      },
      events,
    );
    const late = new Error('late');
    expect(() => events.emit('uncaughtException', late)).not.toThrow();
    expect(reportBootFailure).toHaveBeenCalledTimes(2);
    expect(reportBootFailure).toHaveBeenNthCalledWith(
      1,
      'Post-boot error logging failed',
      logError,
    );
    expect(reportBootFailure).toHaveBeenNthCalledWith(
      2,
      'uncaughtException',
      late,
    );
    expect(() =>
      events.emit('unhandledRejection', 'late rejection'),
    ).not.toThrow();
    expect(reportBootFailure).toHaveBeenCalledTimes(4);
    dispose();
  });
});
