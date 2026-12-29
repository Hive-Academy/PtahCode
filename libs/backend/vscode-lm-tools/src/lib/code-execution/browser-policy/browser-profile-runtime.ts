/**
 * The real-profile support of one host: policy, guard, audit log, approval,
 * Chrome instances and the settings screen, wired together.
 */

import * as path from 'node:path';
import {
  BROWSER_REAL_PROFILE_ENABLED_KEY,
  BROWSER_SESSION_KINDS,
  type ISecretStorage,
} from '@ptah-extension/platform-core';
import { getCallerBinding } from '../mcp-core/mcp-request-context';
import { BrowserAuditLog } from './browser-audit-log';
import { BrowserPolicyConfirmationStore } from './browser-policy-confirmation';
import { BrowserPolicyEngine } from './browser-policy-engine';
import {
  BrowserPolicyGuard,
  type BrowserApprovalPort,
  type BrowserProfileAccess,
} from './browser-policy-guard';
import type { BrowserPolicyLogger } from './browser-policy.types';
import { BrowserProfileAdmin } from './browser-profile-admin';
import {
  BrowserProfileSessions,
  type BrowserProfileSessionsDeps,
} from './browser-profile-sessions';

export interface BrowserProfileRuntimeDeps extends Pick<
  BrowserProfileSessionsDeps,
  'createBrowser' | 'isProfileLocked' | 'openWindow'
> {
  /** Outside every workspace. Holds the profiles, downloads and the audit log. */
  readonly userDataDir: string;
  /** The content of the settings file now. Throws when it is not readable. */
  readonly readSettingsFile: () => Readonly<Record<string, unknown>>;
  /** One atomic write. An undefined value removes the key. */
  readonly writeSettings: (
    entries: Readonly<Record<string, unknown>>,
  ) => Promise<unknown>;
  /** An empty key list means that the file is missing or not valid. */
  readonly watchSettings: (
    listener: (changedKeys: readonly string[]) => void,
  ) => { dispose(): void };
  readonly secrets: ISecretStorage;
  readonly isChildSession: (sessionId: string) => boolean;
  readonly approval: BrowserApprovalPort;
  readonly logger: BrowserPolicyLogger;
}

/** The second line of defense when the file watcher misses an event. */
const POLL_INTERVAL_MS = 5_000;

export class BrowserProfileRuntime {
  readonly guard: BrowserPolicyGuard;
  readonly sessions: BrowserProfileSessions;
  readonly admin: BrowserProfileAdmin;
  private readonly engine: BrowserPolicyEngine;
  private readonly audit: BrowserAuditLog;
  private readonly logger: BrowserPolicyLogger;
  private subscription: { dispose(): void } | undefined;
  private timer: ReturnType<typeof setInterval> | undefined;
  private forcedOff = 0;
  private disposed = false;

  constructor(private readonly deps: BrowserProfileRuntimeDeps) {
    const { userDataDir, secrets, logger } = deps;
    const logsDir = path.join(userDataDir, 'logs');
    this.logger = logger;
    this.audit = new BrowserAuditLog({ logsDir });
    this.engine = new BrowserPolicyEngine({
      openSettings: () => {
        const settings = deps.readSettingsFile();
        return (key) =>
          this.forcedOff > 0 && key === BROWSER_REAL_PROFILE_ENABLED_KEY
            ? false
            : settings[key];
      },
      confirmationStore: new BrowserPolicyConfirmationStore(secrets),
      logger,
    });
    const engine = this.engine;
    this.guard = new BrowserPolicyGuard({
      resolveBinding: getCallerBinding,
      isChildSession: deps.isChildSession,
      engine,
      audit: this.audit,
      approval: deps.approval,
      logger,
    });
    this.sessions = new BrowserProfileSessions({
      createBrowser: deps.createBrowser,
      isProfileLocked: deps.isProfileLocked,
      openWindow: deps.openWindow,
      profilesRoot: path.join(userDataDir, 'browser-profiles'),
      downloadsRoot: path.join(userDataDir, 'browser-downloads'),
      allowDocumentRequest: (profileId, url, popup) =>
        engine.allowDocumentRequest({
          profileId,
          url,
          popup,
          state: engine.current(),
        }),
      onNavigated: (navigation) => this.guard.recordNavigation(navigation),
      onCredentialFieldRefused: (refusal) =>
        this.guard.recordCredentialFieldRefused(refusal),
      onUse: () => this.startPolling(),
      logger,
    });
    this.admin = new BrowserProfileAdmin({
      engine,
      sessions: this.sessions,
      secrets,
      writeSettings: deps.writeSettings,
      applyPolicy: () => this.applyPolicy(),
      forceOff: () => this.forceOff(),
      auditLogDir: logsDir,
    });
  }

  async start(): Promise<void> {
    this.subscription = this.deps.watchSettings((keys) => {
      if (
        keys.length === 0 ||
        keys.some((key) => key === 'browser' || key.startsWith('browser.'))
      ) {
        void this.applyPolicy();
      }
    });
    const state = await this.engine.refresh();
    try {
      this.audit.prune(state.effective.auditRetentionDays);
    } catch (error: unknown) {
      this.logger.warn(
        `Old browser audit logs were not deleted: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }

  /** Never rejects. */
  async applyPolicy(): Promise<void> {
    const state = await this.engine.refresh();
    if (!state.effective.enabled) this.guard.forgetApprovals();
    await this.sessions.closeUnwanted((profileId) => this.accessOf(profileId));
  }

  hasLiveBrowser(): boolean {
    return this.sessions.hasActive();
  }

  /** Closes each profile Chrome so that it can save its cookies. */
  async dispose(): Promise<void> {
    this.disposed = true;
    this.subscription?.dispose();
    clearInterval(this.timer);
    this.timer = undefined;
    await this.sessions.shutdown();
  }

  /** The access of any session kind to the profile. They share one Chrome. */
  private accessOf(profileId: string): BrowserProfileAccess | undefined {
    const state = this.engine.current();
    for (const kind of BROWSER_SESSION_KINDS) {
      const access = this.engine.accessFor(kind, state);
      if (access.mode === 'profile' && access.profileId === profileId) {
        return access;
      }
    }
    return undefined;
  }

  private forceOff(): { release: () => void } {
    this.forcedOff++;
    let held = true;
    return {
      release: () => {
        if (held) this.forcedOff--;
        held = false;
      },
    };
  }

  private startPolling(): void {
    if (this.timer || this.disposed) return;
    this.timer = setInterval(() => {
      if (this.sessions.hasActive()) {
        void this.applyPolicy();
        return;
      }
      clearInterval(this.timer);
      this.timer = undefined;
    }, POLL_INTERVAL_MS);
    this.timer.unref?.();
  }
}
