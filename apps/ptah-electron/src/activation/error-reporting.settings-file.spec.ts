import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import {
  ERROR_REPORTING_SETTING_KEY,
  FILE_BASED_SETTINGS_DEFAULTS,
  PtahFileSettingsManager,
} from '@ptah-extension/platform-core';
import type { SentryInitOptions } from '@ptah-extension/vscode-core';
import {
  wireErrorReportingToSettingsFile,
  type ErrorReportingSentry,
} from './error-reporting';

class FakeSentry implements ErrorReportingSentry {
  initialized = false;
  readonly initialize = jest.fn((_options: SentryInitOptions) => {
    this.initialized = true;
  });
  readonly shutdown = jest.fn(async () => {
    this.initialized = false;
  });
  readonly isInitialized = jest.fn(() => this.initialized);
}

const DSN = 'https://public@example.ingest.sentry.io/1';

describe('wireErrorReportingToSettingsFile (real settings manager)', () => {
  let dir: string;
  let manager: PtahFileSettingsManager;
  let sentry: FakeSentry;

  const wire = () =>
    wireErrorReportingToSettingsFile(manager, {
      dsn: DSN,
      environment: 'production',
      release: '2.1.0',
      platform: 'electron',
      sentry,
    });

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ptah-error-reporting-'));
    manager = new PtahFileSettingsManager(FILE_BASED_SETTINGS_DEFAULTS, dir);
    sentry = new FakeSentry();
  });

  afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('stays off on a fresh install', () => {
    wire();
    expect(sentry.initialize).not.toHaveBeenCalled();
  });

  it('starts when the user turns it on and stops when the user turns it off', async () => {
    wire();
    await manager.set(ERROR_REPORTING_SETTING_KEY, true);
    expect(sentry.initialize).toHaveBeenCalledTimes(1);
    await manager.set(ERROR_REPORTING_SETTING_KEY, false);
    expect(sentry.shutdown).toHaveBeenCalledTimes(1);
  });

  it('counts only the literal true as consent', async () => {
    wire();
    await manager.set(ERROR_REPORTING_SETTING_KEY, 'true');
    await manager.set(ERROR_REPORTING_SETTING_KEY, 1);
    expect(sentry.initialize).not.toHaveBeenCalled();
  });

  it('ignores a change of another key', async () => {
    wire();
    await manager.set('diff.renderSideBySide', true);
    expect(sentry.initialize).not.toHaveBeenCalled();
  });

  it('reads the committed file at startup: a stored true starts, a damaged file stays off', async () => {
    await manager.set(ERROR_REPORTING_SETTING_KEY, true);
    wire();
    expect(sentry.initialize).toHaveBeenCalledTimes(1);

    const damagedDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ptah-er-bad-'));
    try {
      const damaged = new PtahFileSettingsManager(
        FILE_BASED_SETTINGS_DEFAULTS,
        damagedDir,
      );
      fs.writeFileSync(damaged.getFilePath(), '{ not json');
      const other = new FakeSentry();
      wireErrorReportingToSettingsFile(damaged, {
        dsn: DSN,
        environment: 'production',
        release: '2.1.0',
        platform: 'electron',
        sentry: other,
      });
      expect(other.initialize).not.toHaveBeenCalled();
    } finally {
      fs.rmSync(damagedDir, { recursive: true, force: true });
    }
  });

  it('stops reporting when the file is removed or damaged after startup (empty change list)', async () => {
    await manager.set(ERROR_REPORTING_SETTING_KEY, true);
    wire();
    expect(sentry.initialized).toBe(true);
    fs.writeFileSync(manager.getFilePath(), '{ not json');
    // The manager reports a failed reload as an empty list of changed keys.
    (
      manager as unknown as { notifyAllKeysListeners(keys: string[]): void }
    ).notifyAllKeysListeners([]);
    expect(sentry.shutdown).toHaveBeenCalledTimes(1);
  });
});
