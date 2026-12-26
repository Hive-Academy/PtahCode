/**
 * ProviderSwitchService - the actions and per-tab state behind the
 * "Continue with <provider>" banner (TASK_2026_2626).
 *
 * It owns no launch: `ProviderCarryOverService.tryCompact` starts the new
 * chat, so tab binding, recovery and the in-flight rules stay in one place.
 * This service adds what comes before it (the provider change after a usage
 * limit) and what the banner must remember while its view is torn down:
 * the running step, the last failure and the dismissals, all by tab.
 *
 * Reached only from the deferred banner, so it stays out of the initial
 * bundle. No timers, no polling.
 */
import {
  Injectable,
  computed,
  inject,
  linkedSignal,
  signal,
} from '@angular/core';
import {
  ClaudeRpcService,
  ProvidersSettingsStateService,
  defaultMainConnectionTarget,
  mainConnectionTargetWritable,
  type ProvidersEditContext,
} from '@ptah-extension/core';
import {
  QueuedFollowUpStore,
  TabManagerService,
} from '@ptah-extension/chat-state';
import { BackgroundTaskStore } from '@ptah-extension/chat-streaming';
import type { TabState } from '@ptah-extension/chat-types';
import {
  sameStoredProvider,
  type SessionId,
  type SettingScope,
} from '@ptah-extension/shared';
import {
  mainAgentDriverId,
  mainAgentProviderOptions,
} from '../settings/providers/main-agent-options';
import { ActionBannerService } from './action-banner.service';
import {
  visibleTurnsOf,
  type CarryOverVisibleTurns,
} from './carry-over-visible-turns';
import {
  BACKGROUND_WORK_TEXT,
  hasBackgroundWork,
} from './chat-store/background-work';
import { isTabBusyGenerating } from './chat-store/tab-busy';
import {
  CARRY_OVER_BUSY_TEXT,
  CARRY_OVER_CHECK_TIMEOUT_MS,
  CARRY_OVER_IN_FLIGHT_TEXT,
  CARRY_OVER_NOTICE_MS,
  CARRY_OVER_START_FAILED_TEXT,
  ProviderCarryOverService,
  type CarryOverCompactResult,
} from './provider-carry-over.service';
import { PromptDeliveryStore } from './prompt-delivery.store';
import { lastPromptId } from './usage-limit-notice.store';
import { sameWorkspaceRoot } from './workspace-root';

/** A provider this chat can continue on. */
export interface ProviderSwitchTarget {
  readonly providerId: string;
  readonly providerName: string;
}

/** The chat a switch is asked for. */
export interface ProviderSwitchChat {
  readonly tabId: string;
  readonly sessionId: SessionId;
  readonly workspacePath: string;
  readonly name?: string;
}

export interface ProviderSwitchRun extends ProviderSwitchTarget {
  /**
   * `checking`: the host reads whether the old chat can move at all.
   * `changing`: the workspace provider is being saved.
   */
  readonly stage: 'checking' | 'changing' | 'starting';
}

/** The banner offer a failure belongs to; another offer never shows it. */
export type ProviderSwitchOffer = 'changed' | 'limit';

interface ProviderSwitchProblem {
  readonly text: string;
  readonly offer: ProviderSwitchOffer;
  /** Name of the provider to go back to, once a change was saved. */
  readonly changedFrom?: string;
}

export interface ProviderSwitchFailure extends ProviderSwitchProblem {
  readonly sessionId: SessionId;
  readonly target: ProviderSwitchTarget;
  /** The chat's newest prompt at the failure: a later prompt ends it. */
  readonly promptId: string | null;
}

/** What a provider change writes to, read at the click. */
interface ProviderSwitchEdit {
  readonly scope: SettingScope;
  readonly context: ProvidersEditContext;
}

