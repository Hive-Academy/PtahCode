import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  ElementRef,
  afterRenderEffect,
  computed,
  effect,
  inject,
  input,
  signal,
  untracked,
} from '@angular/core';
import {
  QueuedFollowUpStore,
  TabManagerService,
} from '@ptah-extension/chat-state';
import { BackgroundTaskStore } from '@ptah-extension/chat-streaming';
import type { TabState } from '@ptah-extension/chat-types';
import {
  AuthStateService,
  ClaudeRpcService,
  VSCodeService,
} from '@ptah-extension/core';
import {
  connectionDisplayName,
  sameStoredProvider,
  type SessionId,
} from '@ptah-extension/shared';
import {
  PtahButtonDirective,
  PtahRichSelectComponent,
  type PtahSelectOption,
} from '@ptah-extension/ui';
import { ArrowRightLeft, Gauge, LucideAngularModule } from 'lucide-angular';
import { SessionLoaderService } from '../../../services/chat-store/session-loader.service';
import {
  BACKGROUND_WORK_TEXT,
  hasBackgroundWork,
} from '../../../services/chat-store/background-work';
import { isTabBusyGenerating } from '../../../services/chat-store/tab-busy';
import {
  CARRY_OVER_CHECK_TIMEOUT_MS,
  ProviderCarryOverService,
} from '../../../services/provider-carry-over.service';
import {
  ProviderSwitchService,
  type ProviderSwitchChat,
  type ProviderSwitchOffer,
  type ProviderSwitchTarget,
} from '../../../services/provider-switch.service';
import { UsageLimitNoticeStore } from '../../../services/usage-limit-notice.store';

/** The host's answer to one check, valid only for the key it was asked for. */
interface CheckedOffer {
  readonly key: string;
  readonly target: ProviderSwitchTarget;
}

interface BannerView {
  readonly mode: 'changed' | 'limit';
  readonly title: string;
  /** The provider the primary button continues on, or null for no button. */
  readonly target: ProviderSwitchTarget | null;
  /** More than one choice: the usage-limit offer shows a select. */
  readonly choices: readonly PtahSelectOption<string>[];
  /** Same login family: the chat itself continues, so nothing is carried. */
  readonly inPlace: boolean;
  readonly note: string | null;
  readonly failure: string | null;
  readonly canRetryLoad: boolean;
  readonly dismissKey: string;
}

const PLATE = 'relative block px-4 border-t text-xs';
const ICON = 'w-3.5 h-3.5 flex-shrink-0';

export const QUEUED_FIRST_TEXT =
  'A queued message is waiting in this chat. Send it or withdraw it first.';

/** Per-instance suffix for the description id (one banner per chat view). */
let nextBannerId = 0;

/**
 * ProviderSwitchBannerComponent - offers to continue this tab's chat on
 * another provider (TASK_2026_2626). Two cases share one row:
 *
 * - `changed`: the workspace provider differs from the chat's stored one and
 *   the host says the chat can continue there;
 * - `limit`: the chat's last turn ended at the provider's usage limit. The
 *   connected providers are offered, and a choice changes the provider first.
 *
 * The parent shows it only while no turn runs, so it is created again at each
 * turn end and asks the host again then. Otherwise it asks when the tab, the
 * chat or the active provider changes. It never polls.
 */
