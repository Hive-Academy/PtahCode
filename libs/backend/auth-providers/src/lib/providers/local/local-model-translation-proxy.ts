/**
 * Local Model Translation Proxy
 *
 * Translation proxy for local OpenAI-compatible model servers (LM Studio).
 * LM Studio exposes /v1/chat/completions and /v1/models endpoints with
 * no authentication.
 *
 * Architecture:
 * - `LocalModelTranslationProxy` is the base class (NOT @injectable)
 *   containing all shared logic for local OpenAI-compat providers.
 * - `LmStudioTranslationProxy` is the thin @injectable subclass.
 *
 * Note: Ollama no longer uses this proxy. Ollama v0.14.0+
 * speaks Anthropic Messages API natively — see OllamaModelDiscoveryService.
 *
 * All HTTP server logic, request/response translation, retry, and streaming
 * are handled by the base class in openai-translation/translation-proxy-base.ts.
 */

import * as http from 'http';
import * as https from 'https';
import { injectable, inject } from 'tsyringe';
import { Logger, ConfigManager, TOKENS } from '@ptah-extension/vscode-core';
import { TranslationProxyBase } from '../../translation';
import { SdkError } from '@ptah-extension/agent-sdk';
import { getAnthropicProvider } from '@ptah-extension/shared';
import {
  ModelListError,
  classifyModelListFailure,
} from '../../model-list-error';

/**
 * The model rows of a `/v1/models` body (`data`, or `models`), or `null` when
 * the body is not JSON, holds no such array, or holds a non-empty array with
 * no valid row. Rows without a string `id` are dropped; `[]` is an empty list.
 */
function parseLocalModelRows(body: string): Array<{ id: string }> | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(body);
  } catch {
    // degradation-audit: reported - the caller throws bad-response for null.
    return null;
  }
  if (!parsed || typeof parsed !== 'object') return null;
  const record = parsed as { data?: unknown; models?: unknown };
  const rows = record.data ?? record.models;
  if (!Array.isArray(rows)) return null;
  const valid = rows.filter(
    (row): row is { id: string } =>
      !!row &&
      typeof row === 'object' &&
      typeof (row as { id?: unknown }).id === 'string' &&
      (row as { id: string }).id.length > 0,
  );
  return rows.length > 0 && valid.length === 0 ? null : valid;
}

/**
 * Base translation proxy for local OpenAI-compatible model servers.
 *
 * Handles endpoint resolution (custom URL from settings or provider default),
 * minimal headers (no auth), and dynamic model listing from the local server.
 *
 * NOT decorated with @injectable() -- the concrete subclass
 * (LmStudioTranslationProxy) handles DI registration.
 */
export class LocalModelTranslationProxy extends TranslationProxyBase {
  constructor(
    logger: Logger,
    private readonly configManager: ConfigManager,
    private readonly providerId: string,
  ) {
    super(logger, {
      name: 'LMStudio',
      modelPrefix: '',
      completionsPath: '/chat/completions',
      hardenToolCallStreaming: true,
    });
  }

  /**
   * Get the upstream API endpoint URL.
   * Checks for user-configured custom URL first, falls back to provider entry default.
   */
  protected async getApiEndpoint(): Promise<string> {
    const customUrl = this.configManager.get<string>(
      `provider.${this.providerId}.baseUrl`,
    );
    if (customUrl?.trim()) {
      return customUrl.trim();
    }

    const provider = getAnthropicProvider(this.providerId);
    if (!provider?.baseUrl) {
      throw new SdkError(
        `No base URL configured for provider '${this.providerId}'`,
      );
    }
    return provider.baseUrl;
  }

  /**
   * The other DYNAMIC case: the id arrives as a constructor argument
   * (`'lm-studio'` for {@link LmStudioTranslationProxy}) and is already the
   * registry id, so the quota gate keys on the string
   * `ProviderAuthResolver` resolves rather than on the `'LMStudio'` log label.
   */
  protected getProviderId(): string {
    return this.providerId;
  }

  /**
   * Local providers require no authentication headers.
   * Return minimal headers for OpenAI-compatible API.
   */
  protected async getHeaders(): Promise<Record<string, string>> {
    return {
      'Content-Type': 'application/json',
    };
  }

  /**
   * Local providers have no auth to refresh.
   * Always returns false (no recovery possible for 401).
   */
  protected async onAuthFailure(): Promise<boolean> {
    return false;
  }

  /**
   * Fetch available models from the local server's /v1/models endpoint.
   * Used as a DynamicModelFetcher registered with ProviderModelsService.
   * Also serves as a health check -- if this succeeds, the server is running.
   *
   * A failure throws a `ModelListError`, never `[]`, so a stopped server is
   * not reported as "returned no models": a refused or unreachable server ->
   * `network`, no answer in 5 s -> `timeout`, a non-2xx status -> `http-error`
   * (401/403 -> `auth-rejected`), a body that is not a model list ->
   * `bad-response`. Only a server that answers with no models gives `[]`.
   */
  async listModels(): Promise<
    Array<{
      id: string;
      name: string;
      description: string;
      contextLength: number;
      supportsToolUse: boolean;
    }>
  > {
    const endpoint = await this.getApiEndpoint();
    const modelsUrl = new URL('/v1/models', endpoint.replace(/\/v1\/?$/, ''));

    try {
      const response = await new Promise<string>((resolve, reject) => {
        const requestFn =
          modelsUrl.protocol === 'https:' ? https.request : http.request;
        const req = requestFn(
          modelsUrl,
          { method: 'GET', timeout: 5000 },
          (res) => {
            const chunks: Buffer[] = [];
            res.on('data', (c: Buffer) => chunks.push(c));
            res.on('end', () => {
              if (
                res.statusCode &&
                res.statusCode >= 200 &&
                res.statusCode < 300
              ) {
                resolve(Buffer.concat(chunks).toString('utf8'));
              } else {
                const status = res.statusCode ?? 0;
                reject(
                  new ModelListError(
                    status === 401 || status === 403
                      ? 'auth-rejected'
                      : 'http-error',
                  ),
                );
              }
            });
          },
        );
        req.on('error', reject);
        req.on('timeout', () => {
          req.destroy();
          reject(
            Object.assign(new Error('/v1/models request timed out'), {
              code: 'ETIMEDOUT',
            }),
          );
        });
        req.end();
      });

      const models = parseLocalModelRows(response);
      if (models === null) throw new ModelListError('bad-response');

      return models.map((m) => ({
        id: m.id,
        name: this.formatModelName(m.id),
        description: '',
        contextLength: 4096,
        supportsToolUse: false,
      }));
    } catch (error) {
      // degradation-audit: reported - logged at warn and rethrown as a classified ModelListError.
      this.logger.warn(
        `[${this.config.name}Proxy] Failed to list models: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
      throw new ModelListError(classifyModelListFailure(error));
    }
  }

  /** Convert model ID slug to display name */
  private formatModelName(id: string): string {
    return id
      .replace(/:/g, ' ')
      .replace(/-/g, ' ')
      .replace(/\b\w/g, (c) => c.toUpperCase());
  }
}

/**
 * LM Studio translation proxy.
 * Thin injectable subclass that passes 'lm-studio' as the provider ID.
 */
@injectable()
export class LmStudioTranslationProxy extends LocalModelTranslationProxy {
  constructor(
    @inject(TOKENS.LOGGER) logger: Logger,
    @inject(TOKENS.CONFIG_MANAGER) configManager: ConfigManager,
  ) {
    super(logger, configManager, 'lm-studio');
  }
}