/** The connected providers a chat at its usage limit can continue on. */
export interface ProviderSwitchOptions {
  readonly status: 'loading' | 'error' | 'ready';
  readonly targets: readonly ProviderSwitchTarget[];
  /** Where the change applies; null until the host named it. */
  readonly scope: 'workspace' | 'everywhere' | null;
}

export const PROVIDER_SWITCH_CHAT_BUSY_TEXT =
  'This chat has new work. Wait for it to finish, then try again.';

export const PROVIDER_SWITCH_SAVING_TEXT =
  'Another settings change is being saved. Try again in a moment.';

export function providerSwitchCheckFailedText(name: string): string {
  return `Couldn't check whether this chat can continue with ${name}. Try again.`;
}

export function providerSwitchNotEligibleText(name: string): string {
  return `This chat can't continue with ${name} now. Check that ${name} is signed in, then try again.`;
}

export const PROVIDER_SWITCH_CANNOT_MOVE_TEXT =
  "This chat can't move to another provider. The provider is unchanged.";

export const PROVIDER_SWITCH_SOURCE_CHECK_FAILED_TEXT =
  "Couldn't check whether this chat can move. The provider is unchanged. Try again.";

export const PROVIDER_SWITCH_OTHER_WORKSPACE_TEXT =
  "This chat's workspace is not the active one. The provider is unchanged. Open the chat's workspace, then try again.";

/** After a saved change, a failed start must not read as "nothing changed". */
export function providerChangedLaunchFailedText(
  name: string,
  previousName: string,
  reason: string | null,
): string {
  return (
    `The provider is now ${name}, but the new chat didn't start. The old chat is still here. ` +
    `${reason ?? 'Try again.'} To go back to ${previousName}, change the provider in Settings.`
  );
}

export function providerChangeFailedText(name: string): string {
  return `Couldn't change the provider to ${name}. This chat is unchanged.`;
}

export function providerChangeUnconfirmedText(name: string): string {
  return `Couldn't confirm the change to ${name}. Check the provider in Settings, then try again.`;
}

export function providerChangedInPlaceText(name: string): string {
  return `Now using ${name}. You can continue in this chat.`;
}

@Injectable({ providedIn: 'root' })
export class ProviderSwitchService {
  private readonly rpc = inject(ClaudeRpcService);
  private readonly carryOver = inject(ProviderCarryOverService);
  private readonly tabs = inject(TabManagerService);
  private readonly followUps = inject(QueuedFollowUpStore);
  private readonly settings = inject(ProvidersSettingsStateService);
  private readonly actionBanner = inject(ActionBannerService);
  private readonly delivery = inject(PromptDeliveryStore);
  private readonly backgroundTasks = inject(BackgroundTaskStore);

  private readonly runs = signal<ReadonlyMap<string, ProviderSwitchRun>>(
    new Map(),
  );
  /** Runs that handed over to a launch; shown while that launch is pending. */
  private readonly launched = signal<ReadonlyMap<string, ProviderSwitchRun>>(
    new Map(),
  );
  private readonly failures = signal<
    ReadonlyMap<string, ProviderSwitchFailure>
  >(new Map());
  /** Dismissed offer keys, with their tab, so a closed tab's keys can go. */
  private readonly dismissals = signal<ReadonlyMap<string, string>>(new Map());

  private readonly settingsStatus = computed<'loading' | 'error' | 'ready'>(
    () => {
      const sections = [
        this.settings.connections(),
        this.settings.route(),
        this.settings.scopes(),
        this.settings.mainSources(),
      ];
      if (sections.some((section) => section.status === 'error')) {
        return 'error';
      }
      return sections.every((section) => section.status === 'ready')
        ? 'ready'
        : 'loading';
    },
  );

  /** The last known target of a change, kept while its section reloads. */
  private readonly target = linkedSignal<
    SettingScope | null,
    SettingScope | null
  >({
    source: () => defaultMainConnectionTarget(this.settings),
    computation: (next, previous) => next ?? previous?.value ?? null,
  });

