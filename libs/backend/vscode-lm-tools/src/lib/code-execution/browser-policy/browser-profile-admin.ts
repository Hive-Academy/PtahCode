/**
 * What the settings screen can do with the real-profile policy. It writes the
 * settings file and confirms it. Only a desktop RPC may call it: every other
 * way to change the file leaves added rights without effect.
 */

import * as path from 'node:path';
import {
  BROWSER_AUDIT_RETENTION_DAYS_KEY,
  BROWSER_CHROME_PATH_KEY,
  BROWSER_PROFILE_SETTING_FIELDS,
  BROWSER_PROFILES_KEY,
  BROWSER_REAL_PROFILE_ENABLED_KEY,
  BROWSER_SESSION_KINDS,
  browserAccessKey,
  browserApprovalKey,
  browserProfileKey,
  type ISecretStorage,
} from '@ptah-extension/platform-core';
import type {
  BrowserPolicyView,
  BrowserProfileSaveParams,
  BrowserProfileSaveResult,
  BrowserProfileStateResult,
  BrowserProfileStateView,
  BrowserProfileWindowState,
} from '@ptah-extension/shared';
import { KEYRING_REQUIRED } from './browser-policy-confirmation';
import type {
  BrowserPolicyEngine,
  BrowserPolicyState,
} from './browser-policy-engine';
import {
  DEFAULT_BROWSER_POLICY,
  findWidenings,
  policyFingerprint,
  readBrowserPolicy,
} from './browser-policy-settings';
import { profilePolicyOf } from './browser-policy.types';
import type { BrowserProfileSessions } from './browser-profile-sessions';

export interface BrowserProfileAdminDeps {
  readonly engine: Pick<
    BrowserPolicyEngine,
    'refresh' | 'current' | 'confirmCurrent'
  >;
  readonly sessions: Pick<
    BrowserProfileSessions,
    'isSignInOpen' | 'isActive' | 'isLocked' | 'openSignIn' | 'erase'
  >;
  readonly secrets: Pick<
    ISecretStorage,
    'getStorageBackend' | 'storeProtected'
  >;
  /** One atomic write. An undefined value removes the key. */
  readonly writeSettings: (
    entries: Readonly<Record<string, unknown>>,
  ) => Promise<unknown>;
  /** Reads the policy again and closes the browsers that it no longer allows. */
  readonly applyPolicy: () => Promise<void>;
  /** Until `release` is called, real profiles are off whatever the file says. */
  readonly forceOff: () => { release: () => void };
  readonly auditLogDir: string;
}

const STALE =
  'The browser settings changed after they were shown. Review them again.';

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function sameSet(a: readonly string[], b: readonly string[]): boolean {
  const left = new Set(a);
  const right = new Set(b);
  return left.size === right.size && [...left].every((item) => right.has(item));
}

function settingsOf(policy: BrowserPolicyView): Record<string, unknown> {
  return Object.fromEntries<unknown>([
    [BROWSER_REAL_PROFILE_ENABLED_KEY, policy.enabled],
    [BROWSER_PROFILES_KEY, policy.profiles],
    [BROWSER_CHROME_PATH_KEY, policy.chromePath],
    [BROWSER_AUDIT_RETENTION_DAYS_KEY, policy.auditRetentionDays],
    ...policy.profiles.flatMap((id) => {
      const rights = profilePolicyOf(policy, id);
      return BROWSER_PROFILE_SETTING_FIELDS.map((field): [string, unknown] => [
        browserProfileKey(id, field),
        rights[field],
      ]);
    }),
    ...BROWSER_SESSION_KINDS.flatMap((kind): [string, unknown][] => [
      [browserAccessKey(kind, 'profile'), policy.access[kind].profile],
      [
        browserAccessKey(kind, 'maxCapability'),
        policy.access[kind].maxCapability,
      ],
      [browserApprovalKey(kind, 'clickType'), policy.approval[kind].clickType],
      [browserApprovalKey(kind, 'evaluate'), policy.approval[kind].evaluate],
    ]),
  ]);
}

export class BrowserProfileAdmin {
  /** One change at a time: each one reads, compares and then writes. */
  private queue: Promise<unknown> = Promise.resolve();

  constructor(private readonly deps: BrowserProfileAdminDeps) {}

  async getState(): Promise<BrowserProfileStateResult> {
    await this.deps.engine.refresh();
    return { success: true, state: await this.view() };
  }

