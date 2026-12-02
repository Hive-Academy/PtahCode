import { createHash } from 'crypto';
import * as path from 'path';
import type { IDisposable } from '@ptah-extension/platform-core';
import type { ModelPair } from '@ptah-extension/shared';
import {
  isGlobalBatchSettingsStore,
  type ISettingsStore,
} from '../ports/settings-store.interface';
import type { IActiveWorkspaceSource } from './active-workspace-source';

const WORKSPACE_KEY_PREFIX = 'workspace';
const APP_KEY_PREFIX = 'app';
const SETUP_PROVIDER_KEY = 'setup.provider';
const SETUP_MODEL_KEY = 'setup.model';

export type WorkspaceWriteTarget = 'global' | 'app' | 'workspace';

export interface StoredSetupPair {
  readonly provider: string | null;
  readonly model: string | null;
}

function normalizeSetupKey(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  return trimmed.length > 0 ? trimmed : null;
}

export function appScopePrefixFor(type: string): string {
  return `${APP_KEY_PREFIX}.${type}`;
}

function normalizeActivePath(activePath: string): string | undefined {
  if (typeof activePath !== 'string' || activePath.trim() === '') {
    return undefined;
  }
  try {
    let norm = path.resolve(activePath);
    if (process.platform === 'win32') {
      norm = norm.replace(
        /^([a-zA-Z]):/,
        (_m, drive: string) => `${drive.toLowerCase()}:`,
      );
    }
    return norm;
  } catch {
    // degradation-audit: optional-capability - a path that cannot be
    // resolved is treated like an empty one (undefined), so reads fall back
    // to the app and global keys; this is a hot settings-read helper.
    return undefined;
  }
}

function deriveWorkspaceKeyHash(normalizedPath: string): string {
  return createHash('sha256').update(normalizedPath).digest('hex').slice(0, 16);
}

function workspaceKeyFor(globalKey: string, normalizedPath: string): string {
  return `${WORKSPACE_KEY_PREFIX}.${deriveWorkspaceKeyHash(normalizedPath)}.${globalKey}`;
}

export class WorkspaceScopeResolver {
  private readonly store: ISettingsStore;
  private readonly source: IActiveWorkspaceSource;
  private readonly appScope?: string;

  constructor(
    store: ISettingsStore,
    source: IActiveWorkspaceSource,
    appScope?: string,
  ) {
    this.store = store;
    this.source = source;
    this.appScope =
      typeof appScope === 'string' && appScope.trim() !== ''
        ? appScope
        : undefined;
  }

  private activeNormalizedPath(): string | undefined {
    const raw = this.source.getActivePath();
    if (raw === undefined) return undefined;
    return normalizeActivePath(raw);
  }

  private candidateKeys(globalKey: string, appScopable: boolean): string[] {
    return this.candidateKeysForNorm(
      globalKey,
      appScopable,
      this.activeNormalizedPath(),
    );
  }

  /**
   * Build the ordered candidate key list for an EXPLICIT normalized workspace
   * path (rather than the ambient active path). Shared by {@link candidateKeys}
   * (active path) and the path-scoped read helpers so per-workspace resolution
   * is byte-identical to active-path resolution — only the path hash differs.
   */
  private candidateKeysForNorm(
    globalKey: string,
    appScopable: boolean,
    norm: string | undefined,
  ): string[] {
    const useApp = appScopable && this.appScope !== undefined;
    const candidates: string[] = [];

    if (useApp) {
      const appPrefix = this.appScope as string;
      if (norm) {
        candidates.push(`${appPrefix}.${workspaceKeyFor(globalKey, norm)}`);
      }
      candidates.push(`${appPrefix}.${globalKey}`);
      if (norm) {
        candidates.push(workspaceKeyFor(globalKey, norm));
      }
    } else if (norm) {
      candidates.push(workspaceKeyFor(globalKey, norm));
    }

    candidates.push(globalKey);
    return candidates;
  }