  private loading: Promise<void> | null = null;

  /** The tab's switch, from the click until its new chat is bound or over. */
  runFor(tabId: string): ProviderSwitchRun | null {
    const launched = this.carryOver.isPending(tabId)
      ? this.launched().get(tabId)
      : undefined;
    return this.runs().get(tabId) ?? launched ?? null;
  }

  /** The failure of this offer, for the chat's current prompt only. */
  failureFor(
    tab: Pick<TabState, 'id' | 'claudeSessionId' | 'messages'>,
    offer: ProviderSwitchOffer,
  ): ProviderSwitchFailure | null {
    const failure = this.failures().get(tab.id);
    return failure?.offer === offer &&
      failure.sessionId === tab.claudeSessionId &&
      failure.promptId === lastPromptId(tab.messages)
      ? failure
      : null;
  }

  isDismissed(key: string): boolean {
    return this.dismissals().has(key);
  }

  dismiss(tabId: string, key: string): void {
    this.setFailure(tabId, null);
    this.dismissals.update((current) => {
      const open = [...current].filter(([, tab]) =>
        this.tabs.findTabByIdAcrossWorkspaces(tab),
      );
      return new Map([...open, [key, tabId]]);
    });
  }

  /**
   * Read the connected providers for a usage-limit offer, unless they are
   * already here. Several banners share one read.
   */
  loadOptions(): Promise<void> {
    if (this.settingsStatus() === 'ready') return Promise.resolve();
    this.loading ??= this.settings.open().finally(() => {
      this.loading = null;
    });
    return this.loading;
  }

  /** The connected providers other than `currentProviderId`. */
  optionsFor(currentProviderId: string | null): ProviderSwitchOptions {
    const route = this.settings.route().data;
    const targets = mainAgentProviderOptions(
      this.settings.connections().data ?? [],
      route?.providers ?? [],
      mainAgentDriverId(route),
    )
      .filter((option) => option.eligible && option.id !== currentProviderId)
      .map(({ id, name }) => ({ providerId: id, providerName: name }));
    const status = this.settingsStatus();
    const target = this.target();
    return {
      // A reload keeps the list that is already on screen.
      status:
        status === 'loading' && targets.length > 0 && target ? 'ready' : status,
      targets,
      scope: target && (target === 'workspace' ? 'workspace' : 'everywhere'),
    };
  }

  /** Continue the chat on the provider that is already active. */
  async continueOnActive(
    chat: ProviderSwitchChat,
    target: ProviderSwitchTarget,
  ): Promise<void> {
    const tab = this.tabOf(chat);
    const failure = tab && this.failureFor(tab, 'changed');
    // A retry after a saved change: the way back stays in the text.
    const changedFrom =
      failure?.target.providerId === target.providerId
        ? failure.changedFrom
        : undefined;
    await this.run(chat, target, 'starting', 'changed', () =>
      changedFrom
        ? this.launchAfterChange(chat, target, changedFrom)
        : this.launch(chat, target),
    );
  }

