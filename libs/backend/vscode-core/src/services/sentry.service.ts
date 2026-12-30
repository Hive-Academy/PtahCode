import { createHash } from 'crypto';
import { injectable, inject } from 'tsyringe';
import type { Logger } from '../logging/logger';
import { TOKENS } from '../di/tokens';

export interface SentryInitOptions {
  dsn: string;
  environment: string;
  release: string;
  platform: string;
  extensionVersion: string;
  tracesSampleRate?: number;
}

export interface SentryErrorContext {
  errorSource: string;
  workspaceHash?: string;
  activeProvider?: string;
  extra?: Record<string, unknown>;
}

/**
 * Local, inert error-context service. Errors stay in the local log: the
 * callers log them through the injected `Logger`, so nothing here logs,
 * stores, schedules or sends anything. This class only keeps the
 * `TOKENS.SENTRY_SERVICE` injection point stable until a later cleanup
 * renames or removes it.
 */
@injectable()
export class SentryService {
  constructor(@inject(TOKENS.LOGGER) _logger: Logger) {
    // The logger stays injected so the constructor signature, and every DI
    // registration and spec that builds this class, keep working unchanged.
  }

  /** Does nothing; {@link isInitialized} stays `false`. */
  initialize(_options: SentryInitOptions): void {
    return;
  }

  /** Runs `fn` and returns its result unchanged. */
  startSpan<T>(
    _name: string,
    _attributes: Record<string, string | number | boolean>,
    fn: () => T,
  ): T {
    return fn();
  }

  /** Does nothing. Callers log the error themselves. */
  captureException(_error: Error, _context?: SentryErrorContext): void {
    return;
  }

  /** Does nothing. */
  captureMessage(
    _message: string,
    _level: 'info' | 'warning' | 'error' = 'info',
  ): void {
    return;
  }

  /** Does nothing. */
  addBreadcrumb(
    _category: string,
    _message: string,
    _data?: Record<string, unknown>,
  ): void {
    return;
  }

  /** Resolves immediately. */
  async flush(_timeoutMs = 2000): Promise<void> {
    return;
  }

  /** Resolves immediately. */
  async shutdown(_timeoutMs = 2000): Promise<void> {
    return;
  }

  /** Always `false`: this class has nothing to initialize. */
  isInitialized(): boolean {
    return false;
  }

  /** Short, stable, non-reversible tag for a workspace path. */
  static hashWorkspacePath(workspacePath: string): string {
    return createHash('sha1').update(workspacePath).digest('hex').slice(0, 8);
  }
}
