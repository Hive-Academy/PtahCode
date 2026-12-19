/**
 * The Chrome instances of the real profiles: one driver for each profile, kept
 * apart from the sandbox browser. Actions on one profile run one after the
 * other, so that a second caller cannot change the page between the last check
 * of an action and the action.
 */

import { lstat, mkdir, realpath, rm } from 'node:fs/promises';
import * as path from 'node:path';
import type {
  BrowserProfileLaunch,
  IBrowserCapabilities,
} from '../namespace-builders/browser-namespace.builder';
import {
  BrowserProfileInUseError,
  checkProfileLock,
  sameProfileLaunch,
} from '../services/chrome-profile-launch';
import {
  BROWSER_PROFILE_ID_PATTERN,
  type BrowserPolicyLogger,
} from './browser-policy.types';
import type {
  BrowserCaller,
  BrowserProfileAccess,
} from './browser-policy-guard';
import { openSignInWindow, type SignInWindow } from './browser-sign-in-window';

export type ProfileBrowser = IBrowserCapabilities &
  Required<
    Pick<
      IBrowserCapabilities,
      'getCurrentUrl' | 'activeProfileId' | 'holdPage' | 'releasePage'
    >
  >;

export interface BrowserProfileSessionsDeps {
  /** A new driver instance. It must not start a browser on its own. */
  readonly createBrowser: () => ProfileBrowser;
  /** `<root>/<id>` is the Chrome user data directory. */
  readonly profilesRoot: string;
  readonly downloadsRoot: string;
  readonly allowDocumentRequest: (
    profileId: string,
    url: string,
    popup: boolean,
  ) => boolean;
  readonly onNavigated: (navigation: {
    url: string;
    popup: boolean;
    profileId: string;
    caller: BrowserCaller | undefined;
  }) => void;
  readonly onCredentialFieldRefused?: (refusal: {
    profileId: string;
    caller: BrowserCaller | undefined;
  }) => void;
  /** Called when a browser can have started. */
  readonly onUse?: () => void;
  readonly isProfileLocked?: (userDataDir: string) => Promise<boolean>;
  readonly openWindow?: typeof openSignInWindow;
  readonly logger?: BrowserPolicyLogger;
}

interface ProfileEntry {
  readonly browser: ProfileBrowser;
  launch?: BrowserProfileLaunch;
  /** The session of the last action. Page navigations are logged for it. */
  lastCaller?: BrowserCaller;
  signInWindow?: SignInWindow;
  /** True during an action, which can be about to start the browser. */
  running?: boolean;
  tail: Promise<unknown>;
}

/** A page that hangs must not block the policy check forever. */
const READ_URL_TIMEOUT_MS = 5_000;

export class BrowserProfileSessions {
  private readonly entries = new Map<string, ProfileEntry>();
  private stopped = false;

  constructor(private readonly deps: BrowserProfileSessionsDeps) {}

  /** @throws BrowserProfileInUseError while the user signs in. */
  assertAvailable(profileId: string): void {
    if (this.stopped) throw new Error('Ptah is closing.');
    if (this.entries.get(profileId)?.signInWindow) {
      throw new BrowserProfileInUseError(profileId);
    }
  }

  isConnected(profileId: string): boolean {
    return this.entries.get(profileId)?.browser.isConnected() ?? false;
  }

  /** True while a Chrome of an agent runs, starts or closes. */
  isActive(profileId: string): boolean {
    return this.entries.get(profileId)?.browser.activeProfileId() !== undefined;
  }

  hasActive(): boolean {
    return [...this.entries].some(
      ([id, entry]) => entry.running || this.isActive(id),
    );
  }

  isSignInOpen(profileId: string): boolean {
    return this.entries.get(profileId)?.signInWindow !== undefined;
  }

  /** Never starts a browser. Undefined when the URL cannot be read. */
  async currentUrl(profileId: string): Promise<string | undefined> {
    return this.readUrl(profileId, (browser) => browser.getCurrentUrl());
  }

