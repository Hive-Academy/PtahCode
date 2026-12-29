import { injectable, inject } from 'tsyringe';
import type { Logger } from '../logging/logger';
import { TOKENS } from '../di/tokens';
import {
  ALLOWED_SPAN_NAMES,
  buildRestrictedInitOptions,
  sanitizeEnvelope,
  sanitizeSpanAttributes,
  sanitizeTags,
} from './sentry-event-barrier';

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
 * Removes the global trace propagator, with the same effect as
 * propagation.disable() in API 1.x and without adding a runtime dependency.
 */
function removeTracePropagator(): void {
  const registry = (
    globalThis as unknown as Record<symbol, { propagation?: unknown }>
  )[Symbol.for('opentelemetry.js.api.1')];
  if (registry) delete registry.propagation;
}

@injectable()
export class SentryService {
  private initialized = false;

  constructor(@inject(TOKENS.LOGGER) private readonly logger: Logger) {}

  initialize(options: SentryInitOptions): void {
    if (process.env['NODE_ENV'] === 'test') return;
    if (!options.dsn) return;
    if (this.initialized) return;

    const Sentry = require('@sentry/node') as typeof import('@sentry/node');
    const tracesSampleRate = this.resolveTracesSampleRate(options);
    let client: ReturnType<typeof Sentry.getClient>;
    try {
      Sentry.init({
        ...buildRestrictedInitOptions(Sentry),
        dsn: options.dsn,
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
      client = Sentry.getClient();
      if (!client) throw new Error('Initialization did not create a client');
      client.on('beforeEnvelope', sanitizeEnvelope);
      removeTracePropagator();
      Sentry.getCurrentScope().setPropagationContext(
        new Sentry.Scope().getPropagationContext(),
      );
      this.logger.info('[Sentry] Initialized', {
        environment: options.environment,
        tracesSampleRate,
      });
      this.initialized = true;
    } catch {
      this.initialized = false;
      try {
        removeTracePropagator();
      } catch {
        // Continue disabling the client when the registry cannot be changed.
      }
      try {
        client ??= Sentry.getClient();
        if (client) client.getOptions().enabled = false;
      } catch {
        // Continue closing even when client options are unavailable.
      }
      try {
        // degradation-audit: optional-capability - a failed close leaves
        // reporting off: the service stays uninitialized and sends nothing.
        void Sentry.close(0).catch(() => undefined);
      } catch {
        // Closing may also fail when SDK initialization is incomplete.
      }
      this.logger.warn('[Sentry] Initialization did not complete');
    }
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
    if (
      !this.initialized ||
      process.env['NODE_ENV'] === 'test' ||
      !ALLOWED_SPAN_NAMES.has(name)
    ) {
      return fn();
    }
    const Sentry = require('@sentry/node') as typeof import('@sentry/node');
    const safeAttributes = sanitizeSpanAttributes(attributes);
    const op =
      typeof safeAttributes['op'] === 'string'
        ? safeAttributes['op']
        : 'function';
    return Sentry.startSpan({ name, op, attributes: safeAttributes }, fn);
  }

  captureException(error: Error, context?: SentryErrorContext): void {
    if (!this.initialized) return;

    const Sentry = require('@sentry/node') as typeof import('@sentry/node');
    Sentry.withScope((scope) => {
      if (context) {
        const tags = sanitizeTags({
          errorSource: context.errorSource,
          activeProvider: context.activeProvider,
        });
        for (const [key, value] of Object.entries(tags))
          scope.setTag(key, value);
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
    _category: string,
    _message: string,
    _data?: Record<string, unknown>,
  ): void {
    // Breadcrumb content is not included in error reports.
  }

  async flush(timeoutMs = 2000): Promise<void> {
    if (!this.initialized) return;

    const Sentry = require('@sentry/node') as typeof import('@sentry/node');
    await Sentry.flush(timeoutMs);
  }

  async shutdown(timeoutMs = 2000): Promise<void> {
    if (!this.initialized) return;

    const Sentry = require('@sentry/node') as typeof import('@sentry/node');
    await Sentry.close(timeoutMs);
    this.initialized = false;
  }

  isInitialized(): boolean {
    return this.initialized;
  }

  static hashWorkspacePath(workspacePath: string): string {
    const { createHash } = require('crypto') as typeof import('crypto');
    return createHash('sha1').update(workspacePath).digest('hex').slice(0, 8);
  }
}
