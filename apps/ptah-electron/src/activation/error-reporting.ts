import {
  ERROR_REPORTING_SETTING_KEY,
  type IDisposable,
  type PtahFileSettingsManager,
} from '@ptah-extension/platform-core';
import type {
  SentryInitOptions,
  SentryService,
} from '@ptah-extension/vscode-core';

/**
 * File-based setting that gates error reporting (#1695). Registered in
 * `FILE_BASED_SETTINGS_KEYS` (platform-core) and described in
 * `ADVANCED_SETTINGS` (shared), so the Settings Privacy toggle reads and
 * writes it through `settings:get` / `settings:set`.
 */
export { ERROR_REPORTING_SETTING_KEY };

/** The Sentry slice this wiring needs; the real SentryService satisfies it. */
export type ErrorReportingSentry = Pick<
  SentryService,
  'initialize' | 'isInitialized' | 'shutdown'
>;

export interface ErrorReportingOptions {
  /**
   * Build-time DSN (`__SENTRY_DSN__`). Empty in development builds, where
   * Sentry never starts whatever the setting says.
   */
  readonly dsn: string;
  readonly environment: string;
  readonly release: string;
  readonly platform: string;
  /** Current value of the opt-in setting. */
  readonly readEnabled: () => boolean;
  /** Subscribe to changes of the opt-in setting. */
  readonly onDidChangeEnabled: (listener: () => void) => IDisposable;
  readonly sentry: ErrorReportingSentry;
  /** Where a failed Sentry start or stop is reported; never rethrown. */
  readonly onError?: (error: Error) => void;
}

/**
 * Gate Sentry on the user's opt-in (#1695).
 *
 * Applies the stored value once, then on every change: on initializes the
 * client; off closes it, so nothing more is sent without a restart. A failed
 * start or stop is reported and swallowed: error reporting must never fail
 * the boot or the settings write that toggled it.
 *
 * Returns the subscription handle; dispose it to stop reacting.
 */
export function wireErrorReporting(
  options: ErrorReportingOptions,
): IDisposable {
  const report = (error: unknown): void => {
    options.onError?.(
      error instanceof Error ? error : new Error(String(error)),
    );
  };
  const isEnabled = (): boolean => {
    try {
      return options.readEnabled();
    } catch (error: unknown) {
      // degradation-audit: reported - an unreadable setting counts as off, the
      // more private choice; it must not fail boot or the settings write.
      report(error);
      return false;
    }
  };
  const apply = (): void => {
    if (isEnabled()) {
      if (!options.dsn) return;
      const initOptions: SentryInitOptions = {
        dsn: options.dsn,
        environment: options.environment,
        release: options.release,
        platform: options.platform,
        extensionVersion: options.release,
      };
      try {
        options.sentry.initialize(initOptions);
      } catch (error: unknown) {
        // degradation-audit: reported - onError logs it; a broken Sentry must
        // not fail boot or the settings write that toggled it.
        report(error);
      }
      return;
    }
    if (!options.sentry.isInitialized()) return;
    void options.sentry.shutdown().catch(report);
  };
  apply();
  return options.onDidChangeEnabled(apply);
}

/**
 * Wire {@link wireErrorReporting} to the settings file itself.
 *
 * Consent is the value committed to the file, and only the literal `true`
 * counts: a missing, malformed or unreadable file means off. The settings
 * manager reports every write and every reload, including an edit of the
 * file by another process and a file that was removed or became invalid, so
 * a revoke from anywhere stops reporting without a restart.
 */
export function wireErrorReportingToSettingsFile(
  files: Pick<PtahFileSettingsManager, 'readStored' | 'watchAll'>,
  options: Omit<ErrorReportingOptions, 'readEnabled' | 'onDidChangeEnabled'>,
): IDisposable {
  return wireErrorReporting({
    ...options,
    readEnabled: () => files.readStored(ERROR_REPORTING_SETTING_KEY) === true,
    onDidChangeEnabled: (listener) =>
      files.watchAll((changedKeys) => {
        if (
          changedKeys.length === 0 ||
          changedKeys.includes(ERROR_REPORTING_SETTING_KEY)
        ) {
          listener();
        }
      }),
  });
}