  /**
   * {@link currentUrl}, and ties the running action to that document. Call it
   * only inside `run`, which ends the hold.
   */
  async holdPage(profileId: string): Promise<string | undefined> {
    return this.readUrl(profileId, (browser) => browser.holdPage());
  }

  private async readUrl(
    profileId: string,
    read: (browser: ProfileBrowser) => Promise<string | undefined>,
  ): Promise<string | undefined> {
    const browser = this.entries.get(profileId)?.browser;
    if (!browser) return undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      return await Promise.race([
        read(browser),
        new Promise<undefined>((resolve) => {
          timer = setTimeout(() => resolve(undefined), READ_URL_TIMEOUT_MS);
        }),
      ]);
    } finally {
      clearTimeout(timer);
    }
  }

  /**
   * Why Chrome shows its error page. The driver keeps the reason of a document
   * that the policy blocked and gives it once, with the next read of the page.
   */
  async blockedPageReason(profileId: string): Promise<string | undefined> {
    const entry = this.entries.get(profileId);
    if (!entry) return undefined;
    return this.exclusive(entry, async () =>
      entry.browser.isConnected()
        ? (await entry.browser.getContent()).error
        : undefined,
    );
  }

  /**
   * Runs `action` alone on the profile. `action` gets the launch settings of
   * `access`; a browser that runs with other settings is closed first.
   */
  async run<T>(
    access: BrowserProfileAccess,
    caller: BrowserCaller,
    action: (
      browser: ProfileBrowser,
      launch: BrowserProfileLaunch,
    ) => Promise<T>,
  ): Promise<T> {
    const { profileId } = access;
    const entry = this.entry(profileId);
    return this.exclusive(entry, async () => {
      this.assertAvailable(profileId);
      const launch = this.launchOf(access);
      if (
        entry.launch &&
        entry.browser.activeProfileId() !== undefined &&
        !sameProfileLaunch(entry.launch, launch)
      ) {
        await entry.browser.close();
      }
      if (launch.downloadDir) {
        await mkdir(launch.downloadDir, { recursive: true, mode: 0o700 });
      }
      entry.launch = launch;
      entry.lastCaller = caller;
      entry.running = true;
      this.deps.onUse?.();
      try {
        return await action(entry.browser, launch);
      } finally {
        entry.browser.releasePage();
        entry.running = false;
        this.deps.onUse?.();
      }
    });
  }

  /** Ends a running action too. Safe when no browser runs. */
  async close(profileId: string): Promise<void> {
    const entry = this.entries.get(profileId);
    if (!entry) return;
    await entry.browser.close();
    // An action that was running can start the browser again on a blank page.
    this.exclusive(entry, async () => {
      if (entry.browser.activeProfileId() !== undefined) {
        await entry.browser.close();
      }
    }).catch((error: unknown) => {
      this.deps.logger?.warn(
        `Browser profile ${profileId} was not closed again: ${error instanceof Error ? error.message : String(error)}`,
      );
    });
  }

  /** Closes each live browser that `wanted` does not want in its present form. */
  async closeUnwanted(
    wanted: (profileId: string) => BrowserProfileAccess | undefined,
  ): Promise<void> {
    await this.closeEach((profileId, entry) => {
      const access = wanted(profileId);
      return (
        !access ||
        (entry.launch !== undefined &&
          !sameProfileLaunch(entry.launch, this.launchOf(access)))
      );
    });
  }

  /** Closes every browser. No agent can open one after this. */
  async shutdown(): Promise<void> {
    this.stopped = true;
    await this.closeEach(() => true);
  }

  /**
   * Opens the profile for the user. The agent session is closed first, and no
   * agent can use the profile until the window is closed. Otherwise Chrome
   * would hand the window over to a browser that an agent controls.
   */
  async openSignIn(profileId: string, chromePath: string): Promise<void> {
    const entry = this.entry(profileId);
    this.assertAvailable(profileId);
    await entry.browser.close();
    await this.exclusive(entry, async () => {
      const userDataDir = this.directoryOf(profileId);
      await this.assertUnused(profileId, entry, true);
      await mkdir(userDataDir, { recursive: true, mode: 0o700 });
      const open = this.deps.openWindow ?? openSignInWindow;
      const window = await open({ chromePath, userDataDir });
      entry.signInWindow = window;
      window.closed.then(() => {
        if (entry.signInWindow === window) entry.signInWindow = undefined;
      });
    });
  }

  /** Deletes the directory of the profile and nothing else. */
  async erase(profileId: string): Promise<void> {
    const userDataDir = this.directoryOf(profileId);
    const entry = this.entry(profileId);
    await this.exclusive(entry, async () => {
      await this.assertUnused(profileId, entry, false);
      let stat;
      try {
        stat = await lstat(userDataDir);
      } catch (error: unknown) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') return;
        throw error;
      }
      const root = await realpath(this.deps.profilesRoot);
      if (
        !stat.isDirectory() ||
        (await realpath(userDataDir)) !== path.join(root, profileId)
      ) {
        throw new Error(
          'The profile folder is a link or not a folder. Ptah did not delete it.',
        );
      }
      await rm(userDataDir, { recursive: true });
    });
  }

  /** True when a Chrome process that Ptah does not track holds the profile. */
  async isLocked(profileId: string): Promise<boolean> {
    const check = this.deps.isProfileLocked ?? checkProfileLock;
    return check(this.directoryOf(profileId));
  }

  private async assertUnused(
    profileId: string,
    entry: ProfileEntry,
    closeAgentSession: boolean,
  ): Promise<void> {
    this.assertAvailable(profileId);
    if (entry.browser.activeProfileId() !== undefined) {
      if (!closeAgentSession) throw new BrowserProfileInUseError(profileId);
      await entry.browser.close();
    }
    if (await this.isLocked(profileId)) {
      throw new BrowserProfileInUseError(profileId);
    }
  }

  private async closeEach(
    select: (profileId: string, entry: ProfileEntry) => boolean,
  ): Promise<void> {
    const results = await Promise.allSettled(
      [...this.entries]
        .filter(
          ([id, entry]) =>
            (entry.running || this.isActive(id)) && select(id, entry),
        )
        .map(([id]) => this.close(id)),
    );
    for (const result of results) {
      if (result.status === 'rejected') {
        this.deps.logger?.warn(
          `A profile browser was not closed cleanly: ${String(result.reason)}`,
        );
      }
    }
  }

  private launchOf(access: BrowserProfileAccess): BrowserProfileLaunch {
    const { profileId: id, chromePath, profilePolicy } = access;
    return {
      id,
      userDataDir: this.directoryOf(id),
      ...(chromePath === '' ? {} : { chromePath }),
      allowDownloads: profilePolicy.allowDownloads,
      ...(profilePolicy.allowDownloads
        ? { downloadDir: path.join(this.deps.downloadsRoot, id) }
        : {}),
      allowDocumentRequest: (url, { popup }) =>
        this.deps.allowDocumentRequest(id, url, popup),
      onFrameNavigated: (url, { popup }) =>
        this.deps.onNavigated({
          url,
          popup,
          profileId: id,
          caller: this.entries.get(id)?.lastCaller,
        }),
      onCredentialFieldRefused: () =>
        this.deps.onCredentialFieldRefused?.({
          profileId: id,
          caller: this.entries.get(id)?.lastCaller,
        }),
    };
  }

  private directoryOf(profileId: string): string {
    // The pattern has no dot and no separator, so the result stays in the root.
    if (!BROWSER_PROFILE_ID_PATTERN.test(profileId)) {
      throw new Error('This is not a valid profile id.');
    }
    return path.join(this.deps.profilesRoot, profileId);
  }

  private entry(profileId: string): ProfileEntry {
    let entry = this.entries.get(profileId);
    if (!entry) {
      entry = { browser: this.deps.createBrowser(), tail: Promise.resolve() };
      this.entries.set(profileId, entry);
    }
    return entry;
  }

  private exclusive<T>(
    entry: ProfileEntry,
    action: () => Promise<T>,
  ): Promise<T> {
    const result = entry.tail.then(action);
    // The caller gets the rejection from `result`; the queue only needs order.
    entry.tail = result.then(
      () => undefined,
      () => undefined,
    );
    return result;
  }
}
