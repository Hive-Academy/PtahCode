/**
 * Auth Secrets Service
 *
 * Manages SDK authentication credentials using VS Code's SecretStorage.
 * SecretStorage provides encrypted, secure storage for sensitive data.
 *
 * @packageDocumentation
 */

import { createHash } from 'node:crypto';
import { injectable, inject } from 'tsyringe';
import type * as vscode from 'vscode';
import { UNSLOTH_PROVIDER_ENTRY } from '@ptah-extension/shared';
import type { ConfigManager } from '../config/config-manager';
import { Logger } from '../logging';
import { TOKENS } from '../di/tokens';

/** The provider whose saved key goes only to the address it was saved for. */
const BOUND = UNSLOTH_PROVIDER_ENTRY;

/**
 * Slot of the binding: a digest of the address and the key. It is not under
 * `ptah.auth.`, so a write to it does not restart the SDK auth.
 */
const BINDING_SLOT = `ptah.providerKeyAddress.${BOUND.id}`;

/** The binding of `key` to `address`, whose `/v1` suffix does not matter. */
function keyBinding(address: string, key: string): string {
  const base = address.trim().replace(/\/+$/, '').replace(/\/v1$/, '');
  return createHash('sha256')
    .update(JSON.stringify([base, key]))
    .digest('hex');
}

/**
 * Auth credential types supported by this service
 */
export type AuthCredentialType = 'apiKey';

/**
 * Interface for auth secrets management
 */
export interface IAuthSecretsService {
  /**
   * Get credential from SecretStorage
   * @param type - Credential type ('apiKey')
   * @returns Credential value or undefined if not set
   *
   * @example
   * ```typescript
   * const key = await authSecrets.getCredential('apiKey');
   * if (key) {
   *   console.log('API key is configured');
   * }
   * ```
   */
  getCredential(type: AuthCredentialType): Promise<string | undefined>;

  /**
   * Store credential in SecretStorage
   * @param type - Credential type ('apiKey')
   * @param value - Credential value to store. Empty string deletes the credential.
   *
   * @example
   * ```typescript
   * await authSecrets.setCredential('apiKey', 'sk-ant-api03-xxx');
   * // To delete:
   * await authSecrets.setCredential('apiKey', '');
   * ```
   */
  setCredential(type: AuthCredentialType, value: string): Promise<void>;

  /**
   * Delete credential from SecretStorage
   * @param type - Credential type to delete
   *
   * @example
   * ```typescript
   * await authSecrets.deleteCredential('apiKey');
   * ```
   */
  deleteCredential(type: AuthCredentialType): Promise<void>;

  /**
   * Check if credential exists in SecretStorage
   * Returns boolean only - NEVER the actual value
   * @param type - Credential type to check
   * @returns True if credential exists and has non-empty value
   *
   * @example
   * ```typescript
   * const hasApiKey = await authSecrets.hasCredential('apiKey');
   * ```
   */
  hasCredential(type: AuthCredentialType): Promise<boolean>;

  /**
   * Get API key for a specific Anthropic-compatible provider
   * @param providerId - Provider ID (e.g., 'openrouter', 'z-ai')
   * @returns Provider API key or undefined if not set. For Unsloth, also
   *   undefined when the key was saved for another address. Read the address
   *   directly after this call, not before it.
   */
  getProviderKey(providerId: string): Promise<string | undefined>;

  /**
   * Store API key for a specific Anthropic-compatible provider
   * Each provider gets its own isolated storage slot.
   *
   * A write to a provider-id-shaped slot ends live chat sessions: all of them
   * (SDK adapter re-initialization) when it is the active provider's key,
   * else those whose workspace uses that provider. Connector data (MCP, CLI agents, …)
   * MUST use a dotted `<family>.<id>` slot id — see `isSdkAuthSecretKey` in
   * `@ptah-extension/platform-core`.
   * @param providerId - Provider ID
   * @param value - API key to store. Empty string deletes the key.
   */
  setProviderKey(providerId: string, value: string): Promise<void>;
  setProtectedProviderKey?(providerId: string, value: string): Promise<boolean>;

  /**
   * Delete API key for a specific provider
   * @param providerId - Provider ID
   */
  deleteProviderKey(providerId: string): Promise<void>;

  /**
   * Check if a specific provider has an API key configured
   * @param providerId - Provider ID
   * @returns True if provider key exists and is non-empty
   */
  hasProviderKey(providerId: string): Promise<boolean>;

  /** True when a key is saved but refused, because it belongs to another address. */
  providerKeyNeedsReentry?(providerId: string): Promise<boolean>;
}

/**
 * Auth Secrets Service Implementation
 *
 * Uses VS Code's SecretStorage for encrypted credential storage.
 * Keys are stored with prefix: `ptah.auth.{credentialType}`
 *
 * Pattern Reference: LlmSecretsService (llm-abstraction)
 *
 * Error Handling Pattern (similar to LlmSecretsService):
 * - Public methods may throw on storage failures
 * - SecretStorage errors propagate to caller for handling
 * - All errors are logged before throwing
 * - SECURITY: Never log actual credential values
 */