  /**
   * Every physical key `read(globalKey)` may resolve from for the active
   * workspace, most specific first. A watcher that must notice a write at ANY
   * scope (a workspace write lands on a hashed key, never the bare one)
   * subscribes to all of them.
   */
  scopedKeys(globalKey: string, appScopable = false): string[] {
    return this.candidateKeys(globalKey, appScopable);
  }

  getActivePath(): string | undefined {
    return this.activeNormalizedPath();
  }

  read<T>(globalKey: string, appScopable = false): T | undefined {
    const candidates = this.candidateKeys(globalKey, appScopable);
    for (const candidate of candidates) {
      const value = this.store.readGlobal<T>(candidate);
      if (value !== undefined) return value;
    }
    return undefined;
  }

  /** Defined candidates in resolution order, without changing stored settings. */
  inspect<T = unknown>(
    globalKey: string,
    appScopable = false,
  ): readonly { key: string; value: T }[] {
    const defined: { key: string; value: T }[] = [];
    for (const key of this.candidateKeys(globalKey, appScopable)) {
      const value = this.store.readGlobal<T>(key);
      if (value !== undefined) defined.push({ key, value });
    }
    return defined;
  }

  /**
   * Whether any scope {@link read} resolves from has a stored value — the
   * registered default does not count. A caller that applies its own default
   * for an unset setting uses this to tell that case from an explicit choice.
   */
  isStored(globalKey: string, appScopable = false): boolean {
    return this.candidateKeys(globalKey, appScopable).some((key) =>
      this.storedAt(key),
    );
  }

  /** Path-scoped counterpart of {@link isStored}. */
  isStoredForPath(
    globalKey: string,
    workspacePath: string,
    appScopable = false,
  ): boolean {
    const norm = normalizeActivePath(workspacePath);
    return this.candidateKeysForNorm(globalKey, appScopable, norm).some((key) =>
      this.storedAt(key),
    );
  }

  private storedAt(key: string): boolean {
    return this.store.hasGlobal
      ? this.store.hasGlobal(key)
      : this.store.readGlobal(key) !== undefined;
  }

  hasOverride(globalKey: string, appScopable = false): boolean {
    const candidates = this.candidateKeys(globalKey, appScopable);
    for (let i = 0; i < candidates.length - 1; i++) {
      if (this.store.readGlobal(candidates[i]) !== undefined) return true;
    }
    return false;
  }

  /**
   * Read a setting resolved for an EXPLICIT workspace path instead of the
   * ambient active path. Resolution order is identical to {@link read}
   * (workspace-specific → app → global) but keyed on the supplied path's hash.
   *
   * Used by per-workspace provider isolation: a chat session belonging to
   * workspace A must resolve A's provider even when a different workspace is
   * currently active. Falls back to the global value when `workspacePath` is
   * empty/unresolvable (mirrors the active-path branch).
   */
  readForPath<T>(
    globalKey: string,
    workspacePath: string,
    appScopable = false,
  ): T | undefined {
    const norm = normalizeActivePath(workspacePath);
    const candidates = this.candidateKeysForNorm(globalKey, appScopable, norm);
    for (const candidate of candidates) {
      const value = this.store.readGlobal<T>(candidate);
      if (value !== undefined) return value;
    }
    return undefined;
  }

  /**
   * Whether an EXPLICIT workspace path has a more-specific override (workspace
   * or app scope) for `globalKey` — i.e. a value that would shadow the global
   * default. Path-scoped counterpart of {@link hasOverride}.
   */
  hasOverrideForPath(
    globalKey: string,
    workspacePath: string,
    appScopable = false,
  ): boolean {
    const norm = normalizeActivePath(workspacePath);
    const candidates = this.candidateKeysForNorm(globalKey, appScopable, norm);
    for (let i = 0; i < candidates.length - 1; i++) {
      if (this.store.readGlobal(candidates[i]) !== undefined) return true;
    }
    return false;
  }

