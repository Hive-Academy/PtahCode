import { createHash, timingSafeEqual } from 'node:crypto';
import { inspect } from 'node:util';
import { inject, injectable } from 'tsyringe';
import {
  isNativeApiKeySlot,
  nativeApiKeySlotFor,
  type GeminiConnectionId,
  type NativeApiKeySlot,
  type NativeApiKeyStatus,
} from '@ptah-extension/shared';
import { TOKENS, type IAuthSecretsService } from '@ptah-extension/vscode-core';

type KeyStore = Pick<
  IAuthSecretsService,
  'getProviderKey' | 'setProviderKey' | 'deleteProviderKey'
>;

/** Host only. Keep the key out of object spreads, inspection and JSON. */
class GeminiLaunchCredential {
  readonly #apiKey: string;

  constructor(apiKey: string, readonly revision: number) {
    this.#apiKey = apiKey;
  }

  /** Use this same value for spend attribution and the child environment. */
  get apiKey(): string {
    return this.#apiKey;
  }

  get env(): { GEMINI_API_KEY: string } {
    return { GEMINI_API_KEY: this.#apiKey };
  }
}

export class CodexApiLaunchCredential {
  readonly #apiKey: string;
  readonly #digest: Buffer;

  constructor(apiKey: string, readonly revision: number) {
    this.#apiKey = apiKey;
    this.#digest = createHash('sha256').update(apiKey).digest();
    Object.freeze(this);
  }

  static matches(cred: CodexApiLaunchCredential, key: string): boolean {
    return #digest in cred &&
      timingSafeEqual(cred.#digest, createHash('sha256').update(key).digest());
  }

  materializeEnv(): { PTAH_CODEX_API_KEY: string } {
    return Object.defineProperties({ PTAH_CODEX_API_KEY: this.#apiKey }, {
      toJSON: { value: this.toJSON },
      toString: { value: this.toString },
      [inspect.custom]: { value: this[inspect.custom] },
    });
  }

  toJSON(): string { return '[redacted]'; }
  toString(): string { return '[redacted]'; }
  [inspect.custom](): string { return '[redacted]'; }
}

@injectable()
export class NativeApiKeyAccess {
  private readonly revisions = new Map<NativeApiKeySlot, number>();
  private readonly pending = new Map<NativeApiKeySlot, Promise<boolean>>();
  private readonly listeners = new Set<(slot: NativeApiKeySlot) => void>();

  constructor(
    @inject(TOKENS.AUTH_SECRETS_SERVICE) private readonly secrets: KeyStore,
  ) {}

  onRevisionChange(listener: (slot: NativeApiKeySlot) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  revision(providerId: string): number | undefined {
    const slot = nativeApiKeySlotFor(providerId);
    return slot ? this.revisions.get(slot) ?? 0 : undefined;
  }

  async status(providerId: string): Promise<NativeApiKeyStatus> {
    const slot = nativeApiKeySlotFor(providerId);
    if (!slot) return { status: 'disabled' };

    // A replacement may have overtaken an in-flight status probe.
    for (;;) {
      const write = this.pending.get(slot);
      if (write) {
        await write;
        continue;
      }
      const revision = this.revision(providerId);
      const key = await this.readKey(slot);
      if (this.pending.has(slot) || revision !== this.revision(providerId)) continue;
      if (key === null) return { status: 'unreadable' };
      if (!key) return { status: 'missing' };

      // Same display policy as rpc-handlers' maskKeyHint (Unicode code points).
      const characters = Array.from(key);
      return characters.length < 12
        ? { status: 'saved' }
        : { status: 'saved', keyHint: `•••• ${characters.slice(-4).join('')}` };
    }
  }

  private async withCurrentCodexKey<T>(
    expectedRevision: number,
    accept: (key: string) => T,
    unavailable: T,
  ): Promise<T> {
    const current = () => !this.pending.has('codex') &&
      this.revision('codex-api') === expectedRevision;
    if (!current()) return unavailable;
    const key = await this.readKey('codex');
    return key && current() ? accept(key) : unavailable;
  }

  forCodexApiLaunch(expectedRevision: number): Promise<CodexApiLaunchCredential | undefined> {
    return this.withCurrentCodexKey(
      expectedRevision,
      key => new CodexApiLaunchCredential(key, expectedRevision),
      undefined,
    );
  }

  isLaunchCredentialCurrent(cred: CodexApiLaunchCredential): Promise<boolean> {
    return this.withCurrentCodexKey(
      cred.revision,
      key => CodexApiLaunchCredential.matches(cred, key),
      false,
    );
  }

  forLaunch(
    providerId: GeminiConnectionId, expectedRevision: number,
  ): Promise<GeminiLaunchCredential | undefined>;
  forLaunch(
    providerId: 'codex-api', expectedRevision: number,
  ): Promise<CodexApiLaunchCredential | undefined>;
  forLaunch(
    providerId: string, expectedRevision: number,
  ): Promise<GeminiLaunchCredential | CodexApiLaunchCredential | undefined>;
  async forLaunch(
    providerId: string,
    expectedRevision: number,
  ): Promise<GeminiLaunchCredential | CodexApiLaunchCredential | undefined> {
    if (providerId === 'codex-api') return this.forCodexApiLaunch(expectedRevision);
    if (providerId !== 'gemini-api') return undefined;
    const slot = nativeApiKeySlotFor(providerId);
    if (!slot) return undefined;
    const current = () =>
      !this.pending.has(slot) && expectedRevision === this.revision(providerId);
    if (!current()) return undefined;
    const key = await this.readKey(slot);
    return key && current()
      ? new GeminiLaunchCredential(key, expectedRevision)
      : undefined;
  }

  save(slot: string, value: string): Promise<boolean> {
    const key = value.trim();
    if (!isNativeApiKeySlot(slot) || !key) return Promise.resolve(false);
    return this.mutate(slot, () => this.secrets.setProviderKey(slot, key));
  }

  delete(slot: string): Promise<boolean> {
    if (!isNativeApiKeySlot(slot)) return Promise.resolve(false);
    return this.mutate(slot, () => this.secrets.deleteProviderKey(slot));
  }

  /** null means unreadable. Never forward store exceptions, even as causes. */
  private async readKey(slot: NativeApiKeySlot): Promise<string | undefined | null> {
    try {
      return (await this.secrets.getProviderKey(slot))?.trim() || undefined;
    } catch {
      // degradation-audit: reported - A null read yields unreadable status and withholds launch and activation credentials.
      return null;
    }
  }

  private async mutate(
    slot: NativeApiKeySlot,
    write: () => Promise<void>,
  ): Promise<boolean> {
    const mutation = (this.pending.get(slot) ?? Promise.resolve()).then(async () => {
      try {
        await write();
        this.revisions.set(slot, (this.revisions.get(slot) ?? 0) + 1);
        return true;
      } catch {
        // degradation-audit: reported - A failed key write returns false without advancing the revision or exposing store errors.
        return false;
      }
    });
    this.pending.set(slot, mutation);
    const success = await mutation;
    if (this.pending.get(slot) === mutation) this.pending.delete(slot);
    if (success) {
      // Keep observers outside the write queue and discard any sensitive errors.
      for (const listener of this.listeners) {
        // degradation-audit: optional-capability - Revision listeners are advisory. The write has committed and listener errors may contain secrets.
        void Promise.resolve().then(() => listener(slot)).catch(() => undefined);
      }
    }
    return success;
  }
}