@injectable()
export class AuthSecretsService implements IAuthSecretsService {
  private readonly SECRET_PREFIX = 'ptah.auth';

  /** Runs the operations on the bound key and its binding one at a time. */
  private boundKeyQueue: Promise<unknown> = Promise.resolve();

  /**
   * Key mapping for credential types - single source of truth
   */
  private readonly KEY_MAP: Record<AuthCredentialType, string> = {
    apiKey: 'anthropicApiKey',
  };

  constructor(
    @inject(TOKENS.EXTENSION_CONTEXT)
    private readonly context: vscode.ExtensionContext,
    @inject(TOKENS.LOGGER)
    private readonly logger: Logger,
    @inject(TOKENS.CONFIG_MANAGER)
    private readonly config: ConfigManager,
  ) {
    this.logger.info('[AuthSecretsService.constructor] Service initialized');
  }

  /**
   * Get the secret storage key for a credential type
   * @param type - Credential type
   * @returns Full secret storage key with prefix
   */
  private getSecretKey(type: AuthCredentialType): string {
    return `${this.SECRET_PREFIX}.${this.KEY_MAP[type]}`;
  }

  /**
   * Get credential from SecretStorage.
   *
   * Keys are stored encrypted by VS Code's SecretStorage API.
   *
   * @param type - Credential type to get
   * @returns Credential string, or undefined if not set
   *
   * @example
   * ```typescript
   * const key = await authSecrets.getCredential('apiKey');
   * if (key) {
   *   console.log('API key configured');
   * }
   * ```
   */
  async getCredential(type: AuthCredentialType): Promise<string | undefined> {
    const secretKey = this.getSecretKey(type);
    const value = await this.context.secrets.get(secretKey);

    this.logger.debug('[AuthSecretsService.getCredential] Retrieved status', {
      type,
      hasValue: !!value,
    });

    return value;
  }

  /**
   * Store credential in SecretStorage.
   *
   * Keys are encrypted by VS Code's SecretStorage API.
   * Empty or whitespace-only values trigger deletion.
   *
   * @param type - Credential type to store
   * @param value - Credential value to store (will be trimmed)
   *
   * @example
   * ```typescript
   * await authSecrets.setCredential('apiKey', 'sk-ant-api03-...');
   * console.log('API key stored successfully');
   * ```
   */
  async setCredential(type: AuthCredentialType, value: string): Promise<void> {
    if (!value || value.trim().length === 0) {
      await this.deleteCredential(type);
      return;
    }

    const secretKey = this.getSecretKey(type);
    await this.context.secrets.store(secretKey, value.trim());
    this.logger.info('[AuthSecretsService.setCredential] Credential stored', {
      type,
      valueLength: value.length,
    });
  }

  /**
   * Delete credential from SecretStorage.
   *
   * Removes the encrypted key from VS Code's SecretStorage.
   *
   * @param type - Credential type to delete
   *
   * @example
   * ```typescript
   * await authSecrets.deleteCredential('apiKey');
   * console.log('API key removed');
   * ```
   */
  async deleteCredential(type: AuthCredentialType): Promise<void> {
    const secretKey = this.getSecretKey(type);
    await this.context.secrets.delete(secretKey);

    this.logger.info(
      '[AuthSecretsService.deleteCredential] Credential deleted',
      {
        type,
      },
    );
  }

  /**
   * Check if credential exists in SecretStorage.
   *
   * SECURITY: Returns boolean only - never the actual credential value.
   *
   * @param type - Credential type to check
   * @returns true if credential is configured and non-empty
   *
   * @example
   * ```typescript
   * if (await authSecrets.hasCredential('apiKey')) {
   *   console.log('API key is configured');
   * } else {
   *   console.log('Please configure API key');
   * }
   * ```
   */
  async hasCredential(type: AuthCredentialType): Promise<boolean> {
    const value = await this.getCredential(type);
    return !!value && value.length > 0;
  }

  /**
   * Get the secret storage key for a provider-specific API key
   */
  private getProviderSecretKey(providerId: string): string {
    return `${this.SECRET_PREFIX}.provider.${providerId}`;
  }

  /**
   * Get API key for a specific Anthropic-compatible provider.
   */
  async getProviderKey(providerId: string): Promise<string | undefined> {
    if (providerId !== BOUND.id) return this.readProviderKey(providerId);
    return this.inOrder(async () => {
      const key = await this.readProviderKey(providerId);
      return key && (await this.isForCurrentAddress(key)) ? key : undefined;
    });
  }

  private async readProviderKey(
    providerId: string,
  ): Promise<string | undefined> {
    const secretKey = this.getProviderSecretKey(providerId);
    const value = await this.context.secrets.get(secretKey);

    this.logger.debug('[AuthSecretsService.getProviderKey] Retrieved status', {
      providerId,
      hasValue: !!value,
    });

    return value;
  }