  /**
   * The physical workspace key for `globalKey` under an EXPLICIT workspace
   * path, and the raw value stored there — no app, global or default fallback.
   * Read-modify-write callers need exactly this: the bytes they are about to
   * replace, not a merged view.
   *
   * @throws {Error} when `workspacePath` is empty or cannot be normalized.
   */
  inspectForPath<T = unknown>(
    globalKey: string,
    workspacePath: string,
  ): { key: string; value: T | undefined } {
    const key = this.requireWorkspaceKey(globalKey, workspacePath);
    return { key, value: this.store.readGlobal<T>(key) };
  }

  /**
   * Write `value` to the workspace key of an EXPLICIT workspace path. Writing
   * `undefined` drops the key. Unlike `write(…, 'workspace')`, a missing or
   * unresolvable path is an error: falling back to the global key would turn
   * a one-workspace change into a machine-wide one.
   *
   * @throws {Error} when `workspacePath` is empty or cannot be normalized; the
   *   store is not touched.
   */
  async writeForPath<T>(
    globalKey: string,
    workspacePath: string,
    value: T,
  ): Promise<void> {
    const key = this.requireWorkspaceKey(globalKey, workspacePath);
    await this.store.writeGlobal(key, value);
  }

  private requireWorkspaceKey(
    globalKey: string,
    workspacePath: string,
  ): string {
    const norm = normalizeActivePath(workspacePath);
    if (!norm) {
      throw new Error(
        `A workspace path is required for the workspace value of '${globalKey}'.`,
      );
    }
    return workspaceKeyFor(globalKey, norm);
  }

  async write<T>(
    globalKey: string,
    value: T,
    target: WorkspaceWriteTarget,
    appScopable = false,
  ): Promise<void> {
    if (target === 'app') {
      const useApp = appScopable && this.appScope !== undefined;
      if (!useApp) {
        await this.store.writeGlobal(globalKey, value);
        return;
      }
      await this.store.writeGlobal(`${this.appScope}.${globalKey}`, value);
      return;
    }

    if (target === 'workspace') {
      const norm = this.activeNormalizedPath();
      if (!norm) {
        await this.store.writeGlobal(globalKey, value);
        return;
      }
      const useApp = appScopable && this.appScope !== undefined;
      const workspaceKey = workspaceKeyFor(globalKey, norm);
      const physicalKey = useApp
        ? `${this.appScope}.${workspaceKey}`
        : workspaceKey;
      await this.store.writeGlobal(physicalKey, value);
      return;
    }

    await this.store.writeGlobal(globalKey, value);
  }

  async clearOverride(globalKey: string, appScopable = false): Promise<void> {
    const candidates = this.candidateKeys(globalKey, appScopable);
    for (let i = 0; i < candidates.length - 1; i++) {
      const candidate = candidates[i];
      if (this.store.readGlobal(candidate) !== undefined) {
        await this.store.writeGlobal(candidate, undefined);
        return;
      }
    }
  }

  /**
   * Clear every override that is MORE specific than `target` for `globalKey`,
   * so a value written at `target` is no longer shadowed on read.
   *
   * Specificity: workspace (most specific) > app > global. Writing at a broader
   * scope (e.g. "Global default") would otherwise be silently overridden by a
   * leftover per-workspace value because {@link candidateKeys} resolves
   * most-specific-first. Saving the broader value calls this to drop the
   * narrower keys so the user's explicit choice actually takes effect.
   *
   * - target 'workspace' → clears nothing (already the most specific scope).
   * - target 'app'       → clears the active workspace override(s).
   * - target 'global'    → clears the active workspace AND app-level override(s).
   */
  async clearMoreSpecific(
    globalKey: string,
    target: WorkspaceWriteTarget,
    appScopable = false,
  ): Promise<void> {
    if (target === 'workspace') return;

    const norm = this.activeNormalizedPath();
    const useApp = appScopable && this.appScope !== undefined;
    const keysToClear: string[] = [];

    if (norm) {
      const workspaceKey = workspaceKeyFor(globalKey, norm);
      if (useApp) {
        keysToClear.push(`${this.appScope}.${workspaceKey}`);
      }
      keysToClear.push(workspaceKey);
    }

    if (target === 'global' && useApp) {
      keysToClear.push(`${this.appScope}.${globalKey}`);
    }

    for (const key of keysToClear) {
      if (this.store.readGlobal(key) !== undefined) {
        await this.store.writeGlobal(key, undefined);
      }
    }
  }