  /**
   * Change the workspace provider, then continue the chat on it. A chat that
   * cannot move, or a failed change, launches nothing and changes nothing.
   * `current` is the provider that is left; `limitKey` is the dismiss key of
   * the offer that was accepted.
   */
  async changeProviderAndContinue(
    chat: ProviderSwitchChat,
    target: ProviderSwitchTarget,
    current: ProviderSwitchTarget,
    limitKey: string,
  ): Promise<void> {
    // The two Claude logins resume each other's chats: nothing to carry.
    const inPlace = sameStoredProvider(current.providerId, target.providerId);
    const stage = inPlace ? 'changing' : 'checking';
    await this.run(chat, target, stage, 'limit', async () => {
      // Read at the click: a later workspace switch must not redirect it.
      let edit = this.readEdit();
      if (!edit) {
        await this.loadOptions();
        edit = this.readEdit();
      }
      if (!edit) return providerChangeFailedText(target.providerName);
      if (!this.isWorkspaceActive(chat, edit)) {
        return PROVIDER_SWITCH_OTHER_WORKSPACE_TEXT;
      }
      if (!inPlace) {
        const refusal = await this.checkSource(chat);
        if (refusal) return refusal;
        this.setRun(chat.tabId, { ...target, stage: 'changing' });
      }
      await this.loadOptions();
      // Nothing may be awaited between these checks and the write.
      if (!this.isIdle(chat)) return this.busyText(chat);
      if (!this.isWorkspaceActive(chat, edit)) {
        return PROVIDER_SWITCH_OTHER_WORKSPACE_TEXT;
      }
      // Read before the change: it ends the workspace's running sessions.
      const visibleTurns = visibleTurnsOf(this.tabOf(chat)?.messages, (id) =>
        this.delivery.isDelivered(id),
      );
      const change = await this.changeProvider(chat, target, edit);
      if (change.failure) return change.failure;
      if (inPlace) {
        // The limit belongs to the login that was left. A later one has its
        // own key and shows again.
        this.dismiss(chat.tabId, limitKey);
        this.actionBanner.showInfo(
          providerChangedInPlaceText(target.providerName),
          chat.tabId,
          CARRY_OVER_NOTICE_MS,
        );
        return null;
      }
      this.setRun(chat.tabId, { ...target, stage: 'starting' });
      return this.launchAfterChange(
        chat,
        target,
        current.providerName,
        visibleTurns,
        // Without the new provider on screen, only the limit offer is there.
        change.shown ? 'changed' : 'limit',
      );
    });
  }

  /** Ask about the old chat only: the new provider is not active yet. */
  private async checkSource(chat: ProviderSwitchChat): Promise<string | null> {
    try {
      const result = await this.rpc.call(
        'chat:carry-over-check',
        {
          sessionId: chat.sessionId,
          workspacePath: chat.workspacePath,
          sourceOnly: true,
        },
        { timeout: CARRY_OVER_CHECK_TIMEOUT_MS },
      );
      if (!result.isSuccess()) return PROVIDER_SWITCH_SOURCE_CHECK_FAILED_TEXT;
      return result.data.eligible ? null : PROVIDER_SWITCH_CANNOT_MOVE_TEXT;
    } catch (error) {
      // degradation-audit: reported — the banner shows the fixed text, and the provider stays as it is.
      console.warn('[ProviderSwitch] source check failed', {
        error: error instanceof Error ? error.name : typeof error,
      });
      return PROVIDER_SWITCH_SOURCE_CHECK_FAILED_TEXT;
    }
  }

  /** The launch after a saved change: its failure names both providers. */
  private async launchAfterChange(
    chat: ProviderSwitchChat,
    target: ProviderSwitchTarget,
    changedFrom: string,
    visibleTurns?: CarryOverVisibleTurns,
    offer: ProviderSwitchOffer = 'changed',
  ): Promise<ProviderSwitchProblem | null> {
    let started = false;
    let reason: string | null = null;
    try {
      if (this.isIdle(chat)) {
        const result = await this.tryLaunch(chat, visibleTurns);
        // Still pending: the launch may yet bind, so it has not failed.
        started =
          this.carryOver.isPending(chat.tabId) ||
          (typeof result === 'object' && result.success);
        reason = this.failureText(chat, target, result);
      } else {
        reason = this.busyText(chat);
      }
    } catch (error) {
      // degradation-audit: reported — the banner says that the provider changed and that the start failed.
      console.warn('[ProviderSwitch] launch failed', {
        error: error instanceof Error ? error.name : typeof error,
      });
    }
    return started
      ? null
      : {
          text: providerChangedLaunchFailedText(
            target.providerName,
            changedFrom,
            reason,
          ),
          offer,
          changedFrom,
        };
  }

