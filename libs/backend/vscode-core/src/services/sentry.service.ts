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

@injectable()
export class SentryService {
  private initialized = false;
  /**
   * Send gate of the live client. It closes synchronously when reporting is
   * turned off and never reopens: the SDK still flushes and runs its own
   * integrations while it closes, and none of that may leave the machine.
   */
  private gate: { open: boolean } | null = null;

  constructor(@inject(TOKENS.LOGGER) private readonly logger: Logger) {}

  initialize(options: SentryInitOptions): void {
    if (process.env['NODE_ENV'] === 'test') return;
    if (!options.dsn) return;
    if (this.initialized) return;

    const Sentry = require('@sentry/node') as typeof import('@sentry/node');
    const tracesSampleRate = this.resolveTracesSampleRate(options);
    // The gate stays closed until init has returned: a client that was bound
    // before a later setup step threw must never send.
    const gate = { open: false };
    this.gate = gate;
    try {
      Sentry.init({
        dsn: options.dsn,
        // Client reports are sent by the SDK on its own; with the opt-in model
        // only events the user agreed to may leave.
        sendClientReports: false,
        transport: (transportOptions) => {
          const transport = Sentry.makeNodeTransport(transportOptions);
          return {
            ...transport,
            send: (envelope) =>
              gate.open ? transport.send(envelope) : Promise.resolve({}),
          };
        },
        // A closed client stays bound to the console handler until the next
        // init. Its gate keeps off-period log lines out of later reports.
        beforeBreadcrumb: (breadcrumb) => (gate.open ? breadcrumb : null),
        // Console lines are free text and can hold paths or user input.
        integrations: (defaults) =>
          defaults.filter((integration) => integration.name !== 'Console'),
        environment: options.environment,
        release: `ptah-extension@${options.release}`,
        tracesSampleRate,
        initialScope: {
          tags: {
            platform: options.platform,
            extensionVersion: options.extensionVersion,
          },
        },
      });
    } catch (error: unknown) {
      gate.open = false;
      this.gate = null;
      throw error;
    }
    gate.open = true;
    this.initialized = true;
    this.logger.info('[Sentry] Initialized', {
      environment: options.environment,
      tracesSampleRate,
    });
  }

  private resolveTracesSampleRate(options: SentryInitOptions): number {
    if (
      typeof options.tracesSampleRate === 'number' &&
      Number.isFinite(options.tracesSampleRate)
    ) {
      return options.tracesSampleRate;
    }
    const envValue = parseFloat(process.env['SENTRY_TRACES_SAMPLE_RATE'] ?? '');
    if (Number.isFinite(envValue)) {
      return envValue;
    }
    return options.environment === 'development' ? 1.0 : 0.1;
  }

  startSpan<T>(
    name: string,
    attributes: Record<string, string | number | boolean>,
    fn: () => T,
  ): T {
    if (!this.initialized || process.env['NODE_ENV'] === 'test') {
      return fn();
    }
    const Sentry = require('@sentry/node') as typeof import('@sentry/node');
    const op =
      typeof attributes['op'] === 'string' ? attributes['op'] : 'function';
    return Sentry.startSpan({ name, op, attributes }, fn);
  }

  captureException(error: Error, context?: SentryErrorContext): void {
    if (!this.initialized) return;

    const Sentry = require('@sentry/node') as typeof import('@sentry/node');
    Sentry.withScope((scope) => {
      if (context) {
        scope.setTag('errorSource', context.errorSource);
        if (context.workspaceHash) {
          scope.setTag('workspaceHash', context.workspaceHash);
        }
        if (context.activeProvider) {
          scope.setTag('activeProvider', context.activeProvider);
        }
        if (context.extra) {
          scope.setExtras(context.extra);
        }
      }
      Sentry.captureException(error);
    });
  }

  captureMessage(
    message: string,
    level: 'info' | 'warning' | 'error' = 'info',
  ): void {
    if (!this.initialized) return;

    const Sentry = require('@sentry/node') as typeof import('@sentry/node');
    Sentry.captureMessage(message, level);
  }

  addBreadcrumb(
    category: string,
    message: string,
    data?: Record<string, unknown>,
  ): void {
    if (!this.initialized) return;

    const Sentry = require('@sentry/node') as typeof import('@sentry/node');
    Sentry.addBreadcrumb({ category, message, data });
  }

  async flush(timeoutMs = 2000): Promise<void> {
    if (!this.initialized) return;

    const Sentry = require('@sentry/node') as typeof import('@sentry/node');
    await Sentry.flush(timeoutMs);
  }

  async shutdown(timeoutMs = 2000): Promise<void> {
    if (!this.initialized) return;

    // Cleared before the close settles: a re-enable while the flush is in
    // flight must be able to initialize a new client, and the late close of
    // the old one must not clear the new client's state.
    this.initialized = false;
    if (this.gate) {
      this.gate.open = false;
      this.gate = null;
    }
    const Sentry = require('@sentry/node') as typeof import('@sentry/node');
    await Sentry.close(timeoutMs);
  }

  isInitialized(): boolean {
    return this.initialized;
  }

  static hashWorkspacePath(workspacePath: string): string {
    const { createHash } = require('crypto') as typeof import('crypto');
    return createHash('sha1').update(workspacePath).digest('hex').slice(0, 8);
  }
}