@Component({
  selector: 'ptah-provider-switch-banner',
  standalone: true,
  imports: [LucideAngularModule, PtahButtonDirective, PtahRichSelectComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: {
    '(focusin)': 'onFocusIn()',
    '(focusout)': 'onFocusOut($event)',
  },
  template: `
    <!-- Always here, so a change of its text is announced. -->
    <p class="sr-only" role="status" data-testid="provider-switch-status">
      {{ announced() }}
    </p>
    @if (view(); as current) {
      <section
        [class]="tone().plate"
        data-glass-surface="plate"
        role="group"
        aria-label="Continue with another provider"
        [title]="description()"
        data-testid="provider-switch-banner"
        [attr.data-mode]="current.mode"
      >
        <div class="flex flex-wrap items-center gap-x-2 gap-y-1 py-2">
          <lucide-angular
            [img]="tone().icon"
            [class]="tone().iconClass"
            aria-hidden="true"
          />
          <p
            class="min-w-40 flex-1 break-words text-base-content"
            data-testid="provider-switch-title"
          >
            {{ runText() ?? current.title }}
          </p>
          <span class="sr-only" [id]="descriptionId">{{ description() }}</span>
          <div class="ml-auto flex max-w-full flex-wrap items-center gap-1">
            @if (current.choices.length > 1) {
              <ptah-select
                label="Provider to continue with"
                size="xs"
                class="w-44 max-w-full"
                [options]="current.choices"
                [value]="current.target?.providerId ?? null"
                [disabled]="busy()"
                (valueChange)="chosenId.set($event)"
                data-testid="provider-switch-select"
              />
            }
            @if (current.target; as target) {
              <button
                type="button"
                ptahButton
                variant="primary"
                size="xs"
                [busy]="busy()"
                [disabled]="!busy() && blockedText() !== null"
                [attr.aria-describedby]="
                  noteText() ? descriptionId + ' ' + noteId : descriptionId
                "
                (click)="onContinue(target)"
                data-testid="provider-switch-continue"
              >
                {{ current.inPlace ? 'Switch to' : 'Continue with' }}
                {{ target.providerName }}
              </button>
            }
            @if (current.canRetryLoad) {
              <button
                type="button"
                ptahButton
                variant="ghost"
                size="xs"
                (click)="loadOptions()"
                data-testid="provider-switch-reload"
              >
                Try again
              </button>
            }
            <button
              type="button"
              ptahButton
              variant="ghost"
              size="xs"
              [disabled]="busy()"
              (click)="onDismiss(current)"
              data-testid="provider-switch-dismiss"
            >
              Dismiss
            </button>
          </div>
          @if (noteText(); as note) {
            <p
              [id]="noteId"
              class="w-full break-words text-base-content-muted"
              data-testid="provider-switch-note"
            >
              {{ note }}
            </p>
          }
          @if (!busy() && current.failure) {
            <p
              class="w-full break-words text-error"
              role="alert"
              data-testid="provider-switch-failure"
            >
              {{ current.failure }}
            </p>
          }
        </div>
      </section>
    }
  `,
})
export class ProviderSwitchBannerComponent {
  /** The tab this view shows. */
  readonly tab = input.required<TabState | null>();

  private readonly auth = inject(AuthStateService);
  private readonly rpc = inject(ClaudeRpcService);
  private readonly vscode = inject(VSCodeService);
  private readonly tabs = inject(TabManagerService);
  private readonly sessions = inject(SessionLoaderService);
  private readonly followUps = inject(QueuedFollowUpStore);
  private readonly backgroundTasks = inject(BackgroundTaskStore);
  private readonly carryOver = inject(ProviderCarryOverService);
  private readonly limits = inject(UsageLimitNoticeStore);
  private readonly switcher = inject(ProviderSwitchService);
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);
  /** The chat pane, read while a control here has the focus; else null. */
  private focusedPane: Element | null = null;

  protected readonly descriptionId = `provider-switch-description-${nextBannerId++}`;
  protected readonly noteId = `${this.descriptionId}-note`;
  /** Set after the render, so the status region exists before its text. */
  protected readonly announced = signal('');
  protected readonly chosenId = signal<string | null>(null);
  private readonly checked = signal<CheckedOffer | null>(null);

  /** The chat on screen, with a stable identity while its messages change. */
  private readonly chat = computed<ProviderSwitchChat | null>(
    () => {
      const tab = this.tab();
      if (!tab?.claudeSessionId) return null;
      const workspacePath =
        this.tabs.findTabByIdAcrossWorkspaces(tab.id)?.workspacePath ??
        this.tabs.activeWorkspacePath ??
        this.vscode.config().workspaceRoot;
      if (!workspacePath) return null;
      return {
        tabId: tab.id,
        sessionId: tab.claudeSessionId,
        workspacePath,
        ...(tab.name ? { name: tab.name } : {}),
      };
    },
    {
      equal: (a, b) =>
        a?.tabId === b?.tabId &&
        a?.sessionId === b?.sessionId &&
        a?.workspacePath === b?.workspacePath &&
        a?.name === b?.name,
    },
  );

  private readonly idle = computed(() => {
    const tab = this.tab();
    return (
      tab?.status === 'loaded' &&
      !isTabBusyGenerating({
        status: tab.status,
        streamingState: tab.streamingState,
        isStreamingTab: this.tabs.isTabStreaming(tab.id),
      })
    );
  });

  /** The provider the chat was stored with; null when nothing names it. */
  private readonly storedProviderId = computed(() => {
    const sessionId = this.chat()?.sessionId;
    const row = this.sessions
      .sessions()
      .find((session) => session.id === sessionId);
    return row?.providerId ?? this.tab()?.providerId ?? null;
  });

  private readonly activeProviderId = computed(() =>
    this.auth.isLoaded() ? this.auth.activeProviderId() : null,
  );

  /** True: another provider. False: the same one. Null: not known here. */
  private readonly differs = computed<boolean | null>(() => {
    const stored = this.storedProviderId();
    const active = this.activeProviderId();
    return stored && active ? !sameStoredProvider(stored, active) : null;
  });

  /**
   * The login the chat runs on now, or null while it is not known. Of the two
   * Claude logins the active one counts, whichever started the chat.
   */
  private readonly currentProviderId = computed(() =>
    this.differs() === false
      ? this.activeProviderId()
      : (this.storedProviderId() ?? this.activeProviderId()),
  );

  /** The refusal banner shows this tab's own offer: never show two. */
  private readonly refusalOwnsTab = computed(() => {
    const tabId = this.chat()?.tabId;
    return !!tabId && this.auth.authRequiredBanner()?.origin?.tabId === tabId;
  });

  /**
   * What the host is asked about, or null for no question. An unknown stored
   * provider is asked too: only the host knows it then.
   */
  private readonly checkKey = computed(() => {
    const chat = this.chat();
    const active = this.activeProviderId();
    if (!chat || !active || !this.idle() || this.differs() === false) {
      return null;
    }
    if (this.refusalOwnsTab()) return null;
    return [
      chat.tabId,
      chat.sessionId,
      chat.workspacePath,
      this.storedProviderId() ?? '',
      active,
      this.tab()?.lastTurnStateRevision ?? '',
    ].join('|');
  });

  /** Identity of the usage limit the chat stopped at on its own provider. */
  private readonly limitKey = computed(() => {
    const tab = this.tab();
    const providerId = this.currentProviderId();
    if (!tab || !providerId || !this.idle() || this.differs() === true) {
      return null;
    }
    return this.limits.noticeKey(tab, providerId);
  });

  private readonly run = computed(() => {
    const tabId = this.chat()?.tabId;
    return tabId ? this.switcher.runFor(tabId) : null;
  });

  /** Holds the button from the click until the new chat is bound or over. */
  protected readonly busy = computed(() => {
    const chat = this.chat();
    return (
      this.run() !== null ||
      (!!chat &&
        (this.carryOver.isPending(chat.tabId) ||
          this.carryOver.isBusy(chat.sessionId)))
    );
  });

  private readonly queued = computed(() => {
    const chat = this.chat();
    return (
      !!chat && this.followUps.hasPendingForView(chat.tabId, chat.sessionId)
    );
  });

  /** Why the button is blocked: the switch would drop or stop this work. */
  protected readonly blockedText = computed(() => {
    const tab = this.tab();
    if (this.queued()) return QUEUED_FIRST_TEXT;
    return tab &&
      hasBackgroundWork(
        tab,
        this.backgroundTasks.tasksForSession(tab.claudeSessionId),
      )
      ? BACKGROUND_WORK_TEXT
      : null;
  });

  protected readonly runText = computed(() => {
    const run = this.run();
    if (run?.stage === 'checking') return 'Checking this chat…';
    if (run?.stage === 'changing') {
      return `Changing the provider to ${run.providerName}…`;
    }
    return this.busy() ? 'Starting a new chat in this tab…' : null;
  });

  protected readonly view = computed<BannerView | null>(() => {
    const chat = this.chat();
    if (!chat || this.refusalOwnsTab()) return null;
    const run = this.run();
    if (run) return this.runView(chat, run);
    if (!this.idle()) return null;
    return this.changedView(chat) ?? this.limitView(chat);
  });

  /** What the button's click does beyond its label, or why it is blocked. */
  protected readonly noteText = computed(() => {
    const view = this.view();
    if (!view) return null;
    return this.blockedText() ?? view.note;
  });

  protected readonly tone = computed(() =>
    this.view()?.mode === 'limit'
      ? {
          plate: `${PLATE} border-warning/30 bg-warning/5`,
          icon: Gauge,
          iconClass: `${ICON} text-warning`,
        }
      : {
          plate: `${PLATE} border-info/30 bg-info/5`,
          icon: ArrowRightLeft,
          iconClass: `${ICON} text-info`,
        },
  );

  /** Tooltip and accessible description: what a click sends, and to whom. */
  protected readonly description = computed(() => {
    const view = this.view();
    const name = view?.target?.providerName;
    if (!name) return '';
    if (view.inPlace)
      return `Changes the provider to ${name}. This chat stays.`;
    return (
      `Sends this conversation's text to ${name} to start a new chat in this ` +
      'tab. Tool input, tool output and attachments are not sent, and known ' +
      'secrets are redacted. The old chat stays in your session list.'
    );
  });

  constructor() {
    effect(() => {
      const key = this.checkKey();
      untracked(() => {
        if (key) void this.check(key);
      });
    });
    effect(() => {
      if (this.limitKey()) untracked(() => this.loadOptions());
    });
    afterRenderEffect(() => {
      const view = this.view();
      this.announced.set(view ? (this.runText() ?? view.title) : '');
      this.keepFocus();
    });
    // Deferred: the parent takes the row off the page around this hook.
    inject(DestroyRef).onDestroy(() => queueMicrotask(() => this.keepFocus()));
  }

  protected onFocusIn(): void {
    this.focusedPane = this.host.nativeElement.closest('ptah-chat-view');
  }

  /** A removed control can also send this event: `keepFocus` runs before the check. */
  protected onFocusOut(event: FocusEvent): void {
    const left = event.target;
    queueMicrotask(() => {
      const { nativeElement } = this.host;
      const active = nativeElement.ownerDocument.activeElement;
      // Still connected and not active: the user moved the focus away.
      if (
        left instanceof Node &&
        left.isConnected &&
        !nativeElement.contains(active)
      ) {
        this.focusedPane = null;
      }
    });
  }

  /** When the focused control is gone, focus the next button or the composer. */
  private keepFocus(): void {
    const { nativeElement } = this.host;
    const { activeElement, body } = nativeElement.ownerDocument;
    if (!this.focusedPane || activeElement !== body) return;
    const next =
      (nativeElement.isConnected
        ? nativeElement.querySelector<HTMLElement>('button:not([disabled])')
        : null) ??
      this.focusedPane.querySelector<HTMLElement>('ptah-chat-input textarea');
    this.focusedPane = null;
    next?.focus({ preventScroll: true });
  }

  protected loadOptions(): void {
    void this.switcher.loadOptions();
  }

  protected onContinue(target: ProviderSwitchTarget): void {
    const chat = this.chat();
    const view = this.view();
    if (!chat || !view || this.busy() || this.blockedText()) return;
    if (view.mode === 'limit') {
      const current = this.currentProviderId();
      if (!current) return;
      void this.switcher.changeProviderAndContinue(
        chat,
        target,
        { providerId: current, providerName: this.providerName(current) },
        view.dismissKey,
      );
    } else {
      void this.switcher.continueOnActive(chat, target);
    }
  }

  protected onDismiss(view: BannerView): void {
    const tabId = this.chat()?.tabId;
    if (tabId) this.switcher.dismiss(tabId, view.dismissKey);
  }

  private async check(key: string): Promise<void> {
    const chat = this.chat();
    if (!chat) return;
    try {
      const result = await this.rpc.call(
        'chat:carry-over-check',
        { sessionId: chat.sessionId, workspacePath: chat.workspacePath },
        { timeout: CARRY_OVER_CHECK_TIMEOUT_MS },
      );
      if (this.checkKey() !== key) return;
      this.checked.set(
        result.isSuccess() && result.data.eligible
          ? {
              key,
              target: {
                providerId: result.data.providerId,
                providerName: result.data.providerName,
              },
            }
          : null,
      );
    } catch (error) {
      // degradation-audit: reported — a failed check shows no offer; the next provider, tab or turn change asks again.
      console.warn('[ProviderSwitchBanner] carry-over check failed', {
        error: error instanceof Error ? error.name : typeof error,
      });
    }
  }

  /** Fixed while a switch runs, so the row does not change under the user. */
  private runView(
    chat: ProviderSwitchChat,
    target: ProviderSwitchTarget,
  ): BannerView {
    return {
      mode: 'changed',
      title: '',
      target,
      choices: [],
      inPlace: false,
      note: null,
      failure: null,
      canRetryLoad: false,
      dismissKey: dismissKeyFor(chat, target.providerId),
    };
  }

  private changedView(chat: ProviderSwitchChat): BannerView | null {
    const checked = this.checked();
    const failure = this.failure('changed');
    const offered =
      checked !== null && checked.key === this.checkKey()
        ? checked.target
        : null;
    // After a failed start the offer stays for a retry, even when the host
    // no longer calls the chat eligible. It never outlives the provider.
    const target =
      offered ??
      (failure &&
      this.differs() !== false &&
      failure.target.providerId === this.activeProviderId()
        ? failure.target
        : null);
    if (!target) return null;
    const dismissKey = dismissKeyFor(chat, target.providerId);
    if (this.switcher.isDismissed(dismissKey)) return null;
    const stored = this.storedProviderId();
    const used = stored ? this.providerName(stored) : 'another provider';
    return {
      mode: 'changed',
      title: `This chat used ${used}. Continue with ${target.providerName}?`,
      target,
      choices: [],
      inPlace: false,
      note: null,
      failure:
        failure?.target.providerId === target.providerId ? failure.text : null,
      canRetryLoad: false,
      dismissKey,
    };
  }

  private limitView(chat: ProviderSwitchChat): BannerView | null {
    const limitKey = this.limitKey();
    const currentId = this.currentProviderId();
    if (!limitKey || !currentId) return null;
    const dismissKey = `${chat.tabId}|limit|${limitKey}`;
    if (this.switcher.isDismissed(dismissKey)) return null;
    const options = this.switcher.optionsFor(currentId);
    const target =
      options.targets.find((o) => o.providerId === this.chosenId()) ??
      options.targets[0] ??
      null;
    const usable = options.status === 'ready' ? target : null;
    const reached = `${this.providerName(currentId)} reported a usage limit.`;
    const title =
      options.status === 'loading'
        ? `${reached} Looking for your other providers…`
        : options.status === 'error'
          ? `${reached} Couldn't load your other providers.`
          : usable
            ? `${reached} Continue with another provider?`
            : `${reached} No other provider is connected. Connect one in Settings.`;
    const where =
      options.scope === 'workspace'
        ? 'for this whole workspace and ends its running chat sessions'
        : 'in every workspace and ends the running chat sessions there';
    return {
      mode: 'limit',
      title,
      target: usable,
      choices: usable
        ? options.targets.map((o) => ({
            value: o.providerId,
            label: o.providerName,
          }))
        : [],
      inPlace: !!usable && sameStoredProvider(currentId, usable.providerId),
      note:
        usable && options.scope ? `This changes the provider ${where}.` : null,
      failure: this.failure('limit')?.text ?? null,
      canRetryLoad: options.status === 'error',
      dismissKey,
    };
  }

  private failure(offer: ProviderSwitchOffer) {
    const tab = this.tab();
    return tab && this.switcher.failureFor(tab, offer);
  }

  private providerName(id: string): string {
    return (
      connectionDisplayName(id) ??
      this.auth.availableProviders().find((entry) => entry.id === id)?.name ??
      this.auth.customEntry(id)?.name ??
      id
    );
  }
}

/** Per tab, chat and target provider: another provider offers again. */
function dismissKeyFor(
  chat: Pick<ProviderSwitchChat, 'tabId'> & { readonly sessionId: SessionId },
  providerId: string,
): string {
  return `${chat.tabId}|${chat.sessionId}|${providerId}`;
}