  /** One run per tab: a second click while one runs does nothing. */
  private async run(
    chat: ProviderSwitchChat,
    target: ProviderSwitchTarget,
    stage: ProviderSwitchRun['stage'],
    offer: ProviderSwitchOffer,
    work: () => Promise<string | ProviderSwitchProblem | null>,
  ): Promise<void> {
    const { tabId } = chat;
    if (this.runs().has(tabId) || this.carryOver.isPending(tabId)) return;
    this.setFailure(tabId, null);
    if (!this.isIdle(chat)) {
      this.fail(chat, target, { text: this.busyText(chat), offer });
      return;
    }
    this.setRun(tabId, { ...target, stage });
    let problem: string | ProviderSwitchProblem | null;
    try {
      problem = await work();
    } catch (error) {
      // degradation-audit: reported — logged by class name; the banner shows the fixed failure text and offers a retry.
      console.warn('[ProviderSwitch] switch failed', {
        tabId,
        error: error instanceof Error ? error.name : typeof error,
      });
      problem = CARRY_OVER_START_FAILED_TEXT;
    } finally {
      this.setRun(tabId, null);
    }
    if (problem) {
      this.fail(
        chat,
        target,
        typeof problem === 'string' ? { text: problem, offer } : problem,
      );
    }
  }

  /** The write scope and context as they are now; null while not loaded. */
  private readEdit(): ProviderSwitchEdit | null {
    const scope = defaultMainConnectionTarget(this.settings);
    const context = this.settings.reviewContext();
    return scope && context ? { scope, context } : null;
  }

  /** The change was read in the chat's workspace, and that one is active. */
  private isWorkspaceActive(
    chat: ProviderSwitchChat,
    { context }: ProviderSwitchEdit,
  ): boolean {
    const active = this.tabs.activeWorkspacePath ?? chat.workspacePath;
    return (
      context.activePath !== null &&
      sameWorkspaceRoot(context.activePath, chat.workspacePath) &&
      sameWorkspaceRoot(active, chat.workspacePath)
    );
  }

  /**
   * Save the workspace provider as Settings does. `shown` is false when the
   * change was saved but the active provider could not be read again.
   */
  private async changeProvider(
    chat: ProviderSwitchChat,
    { providerId, providerName }: ProviderSwitchTarget,
    edit: ProviderSwitchEdit,
  ): Promise<{ failure: string | null; shown: boolean }> {
    const failed = (failure: string) => ({ failure, shown: false });
    if (!mainConnectionTargetWritable(this.settings, edit.scope)) {
      return failed(providerChangeFailedText(providerName));
    }
    const { started, selectionReread } = await this.settings.activateConnection(
      providerId,
      edit.scope,
      edit.context,
    );
    if (!started) return failed(PROVIDER_SWITCH_SAVING_TEXT);
    const { status } = this.settings.commit();
    if (status === 'saved') {
      return { failure: null, shown: selectionReread !== 'failed' };
    }
    if (status === 'unconfirmed') {
      return failed(providerChangeUnconfirmedText(providerName));
    }
    // The save re-reads the workspace itself and refuses another one.
    return failed(
      status === 'blocked' && !this.isWorkspaceActive(chat, edit)
        ? PROVIDER_SWITCH_OTHER_WORKSPACE_TEXT
        : providerChangeFailedText(providerName),
    );
  }

  private async launch(
    chat: ProviderSwitchChat,
    target: ProviderSwitchTarget,
  ): Promise<string | null> {
    return this.failureText(chat, target, await this.tryLaunch(chat));
  }

  private tryLaunch(
    chat: ProviderSwitchChat,
    visibleTurns?: CarryOverVisibleTurns,
  ): Promise<CarryOverCompactResult> {
    return this.carryOver.tryCompact({
      ...chat,
      ...(visibleTurns ? { visibleTurns } : {}),
      canLaunch: () => this.isIdle(chat),
    });
  }