  save(params: BrowserProfileSaveParams): Promise<BrowserProfileSaveResult> {
    return this.change(async () => {
      const before = await this.freshState(params.seenFingerprint);
      const submitted = settingsOf(params.policy);
      const { policy, rejectedEntries } = readBrowserPolicy(
        (key) => submitted[key],
      );
      if (rejectedEntries.length > 0) {
        const { key, value, reason } = rejectedEntries[0];
        throw new Error(`${key}: "${value}" is not valid. ${reason}`);
      }
      if (policy.chromePath !== '' && !path.isAbsolute(policy.chromePath)) {
        throw new Error('The path of Chrome must be a full path.');
      }
      const widenings = findWidenings(
        policy,
        before.confirmed ?? DEFAULT_BROWSER_POLICY,
      );
      if (widenings.length > 0) {
        if (!this.canConfirm()) throw new Error(KEYRING_REQUIRED);
        if (!sameSet(widenings, params.confirmedWidenings ?? [])) {
          return { success: false, widenings };
        }
      }
      await this.write(before, policy);
      if (widenings.length > 0) {
        // The fingerprint is that of the SUBMITTED policy, so an edit of the
        // file by someone else in this moment is refused.
        await this.deps.engine.confirmCurrent(policyFingerprint(policy));
      }
      return undefined;
    });
  }

  confirmPending(seenFingerprint: string): Promise<BrowserProfileStateResult> {
    return this.change(async () => {
      if (!this.canConfirm()) throw new Error(KEYRING_REQUIRED);
      await this.deps.engine.confirmCurrent(seenFingerprint);
      return undefined;
    });
  }

  discardPending(seenFingerprint: string): Promise<BrowserProfileStateResult> {
    return this.change(async () => {
      const before = await this.freshState(seenFingerprint);
      await this.write(before, before.effective);
      return undefined;
    });
  }

  /** The rights end first; a write that fails cannot keep them. */
  revoke(): Promise<BrowserProfileStateResult> {
    const hold = this.deps.forceOff();
    const closing = this.deps.applyPolicy();
    return this.change(async () => {
      try {
        await closing;
        await this.deps.writeSettings({
          [BROWSER_REAL_PROFILE_ENABLED_KEY]: false,
        });
      } finally {
        hold.release();
      }
      return undefined;
    });
  }

  signIn(profileId: string): Promise<BrowserProfileStateResult> {
    return this.change(async () => {
      const { effective } = await this.deps.engine.refresh();
      if (!effective.profiles.includes(profileId)) {
        throw new Error('Add and confirm this profile first.');
      }
      await this.deps.sessions.openSignIn(profileId, effective.chromePath);
      return undefined;
    });
  }

  erase(profileId: string): Promise<BrowserProfileStateResult> {
    return this.change(async () => {
      await this.deps.sessions.erase(profileId);
      return undefined;
    });
  }

  private change(
    run: () => Promise<BrowserProfileSaveResult | undefined>,
  ): Promise<BrowserProfileSaveResult> {
    const result = this.queue.then(async () => {
      let refused: BrowserProfileSaveResult | undefined;
      try {
        refused = await run();
      } catch (error: unknown) {
        refused = { success: false, error: messageOf(error) };
      }
      await this.deps.applyPolicy();
      return { success: true, ...refused, state: await this.view() };
    });
    // The caller gets the rejection from `result`; the queue only needs order.
    this.queue = result.then(
      () => undefined,
      () => undefined,
    );
    return result;
  }

  private async freshState(
    seenFingerprint: string,
  ): Promise<BrowserPolicyState> {
    const state = await this.deps.engine.refresh();
    if (policyFingerprint(state.file) !== seenFingerprint) {
      throw new Error(STALE);
    }
    return state;
  }

  private async write(
    before: BrowserPolicyState,
    policy: BrowserPolicyView,
  ): Promise<void> {
    const removed = before.file.profiles.filter(
      (id) => !policy.profiles.includes(id),
    );
    await this.deps.writeSettings({
      ...Object.fromEntries(
        removed.flatMap((id) =>
          BROWSER_PROFILE_SETTING_FIELDS.map((field) => [
            browserProfileKey(id, field),
            undefined,
          ]),
        ),
      ),
      ...settingsOf(policy),
    });
  }

  private canConfirm(): boolean {
    const { secrets } = this.deps;
    return (
      secrets.storeProtected !== undefined &&
      secrets.getStorageBackend?.() === 'protected'
    );
  }

  private async view(): Promise<BrowserProfileStateView> {
    const state = this.deps.engine.current();
    const ids = new Set([...state.file.profiles, ...state.effective.profiles]);
    const windows = await Promise.all(
      [...ids].map(async (id): Promise<[string, BrowserProfileWindowState]> => [
        id,
        await this.windowOf(id),
      ]),
    );
    return {
      policy: state.file,
      fingerprint: policyFingerprint(state.file),
      effective: state.effective,
      pendingWidenings: state.pendingWidenings,
      rejectedEntries: state.rejectedEntries,
      canConfirm: this.canConfirm(),
      ...(state.confirmationError === undefined
        ? {}
        : { confirmationError: state.confirmationError }),
      windows: Object.fromEntries(windows),
      auditLogDir: this.deps.auditLogDir,
    };
  }

  private async windowOf(
    profileId: string,
  ): Promise<BrowserProfileWindowState> {
    const { sessions } = this.deps;
    if (sessions.isSignInOpen(profileId)) return 'sign-in-window';
    if (sessions.isActive(profileId)) return 'agent-session';
    return (await sessions.isLocked(profileId)) ? 'in-use' : 'closed';
  }
}