  private inOrder<T>(operation: () => Promise<T>): Promise<T> {
    // The caller gets a failure; the next operation still runs.
    const result = this.boundKeyQueue.then(operation, operation);
    this.boundKeyQueue = result;
    return result;
  }

  /**
   * Whether the saved key belongs to the address that is current when this
   * ends. A key of an earlier version has no binding and gets one here, once.
   * Every failure refuses the key.
   */
  private async isForCurrentAddress(key: string): Promise<boolean> {
    try {
      let binding = await this.context.secrets.get(BINDING_SLOT);
      if (binding === undefined) {
        const storage = this.context.secrets as vscode.SecretStorage & {
          isStored?(key: string): boolean;
        };
        // Present but not decryptable is not the same as absent.
        if (storage.isStored?.(BINDING_SLOT)) return false;
        const owner = this.legacyKeyAddress();
        if (owner === undefined) return false;
        binding = keyBinding(owner, key);
        await this.context.secrets.store(BINDING_SLOT, binding);
      }
      // Last step on purpose: no change can come between it and the caller.
      return binding === keyBinding(this.currentAddress(), key);
    } catch (error: unknown) {
      // degradation-audit: reported — the key stays refused; the error text can carry secret material.
      this.logger.warn(
        '[AuthSecretsService] Could not check the address of a saved provider key',
        {
          providerId: BOUND.id,
          errorType: error instanceof Error ? error.name : typeof error,
        },
      );
      return false;
    }
  }

  /** The saved address of the bound provider, else its default. */
  private currentAddress(): string {
    const saved = this.config.get<unknown>(`provider.${BOUND.id}.baseUrl`);
    return typeof saved === 'string' && saved.trim() ? saved : BOUND.baseUrl;
  }

  /**
   * The address a key without a binding was saved for. Before the provider was
   * built in, a custom entry could own its id, and then the key is for the
   * server of that entry. Undefined when that cannot be read.
   */
  private legacyKeyAddress(): string | undefined {
    const entries = this.config.get<unknown>('provider.custom.entries') ?? [];
    if (!Array.isArray(entries)) return undefined;
    const entry = entries.find(
      (item: { id?: unknown } | null) => item?.id === BOUND.id,
    ) as { baseUrl?: unknown } | undefined;
    if (!entry) return this.currentAddress();
    return typeof entry.baseUrl === 'string' && entry.baseUrl.trim()
      ? entry.baseUrl
      : undefined;
  }

  async setProtectedProviderKey(
    providerId: string,
    value: string,
  ): Promise<boolean> {
    const storage = this.context.secrets as vscode.SecretStorage & {
      storeProtected?(key: string, value: string): Promise<boolean>;
    };
    const key = this.getProviderSecretKey(providerId);
    if (storage.storeProtected) return storage.storeProtected(key, value);
    // Only a native extension context supplies VS Code's encrypted SecretStorage.
    if (!this.context.extension) return false;
    await storage.store(key, value);
    return true;
  }

  /**
   * Store API key for a specific Anthropic-compatible provider.
   * Each provider gets its own isolated storage slot to prevent overwriting.
   */
  async setProviderKey(providerId: string, value: string): Promise<void> {
    if (!value || value.trim().length === 0) {
      await this.deleteProviderKey(providerId);
      return;
    }

    const secretKey = this.getProviderSecretKey(providerId);
    const key = value.trim();
    if (providerId === BOUND.id) {
      await this.inOrder(async () => {
        // The binding first: if the key write fails, the old key stays refused.
        await this.context.secrets.store(
          BINDING_SLOT,
          keyBinding(this.currentAddress(), key),
        );
        await this.context.secrets.store(secretKey, key);
      });
    } else {
      await this.context.secrets.store(secretKey, key);
    }

    this.logger.info(
      '[AuthSecretsService.setProviderKey] Provider key stored',
      {
        providerId,
        valueLength: value.length,
      },
    );
  }

  /**
   * Delete API key for a specific provider.
   */
  async deleteProviderKey(providerId: string): Promise<void> {
    const secretKey = this.getProviderSecretKey(providerId);
    if (providerId === BOUND.id) {
      await this.inOrder(async () => {
        // The key first: a key without a binding would get the current address.
        await this.context.secrets.delete(secretKey);
        await this.context.secrets.delete(BINDING_SLOT);
      });
    } else {
      await this.context.secrets.delete(secretKey);
    }

    this.logger.info(
      '[AuthSecretsService.deleteProviderKey] Provider key deleted',
      {
        providerId,
      },
    );
  }

  /**
   * Check if a specific provider has an API key configured.
   * SECURITY: Returns boolean only.
   */
  async hasProviderKey(providerId: string): Promise<boolean> {
    const value = await this.getProviderKey(providerId);
    return !!value && value.length > 0;
  }

  async providerKeyNeedsReentry(providerId: string): Promise<boolean> {
    if (providerId !== BOUND.id) return false;
    return (
      !!(await this.readProviderKey(providerId)) &&
      !(await this.hasProviderKey(providerId))
    );
  }
}