  private failureText(
    chat: ProviderSwitchChat,
    { providerName }: ProviderSwitchTarget,
    result: CarryOverCompactResult,
  ): string | null {
    // The launch still holds the tab: the banner stays busy until it is over.
    if (this.carryOver.isPending(chat.tabId)) return null;
    if (result === 'busy') {
      return this.isIdle(chat)
        ? CARRY_OVER_IN_FLIGHT_TEXT
        : this.busyText(chat);
    }
    if (result === 'check-failed') {
      return providerSwitchCheckFailedText(providerName);
    }
    if (result === 'not-eligible') {
      return providerSwitchNotEligibleText(providerName);
    }
    if (result.success || result.errorAlreadyShown) return null;
    if (result.error === CARRY_OVER_BUSY_TEXT) return CARRY_OVER_IN_FLIGHT_TEXT;
    return result.error ?? CARRY_OVER_START_FAILED_TEXT;
  }

  /**
   * The tab still shows this chat, no turn runs in it and nothing waits to be
   * sent to it. A queued follow-up belongs to the old chat, so it goes first.
   */
  private isIdle(chat: ProviderSwitchChat): boolean {
    const tab = this.tabOf(chat);
    return (
      tab?.status === 'loaded' &&
      !isTabBusyGenerating({
        status: tab.status,
        streamingState: tab.streamingState,
        isStreamingTab: this.tabs.isTabStreaming(chat.tabId),
      }) &&
      !this.hasBackgroundWork(chat) &&
      !this.followUps.hasPendingForView(chat.tabId, chat.sessionId)
    );
  }

  /** The new chat ends the old session, and its background work with it. */
  private hasBackgroundWork(chat: ProviderSwitchChat): boolean {
    const tab = this.tabOf(chat);
    return (
      !!tab &&
      hasBackgroundWork(
        tab,
        this.backgroundTasks.tasksForSession(chat.sessionId),
      )
    );
  }

  private busyText(chat: ProviderSwitchChat): string {
    return this.hasBackgroundWork(chat)
      ? BACKGROUND_WORK_TEXT
      : PROVIDER_SWITCH_CHAT_BUSY_TEXT;
  }

  private tabOf(chat: ProviderSwitchChat) {
    const tab = this.tabs.findTabByIdAcrossWorkspaces(chat.tabId)?.tab;
    return tab?.claudeSessionId === chat.sessionId ? tab : undefined;
  }

  /** The one place a switch starts and ends: sends wait for as long. */
  private setRun(tabId: string, run: ProviderSwitchRun | null): void {
    if (run === null) {
      const last = this.carryOver.isPending(tabId)
        ? (this.runs().get(tabId) ?? null)
        : null;
      this.launched.update((current) => withEntry(current, tabId, last));
    }
    this.carryOver.setSwitching(tabId, run !== null);
    this.runs.update((current) => withEntry(current, tabId, run));
  }

  private fail(
    chat: ProviderSwitchChat,
    target: ProviderSwitchTarget,
    problem: ProviderSwitchProblem,
  ): void {
    const tab = this.tabOf(chat);
    // A closed tab, or one that shows another chat, has no offer to explain.
    this.setFailure(
      chat.tabId,
      tab
        ? {
            ...problem,
            sessionId: chat.sessionId,
            target,
            promptId: lastPromptId(tab.messages),
          }
        : null,
    );
  }

  private setFailure(
    tabId: string,
    failure: ProviderSwitchFailure | null,
  ): void {
    this.failures.update((current) => withEntry(current, tabId, failure));
  }
}

function withEntry<T>(
  current: ReadonlyMap<string, T>,
  key: string,
  value: T | null,
): ReadonlyMap<string, T> {
  if (value === null && !current.has(key)) return current;
  const next = new Map(current);
  if (value === null) next.delete(key);
  else next.set(key, value);
  return next;
}