  effectiveKey(globalKey: string, appScopable = false): string {
    const candidates = this.candidateKeys(globalKey, appScopable);
    for (let i = 0; i < candidates.length - 1; i++) {
      if (this.store.readGlobal(candidates[i]) !== undefined) {
        return candidates[i];
      }
    }
    return globalKey;
  }

  /**
   * Read the global-only Setup provider/model pair, bypassing app and workspace
   * scopes completely. Preserves partial stored values: `model` present while
   * `provider` is null means "follow the active provider with this model"
   * (#1559); `provider` present while `model` is null is a manual/legacy
   * partial edit, left for the caller to surface as invalid rather than
   * silently falling back.
   */
  readSetupPair(): StoredSetupPair {
    if (isGlobalBatchSettingsStore(this.store)) {
      const slice = this.store.readGlobalMany([
        SETUP_PROVIDER_KEY,
        SETUP_MODEL_KEY,
      ]);
      return {
        provider: normalizeSetupKey(slice[SETUP_PROVIDER_KEY]),
        model: normalizeSetupKey(slice[SETUP_MODEL_KEY]),
      };
    }
    return {
      provider: normalizeSetupKey(this.store.readGlobal(SETUP_PROVIDER_KEY)),
      model: normalizeSetupKey(this.store.readGlobal(SETUP_MODEL_KEY)),
    };
  }

  /**
   * Atomically persist the global-only Setup provider/model pair through
   * `writeGlobalBatch`. Three shapes are valid: both empty strings clears
   * Setup entirely (follow the workspace's own model too); an empty provider
   * with a model follows the workspace's active provider but with that model
   * preference (#1559); both set pins a concrete provider and model. A
   * provider without a model is rejected: there is nothing to pin it to.
   *
   * Constructs the returned receipt strictly from the committed slice returned
   * by `writeGlobalBatch` — never from a trailing `readSetupPair()` — so
   * overlapping concurrent saves each receive their own transaction receipt.
   */
  async commitSetupPair(input: {
    provider: string;
    model: string;
  }): Promise<ModelPair | null> {
    if (
      !input ||
      typeof input !== 'object' ||
      typeof input.provider !== 'string' ||
      typeof input.model !== 'string'
    ) {
      throw new Error(
        'Setup pair must supply string provider and model values.',
      );
    }
    const provider = input.provider.trim();
    const model = input.model.trim();
    const hasProvider = provider.length > 0;
    const hasModel = model.length > 0;
    if (hasProvider && !hasModel) {
      throw new Error(
        'Setup pair must specify a model when a provider is given, or clear both.',
      );
    }
    if (!isGlobalBatchSettingsStore(this.store)) {
      throw new Error(
        'Settings store does not support atomic batch writes (writeGlobalBatch).',
      );
    }

    const committed = await this.store.writeGlobalBatch({
      [SETUP_PROVIDER_KEY]: provider,
      [SETUP_MODEL_KEY]: model,
    });
    const committedProvider = normalizeSetupKey(committed[SETUP_PROVIDER_KEY]);
    const committedModel = normalizeSetupKey(committed[SETUP_MODEL_KEY]);
    // The committed slice must match what was actually requested — not merely
    // one of the shapes this method accepts as input — so a store that loses
    // or stales part of the batch surfaces as an error instead of being
    // silently reinterpreted as a different (also valid-looking) pair state.
    if (
      (committedProvider !== null) !== hasProvider ||
      (committedModel !== null) !== hasModel
    ) {
      throw new Error(
        'Atomic Setup pair commit returned an incomplete committed slice.',
      );
    }
    if (!hasModel || committedModel === null) {
      return null;
    }
    return { provider: committedProvider ?? '', model: committedModel };
  }

  onActiveChange(cb: () => void): IDisposable {
    return this.source.onDidChange(cb);
  }
}
