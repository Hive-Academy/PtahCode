import {
  computed,
  DestroyRef,
  effect,
  inject,
  Injectable,
  signal,
  untracked,
} from '@angular/core';
import {
  BotTabStateStore,
  CommandCenterSendLockService,
  TabManagerService,
  type TerminalTurnPulse,
  VoiceOwnerService,
  type VoiceReleaseReason,
} from '@ptah-extension/chat-state';
import { QUEUED_STREAMING_STATE } from '@ptah-extension/chat-streaming';
import {
  AppStateManager,
  ClaudeRpcService,
  type CommandMicMode,
  VSCodeService,
} from '@ptah-extension/core';
import {
  type DraftSource,
  isMicOpen,
  replyExcerpt,
  SpeechStreamLedger,
  type SubmitDraftResult,
  summarizeVoiceProviders,
  voicePrivacyOf,
  type VoiceProviderReadiness,
  scopeAnd,
  voiceReplySource,
} from '@ptah-extension/live-voice';
import { stripSpokenBlock } from '@ptah-extension/shared';
import type { StreamingState, TabState } from '@ptah-extension/chat-types';
import { ChatStore } from '../chat.store';
import { fileForSend, imageForSend } from '../composer-attachments.service';
import {
  type ComposerDraft,
  ComposerDraftStore,
} from '../composer-draft.store';
import { ComposerRestoreService } from '../composer-restore.service';
import {
  BOT_ROLLOVER_COMMAND,
  SessionFolderUnavailableStore,
} from '../message-sender.service';
import { CloudSpeechConsentService } from './cloud-speech-consent.service';
import { ChatVoiceSession } from './chat-voice-session';

/** The mounted composer of a tab. Without one, the registry uses the stored draft. */
export interface ChatVoiceComposer {
  /**
   * Sends `text` with the composer's attachments. `source` is 'voice' when the
   * draft holds transcribed speech. False: nothing was sent.
   */
  send(text: string, source: DraftSource): Promise<boolean>;
  /** Takes the draft back when its voice session is gone. */
  takeDraft(text: string): void;
  /** Some speech of an ended voice session could not be transcribed. */
  reportLostWords(): void;
  /** A send for this tab took these attachments from the stored draft. */
  dropAttachments(sent: Pick<ComposerDraft, 'files' | 'images'>): void;
  /** Whether the user sees this composer; reads signals. Absent: always. */
  visible?(): boolean;
}

export type ChatVoiceStart = 'on' | 'no-provider' | 'send-locked' | 'cancelled';

const INFO_TOAST_MS = 4000;

/** Scripts in which a word follows a word without a space. */
const NO_SPACE_SCRIPT =
  /^[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Thai}]/u;

/**
 * The spoken words continue the stored text: they start with it, and the next
 * character starts a new word ("use" is not the start of "user guide"). Scripts
 * that are written without spaces always count as a new word.
 */
function wordsBuildOn(words: string, stored?: string): boolean {
  const prefix = stored?.trim();
  if (!prefix) return true;
  const start = words.trim();
  if (!start.startsWith(prefix)) return false;
  const next = start.slice(prefix.length);
  if (NO_SPACE_SCRIPT.test(next)) return true;
  return !/^[\p{L}\p{N}\p{M}'’]/u.test(next);
}
/** Shown when a tap to listen waits for the send that still runs. */
const LISTEN_AFTER_SEND = 'Ptah listens when the message is sent.';

/**
 * Live voice for chat sessions. It outlives every composer, so speech goes on
 * while the user views another tab, but the microphone closes when its tab is
 * left. At most one tab has live voice on. Only the microphone mode is
 * remembered, so every tab reads off after a restart.
 */
@Injectable({ providedIn: 'root' })
export class ChatVoiceRegistry {
  private readonly tabs = inject(TabManagerService);
  private readonly queued = inject(QUEUED_STREAMING_STATE, {
    optional: true,
  });
  private readonly chat = inject(ChatStore);
  private readonly rpc = inject(ClaudeRpcService);
  private readonly voiceOwner = inject(VoiceOwnerService);
  private readonly sendLock = inject(CommandCenterSendLockService);
  private readonly drafts = inject(ComposerDraftStore);
  private readonly restore = inject(ComposerRestoreService);
  private readonly consent = inject(CloudSpeechConsentService);
  private readonly folders = inject(SessionFolderUnavailableStore);
  private readonly botState = inject(BotTabStateStore);
  private readonly appState = inject(AppStateManager, { optional: true });

  private readonly host = inject(VSCodeService);
  /** Live voice needs the Electron host. */
  public readonly available = this.host.isElectron;
  /** A paired phone or browser has tap only; it also reports `isElectron`. */
  public readonly micModesAvailable = !this.host.isRemoteClient;

  private readonly current = signal<ChatVoiceSession | null>(null);
  /** Ended sessions whose last clip or send has not settled; their words must still land. */
  private readonly settling = signal<readonly ChatVoiceSession[]>([]);
  private readonly composers = new Map<string, ChatVoiceComposer[]>();
  /** Bumped when a composer comes or goes; the map itself is not reactive. */
  private readonly composerRevision = signal(0);
  /**
   * The revision of a newer text that the stored draft kept through a send
   * without a composer. The voice draft never held it.
   */
  private readonly newerStored = new WeakMap<ChatVoiceSession, number>();
  /** Tabs whose lost words no composer has reported yet. */
  private readonly lostWords = new Set<string>();
  /** Streamed spoken chunks already handled per tab; outlives a session so no sentence repeats. */
  private readonly speech = new SpeechStreamLedger();
  private startRequest = 0;
  /** Turned on again while its last send still ran; the microphone opens after it. */
  private readonly startAfterSend = signal<ChatVoiceSession | null>(null);

  private readonly _provider = signal<VoiceProviderReadiness | null>(null);
  /** False once a check found no usable speech provider. */
  public readonly providerReady = computed(() => {
    const provider = this._provider();
    return !provider || (provider.transcription && provider.synthesis);
  });

  /** Where speech is processed, once the provider setup is known. */
  public readonly privacy = computed(() => {
    const provider = this._provider();
    return provider && this.providerReady() ? voicePrivacyOf(provider) : null;
  });

  /** Mutes replies in every chat session until the app restarts. */
  private readonly _muted = signal(false);
  public readonly muted = this._muted.asReadonly();

  /** The request that waits for the user in the tab with live voice on. */
  private readonly pending = computed(() => {
    const tabId = this.current()?.tabId;
    return tabId ? this.pendingRequest(tabId) : null;
  });
  public readonly answersQuestion = computed(
    () => this.pending()?.kind === 'question',
  );

  public constructor() {
    if (!this.available) return;
    const offClosed = this.tabs.onTabClosed(({ tabId }) => {
      this.speech.clear(tabId);
      const session = this.sessionFor(tabId);
      if (session) void this.end(session, 'tab-closed');
    });
    const onHide = () => void this.turnOff('page-hide');
    window.addEventListener('pagehide', onHide);
    inject(DestroyRef).onDestroy(() => {
      offClosed();
      window.removeEventListener('pagehide', onHide);
      void this.turnOff();
    });

    // A removed workspace drops its tabs without a close event for each one.
    effect(() => {
      if (!this.tabs.removedWorkspace$()) return;
      untracked(() => {
        for (const session of [this.current(), ...this.settling()])
          if (session && !this.tabs.findTabByIdAcrossWorkspaces(session.tabId))
            void this.end(session, 'tab-closed');
      });
    });

    // A session that failed to open its microphone holds no claim, so no
    // release reaches it when another surface takes the voice.
    let lastOwner: string | null = null;
    effect(() => {
      const owner = this.voiceOwner.owner();
      const token = owner?.token ?? null;
      if (token === lastOwner) return;
      lastOwner = token;
      untracked(() => {
        const session = this.current();
        if (!owner || !session) return;
        if (owner.surface !== 'chat' || owner.tabId !== session.tabId)
          void this.end(session, 'preempted');
      });
    });
    effect(() => {
      const session = this.startAfterSend();
      if (!session || session.submitting()) return;
      untracked(() => {
        this.startAfterSend.set(null);
        if (session.store.toast()?.message === LISTEN_AFTER_SEND)
          session.store.setToast(null);
        // An open microphone would hide that the send failed.
        if (this.current() === session && !session.store.sendError())
          void this.openMicrophone(session);
      });
    });
    // The microphone closes in every mode when the user leaves the tab.
    effect(() => {
      const session = this.current();
      if (!session) return;
      const mode = session.store.micMode();
      const state = session.store.micState();
      const open = isMicOpen(state, mode);
      const deviceOpen = session.store.captureOpen();
      // The send ended in a failed clip and the loop would listen on, but its
      // device was stopped below. This holds after the user came back, too.
      if (deviceOpen && session.microphoneStopped && state !== 'sending') {
        untracked(() => void this.end(session, 'user'));
        return;
      }
      if (!this.outOfView(session)) return;
      untracked(() => {
        session.loop.cancelPendingStart();
        this.startAfterSend.set(null);
        if (!open) {
          // Ending voice here would keep back the message the user just sent.
          if (state === 'sending') {
            if (deviceOpen) session.stopMicrophone();
            return;
          }
          // Push-to-talk whose microphone never opened has nothing to wait for.
          // Once it opened, voice is active and the reply is still spoken. Tap
          // stays: its microphone can still be opening in the idle state.
          if (mode === 'ptt' && !session.store.voiceActive())
            void this.end(session, 'user');
          return;
        }
        // Voice stays on in hands-free; a tap on the orb listens again.
        if (mode === 'hands-free') void session.loop.pauseListening();
        else void this.end(session, 'user');
      });
    });
    effect(() =>
      this.current()?.syncWaits(this.appState?.commandCenterHandsFreePreset()),
    );
    effect(() => this.publishPresence());
    effect(() => {
      const session = this.current();
      if (!session) return;
      const tab = this.tabs.findTabByIdAcrossWorkspaces(session.tabId)?.tab;
      const running =
        tab?.status === 'streaming' || this.tabs.isTabStreaming(session.tabId);
      if (running && session.waitsForBackground) {
        // The stop belonged to the turn that ended in the wait.
        session.waitsForBackground = false;
        session.stopped = false;
      }
      session.store.setSessionStatus(running ? 'running' : 'idle');
    });
    effect(() => {
      const session = this.current();
      if (!session?.store.voiceActive()) return;
      const pulse = this.tabs.lastTerminalPulseByTab().get(session.tabId);
      if (!pulse || pulse.seq <= session.deliveredPulseSeq) return;
      untracked(() => this.speak(session, pulse));
    });
    // The opening block is spoken once the work has started, while the tools still run.
    effect(() => {
      const session = this.current();
      if (!session) return;
      // A tab nobody sees (another tab or surface, a hidden window) has its
      // state held back by the chat layer; the queued one is the newest.
      this.queued?.queuedRevision();
      // A tab of a background workspace streams into its state in place and
      // only bumps this revision; the ledger dedupes by message and block text.
      this.tabs.backgroundTabsRevision();
      const tab = this.tabs.findTabByIdAcrossWorkspaces(session.tabId)?.tab;
      const state =
        this.queued?.queuedState(session.tabId) ?? tab?.streamingState;
      const streaming = tab?.status === 'streaming';
      untracked(() => this.speakStream(session, state, streaming));
    });
    // A turn that leaves background work running has its reply complete now;
    // the terminal pulse comes only when that work ends.
    effect(() => {
      const session = this.current();
      if (!session?.store.voiceActive()) return;
      const tab = this.tabs.findTabByIdAcrossWorkspaces(session.tabId)?.tab;
      if (tab?.status !== 'awaiting-background' && tab?.status !== 'sleeping')
        return;
      session.waitsForBackground = true;
      untracked(() => this.speakWaitingTurn(session));
    });
    effect(() => {
      const session = this.current();
      const pending = this.pending();
      const refused = session?.store.sendError();
      // Before the microphone opens the loop cannot speak.
      const active = session?.store.voiceActive();
      untracked(() => {
        if (!session) return;
        // The refusal ends with the request that caused it.
        if (!pending && (refused === 'question' || refused === 'approval'))
          session.store.setSendError(null);
        if (!active || !pending || session.announcedRequestId === pending.id)
          return;
        session.announcedRequestId = pending.id;
        session.loop.onPendingPrompt(pending.prompt);
      });
    });
    effect((onCleanup) => {
      const store = this.current()?.store;
      const toast = store?.toast();
      if (!store || !toast || toast.tone !== 'info') return;
      const timer = setTimeout(() => store.setToast(null), INFO_TOAST_MS);
      onCleanup(() => clearTimeout(timer));
    });
    effect(() => {
      for (const session of this.settling())
        if (!session.isSettling) untracked(() => this.drop(session));
    });
  }

  /** The tab's live voice while it is on, else null. */
  public activeFor(tabId: string | null): ChatVoiceSession | null {
    const session = this.current();
    return session && session.tabId === tabId ? session : null;
  }

  /** The session that holds the tab's draft: on, or off with words still to land. */
  public sessionFor(tabId: string | null): ChatVoiceSession | null {
    return (
      this.activeFor(tabId) ??
      this.settling().find((session) => session.tabId === tabId) ??
      null
    );
  }

  /** Registers the composer that shows `tabId`; the newest one wins. */
  public bindComposer(tabId: string, composer: ChatVoiceComposer): () => void {
    this.composers.set(tabId, [...(this.composers.get(tabId) ?? []), composer]);
    if (this.lostWords.delete(tabId)) composer.reportLostWords();
    // The caller is an effect: it must not depend on the voice state.
    const session = untracked(() => this.sessionFor(tabId));
    if (session) {
      session.shown = true;
      // From here on the voice draft follows the text on screen.
      this.newerStored.delete(session);
    }
    this.composerRevision.update((revision) => revision + 1);
    return () => {
      const rest = (this.composers.get(tabId) ?? []).filter(
        (entry) => entry !== composer,
      );
      if (rest.length > 0) this.composers.set(tabId, rest);
      else this.composers.delete(tabId);
      this.composerRevision.update((revision) => revision + 1);
    };
  }

  /** The user sees no composer of a session that a composer has shown. */
  private outOfView(session: ChatVoiceSession): boolean {
    return session.shown && !this.isVisible(session.tabId);
  }

  private isVisible(tabId: string): boolean {
    this.composerRevision();
    return (this.composers.get(tabId) ?? []).some(
      (composer) => composer.visible?.() ?? true,
    );
  }

  /** Reads the speech provider setup, so the toggle can say that voice is not set up. */
  public async refreshProvider(): Promise<boolean> {
    let readiness = summarizeVoiceProviders(null);
    try {
      const response = await this.rpc.call(
        'voice:getProviderConfig',
        {},
        { timeout: 10_000 },
      );
      if (response.success && response.data?.ok)
        readiness = summarizeVoiceProviders(response.data.config);
    } catch {
      // degradation-audit: reported — the toggle shows that voice is not set up
    }
    this._provider.set(readiness);
    return readiness.transcription && readiness.synthesis;
  }

  /**
   * Turns live voice on for a tab in the remembered microphone mode and opens
   * its microphone; push-to-talk waits for a hold. `draft` is read after the
   * provider check, so text typed meanwhile is kept.
   */
  public async turnOn(
    tabId: string,
    draft: () => string,
  ): Promise<ChatVoiceStart> {
    if (!this.available) return 'cancelled';
    if (this.sendLock.isHeld(tabId)) return 'send-locked';
    if (this.activeFor(tabId)) return 'on';
    const shown = this.composers.has(tabId);
    const request = ++this.startRequest;
    const ready = await this.refreshProvider();
    if (request !== this.startRequest) return 'cancelled';
    if (!ready) return 'no-provider';
    if (
      !(await this.consent.allows(this._provider(), {
        valid: () => request === this.startRequest,
      }))
    )
      return 'cancelled';
    if (request !== this.startRequest) return 'cancelled';
    if (!this.tabs.findTabByIdAcrossWorkspaces(tabId)) return 'cancelled';
    if (this.sendLock.isHeld(tabId)) return 'send-locked';
    // The user left the tab while the checks ran.
    if (shown && !this.isVisible(tabId)) return 'cancelled';

    const previous = this.current();
    if (previous) void this.end(previous, 'preempted');
    const session = this.sessionFor(tabId) ?? this.create(tabId, draft());
    this.settling.update((all) => all.filter((entry) => entry !== session));
    const provider = this._provider();
    if (provider) session.store.setProvider(provider);
    if (this._muted() && !session.store.muted())
      session.loop.toggleOutputMute();
    // What the tab has already written was not heard live: it is never spoken late.
    const tab = this.tabs.findTabByIdAcrossWorkspaces(tabId)?.tab;
    this.speech.skipCurrent(
      tabId,
      this.queued?.queuedState(tabId) ?? tab?.streamingState,
      tab?.status === 'streaming',
    );
    session.openingsBaselined = true;
    session.shown = shown || this.composers.has(tabId);
    this.current.set(session);
    // The microphone cannot open while the last send of this draft still runs.
    if (session.submitting()) this.startAfterSend.set(session);
    else await this.openMicrophone(session);
    return 'on';
  }

  /**
   * The user asks to listen (orb tap, shortcut, Retry microphone). A hands-free
   * session whose send still runs after a pause listens once the send has
   * ended without an error: its words must not join the draft that is going out.
   */
  public startListening(session: ChatVoiceSession): void {
    if (this.current() !== session) return;
    if (
      session.submitting() &&
      session.store.micMode() === 'hands-free' &&
      !session.store.captureOpen()
    ) {
      this.startAfterSend.set(session);
      session.store.setToast({ message: LISTEN_AFTER_SEND, tone: 'info' });
      return;
    }
    void session.loop.start();
  }

  /** The user turned voice on: the only place that opens the microphone unasked by the orb. */
  private async openMicrophone(session: ChatVoiceSession): Promise<void> {
    const mode = this.micModesAvailable ? this.appState?.chatMicMode() : 'tap';
    // A mode change would drop words that are still in transcription.
    if (mode && mode !== session.store.micMode() && !session.isSettling)
      await session.loop.setMicMode(mode);
    if (this.current() === session) await session.loop.start();
  }

  /**
   * Changes the microphone mode of the session with live voice on and
   * remembers it. Never opens the microphone. False: refused, no change. A
   * mode change would delete a part of the speech that has no text yet.
   */
  public async setMicMode(mode: CommandMicMode): Promise<boolean> {
    const session = this.current();
    if (!session || !this.micModesAvailable) return false;
    if (session.isSettling || session.lostWords) {
      session.store.setToast({
        message: 'Retry or remove the last part first.',
        tone: 'info',
      });
      return false;
    }
    // In hands-free the loop does not refuse this itself: it drops the speech.
    if (mode !== session.store.micMode() && session.loop.hasUnfinishedSpeech) {
      session.store.setToast({
        message: 'Finish or cancel to change the mode.',
        tone: 'info',
      });
      return false;
    }
    if (!(await session.loop.setMicMode(mode))) return false;
    this.appState?.setChatMicMode(mode);
    return true;
  }

  public turnOff(reason: VoiceReleaseReason = 'user'): Promise<void> {
    this.startRequest++;
    const session = this.current();
    return session ? this.end(session, reason) : Promise.resolve();
  }

  public toggleMute(): void {
    const session = this.current();
    if (!session) return;
    session.loop.toggleOutputMute();
    this._muted.set(session.store.muted());
  }

  /** The user stops the turn of this tab: its end is then not a failure to report. */
  public markStopped(tabId: string | null, stopped: boolean): void {
    const session = this.activeFor(tabId);
    if (!session) return;
    session.stopped = stopped;
    // An opening that still plays must not talk on after Stop.
    if (stopped) session.loop.silenceSpeech();
  }

  /** A new user message makes older speech stale. */
  public silenceSpeech(tabId: string | null): void {
    this.activeFor(tabId)?.loop.silenceSpeech();
  }

  private create(tabId: string, text: string): ChatVoiceSession {
    return new ChatVoiceSession(
      tabId,
      text,
      (session) => ({
        submitDraft: (content, source) =>
          session.trackSubmission(() => this.submit(session, content, source)),
        // The provider can change to a cloud one while live voice is on.
        beforeOpenCapture: async (scope) => {
          // A first capture belongs to the selected session until claim binds its token.
          const ownsSelected = () =>
            this.current() === session &&
            (session.ownerToken === null || this.owns(session));
          // The question outlives a release of push-to-talk; the claim does not.
          const question = scopeAnd(scope.session, ownsSelected);
          const capture = scopeAnd(
            scope,
            () => ownsSelected() && !this.outOfView(session),
          );
          return (
            capture.valid() &&
            (await this.consent.allows(session.store.provider(), question)) &&
            capture.valid() &&
            this.claim(session)
          );
        },
        beforeSendClip: async (scope, options) => {
          const consent = await this.consent.check(
            scopeAnd(scope, () => this.owns(session)),
            options,
          );
          // A snapshot that would need a question is skipped, not lost.
          if (
            options?.askUser !== false &&
            consent === 'cancelled' &&
            this.current() !== session &&
            this.tabs.findTabByIdAcrossWorkspaces(session.tabId)
          ) {
            const composer = this.composers.get(session.tabId)?.at(-1);
            if (composer) composer.reportLostWords();
            else this.lostWords.add(session.tabId);
          }
          return consent;
        },
        beforeSynthesis: (scope) =>
          this.consent.checkSpeech(scopeAnd(scope, () => this.owns(session))),
        isStillOwner: () => this.owns(session),
        onStartAbandoned: () => this.abandonClaim(session),
        onCaptureOpened: (justActivated) => {
          // Replies that finished before voice was on are history. Later
          // microphone openings must not hide a reply that waits to be spoken.
          session.textBeforeCapture.set(session.store.draft().text);
          if (justActivated) {
            session.deliveredPulseSeq = Math.max(
              session.deliveredPulseSeq,
              this.tabs.lastTerminalPulseByTab().get(tabId)?.seq ?? 0,
            );
            session.handledReplyId = this.lastReplyId(tabId);
          }
          this.publishPresence();
        },
      }),
      this.rpc,
    );
  }

  private owns(session: ChatVoiceSession): boolean {
    return (
      session.ownerToken !== null && this.voiceOwner.isOwner(session.ownerToken)
    );
  }

  private async claim(session: ChatVoiceSession): Promise<boolean> {
    if (this.owns(session)) return true;
    if (this.current() !== session) return false;
    const claim = await this.voiceOwner.claim('chat', session.tabId, {
      toggleMute: () => this.toggleMute(),
      // Without a token there is no live session to end, only a claim given up.
      release: (reason) =>
        session.ownerToken ? this.teardown(session, reason) : Promise.resolve(),
    });
    if (!claim.ok) return false;
    session.ownerToken = claim.token;
    if (this.current() === session) return true;
    // Live voice was turned off while the claim waited.
    this.abandonClaim(session);
    return false;
  }

  private abandonClaim(session: ChatVoiceSession): void {
    const token = session.ownerToken;
    session.ownerToken = null;
    if (token) void this.voiceOwner.release(token, 'error');
  }

  private end(
    session: ChatVoiceSession,
    reason: VoiceReleaseReason,
  ): Promise<void> {
    const token = session.ownerToken;
    return token && this.voiceOwner.isOwner(token)
      ? this.voiceOwner.release(token, reason)
      : this.teardown(session, reason);
  }

  /** Everything up to the first await runs before the next owner can start. */
  private teardown(
    session: ChatVoiceSession,
    reason: VoiceReleaseReason,
  ): Promise<void> {
    session.ownerToken = null;
    const keepDraft = reason !== 'tab-closed';
    const exit = session.loop.exit({ keepDraft });
    if (this.current() === session) this.current.set(null);
    this.settling.update((all) => all.filter((entry) => entry !== session));
    if (keepDraft && session.isSettling)
      this.settling.update((all) => [...all, session]);
    else if (keepDraft) this.handBack(session);
    return exit;
  }

  private drop(session: ChatVoiceSession): void {
    this.settling.update((all) => all.filter((entry) => entry !== session));
    this.handBack(session);
  }

  /** The draft becomes ordinary text again, on screen or in the stored draft. */
  private handBack(session: ChatVoiceSession): void {
    const { tabId } = session;
    const text = session.store.draft().text;
    const composers = this.composers.get(tabId);
    if (session.lostWords && !composers) this.lostWords.add(tabId);
    if (composers) {
      for (const composer of composers) composer.takeDraft(text);
      if (session.lostWords) composers.at(-1)?.reportLostWords();
      return;
    }
    // The voice draft went out; an empty one must not erase what was typed since.
    if (
      !text &&
      this.newerStored.get(session) === this.drafts.revisionOf(tabId)
    )
      return;
    this.storeText(tabId, text);
  }

  /** Replaces the text of a tab without a composer; its attachments stay. */
  private storeText(tabId: string, text: string): void {
    const stored = this.drafts.get(tabId);
    if (text || stored?.files.length || stored?.images.length)
      this.drafts.save(tabId, {
        text,
        files: stored?.files ?? [],
        images: stored?.images ?? [],
      });
    else this.drafts.clear(tabId);
  }

  /** Routes a finished draft: a voice answer, a refusal, or an ordinary chat send. */
  private async submit(
    session: ChatVoiceSession,
    text: string,
    source: DraftSource,
  ): Promise<SubmitDraftResult> {
    const { tabId, store } = session;
    const revision = this.drafts.revisionOf(tabId);
    const pending = this.pendingRequest(tabId);
    // Typed text keeps the chat behavior: it queues behind the open request.
    if (pending && source === 'voice') {
      if (pending.answer) {
        const builds =
          this.composers.has(tabId) ||
          wordsBuildOn(text, this.drafts.get(tabId)?.text);
        pending.answer(text);
        this.forgetSentText(session, text, revision, builds);
        // An answer sends only the words. Keep any separate note and attachments.
        if (!this.composers.has(tabId) && !this.newerStored.has(session))
          this.storeText(tabId, '');
        return 'answered';
      }
      store.setSendError(pending.kind);
      return 'refused';
    }
    const composer = this.composers.get(tabId)?.at(-1);
    let sent: boolean;
    // Whether the stored text is the one that the words build on.
    let builds = true;
    try {
      if (composer) sent = await composer.send(text, source);
      else {
        const outcome = await this.sendStored(tabId, text, source);
        sent = outcome.sent;
        builds = outcome.builds;
      }
    } catch {
      // degradation-audit: reported — the draft is kept and the stage offers Retry send
      sent = false;
    }
    if (!sent) {
      store.setSendError('failed');
      return 'failed';
    }
    this.forgetSentText(session, text, revision, builds);
    this.silenceSpeech(tabId);
    return 'sent';
  }

  /**
   * Neither Cancel nor Undo may bring back text that has already gone out. One
   * hands-free capture spans many sends, so its kept text goes, too. The draft in
   * memory is not touched: a send has settled it already, and what it kept is newer.
   */
  private forgetSentText(
    session: ChatVoiceSession,
    text: string,
    revision: number,
    builds: boolean,
  ): void {
    if (session.store.micMode() === 'hands-free')
      session.textBeforeCapture.set('');
    session.dropUndo();
    const { tabId } = session;
    // Stored text that the words do not build on was never part of the send.
    if (!builds) {
      if (!this.composers.has(tabId))
        this.newerStored.set(session, this.drafts.revisionOf(tabId));
      else this.newerStored.delete(session);
      return;
    }
    const newer = this.drafts.retireStored(tabId, text, revision);
    if (newer && !this.composers.has(tabId))
      this.newerStored.set(session, this.drafts.revisionOf(tabId));
    else this.newerStored.delete(session);
  }

  /** Sends for a tab whose composer is not on screen, with its stored attachments. */
  private async sendStored(
    tabId: string,
    text: string,
    source: DraftSource,
  ): Promise<{ sent: boolean; builds: boolean }> {
    const tab = this.tabs.findTabByIdAcrossWorkspaces(tabId)?.tab;
    if (!tab) return { sent: false, builds: true };
    const stored = this.drafts.get(tabId);
    const revision = this.drafts.revisionOf(tabId);
    // The composer saved the words typed so far, and the voice words build on
    // them. Any other stored text is an edit that the voice words do not hold.
    const builds = wordsBuildOn(text, stored?.text);
    const marks = builds ? [text, stored?.text ?? ''] : [text];
    // Nothing went out: the words stay unsent, all of them, unless the user
    // has edited the draft since or the stored text is another one.
    const keepWords = (): void => {
      if (
        builds &&
        this.drafts.revisionOf(tabId) === revision &&
        this.tabs.findTabByIdAcrossWorkspaces(tabId)
      )
        this.drafts.save(tabId, {
          text,
          files: stored?.files ?? [],
          images: stored?.images ?? [],
        });
    };
    if (
      tab.attachedBinding ||
      this.sendLock.isHeld(tabId) ||
      this.folders.forTab(tabId) !== null ||
      this.botState.unavailability(tab) !== null
    ) {
      keepWords();
      return { sent: false, builds };
    }
    // A rollover can replace a bot tab while the message is on its way. The new
    // tab must not get the draft that is being sent, but it does get an edit
    // that the words do not hold.
    const endBotSubmit =
      tab.bot && builds
        ? this.botState.beginSubmit(
            tabId,
            stored &&
              (stored.text || stored.files.length || stored.images.length)
              ? stored
              : { text, files: [], images: [] },
          )
        : undefined;
    this.drafts.beginSend(tabId, marks);
    let sent = false;
    try {
      const outcome = await this.chat.sendOrQueueMessage(text, {
        tabId,
        files: stored?.files.length ? stored.files.map(fileForSend) : undefined,
        images: stored?.images.length
          ? stored.images.map(imageForSend)
          : undefined,
        // Typed text that live voice holds is no voice message.
        ...(source === 'voice' && { voice: true as const }),
      });
      // The tab moves to a new chat: nothing was sent.
      if (outcome?.keepDraft) return { sent: false, builds };
      // Other chats keep a failed prompt as its bubble, like the composer does.
      if (tab.bot && outcome?.success === false) return { sent: false, builds };
      // The missing folder is the other failure that withdraws the message.
      if (this.folders.forTab(tabId) !== null) return { sent: false, builds };
      // Without a build the stored text is another one: only content decides.
      this.drafts.settleSend(
        tabId,
        { text, files: stored?.files ?? [], images: stored?.images ?? [] },
        builds ? revision : null,
      );
      // That other text stays, but the attachments went out with the words.
      // After a rollover an edit is in the new tab, with the same attachments.
      const shownTabId = this.replacementOf(tab)?.id ?? tabId;
      if (stored && (!builds || shownTabId !== tabId))
        this.dropSentAttachments(shownTabId, stored);
      // The user can have come back to the tab while the send ran.
      if (stored)
        for (const composer of this.composers.get(shownTabId) ?? [])
          composer.dropAttachments(stored);
      sent = true;
      return { sent: true, builds };
    } finally {
      endBotSubmit?.();
      if (!sent) {
        keepWords();
        this.returnDraftToReplacedBotTab(tab, {
          text,
          // Without a build the new tab already has them, with the other text.
          files: (builds && stored?.files) || [],
          images: (builds && stored?.images) || [],
        });
      }
      this.drafts.endSend(tabId, marks);
    }
  }

  /** Takes the attachments of `sent` out of the draft of a tab; its text stays. */
  private dropSentAttachments(tabId: string, sent: ComposerDraft): void {
    const current = this.drafts.get(tabId);
    if (!current) return;
    const files = current.files.filter(
      (file) => !sent.files.some((other) => other.path === file.path),
    );
    const images = current.images.filter(
      (image) => !sent.images.some((other) => other.id === image.id),
    );
    if (
      files.length === current.files.length &&
      images.length === current.images.length
    )
      return;
    this.drafts.save(tabId, { text: current.text, files, images });
  }

  /**
   * A refused message whose tab a rollover replaced: the voice session ended
   * with the old tab, so the text goes to the new one. A refused `/rollover`
   * has nothing left to do there.
   */
  private returnDraftToReplacedBotTab(
    sentFrom: TabState,
    draft: ComposerDraft,
  ): void {
    if (draft.text.trim() === BOT_ROLLOVER_COMMAND) return;
    const tab = this.replacementOf(sentFrom);
    if (!tab) return;
    this.restore.restore(tab.id, [draft.text]);
    this.restore.restoreAttachments(tab.id, draft.files, draft.images);
  }

  /** The tab that took over the conversation of a bot tab after a rollover. */
  private replacementOf({ id, bot }: TabState): TabState | null {
    if (!bot || this.tabs.findTabByIdAcrossWorkspaces(id)) return null;
    return this.tabs.findBotTabByConversation(bot.conversationId);
  }

  /** The approval or question that waits in a tab. `answer` exists when speech can answer it. */
  private pendingRequest(tabId: string): {
    id: string;
    kind: 'question' | 'approval';
    prompt: string;
    answer?: (text: string) => void;
  } | null {
    const sessionId =
      this.tabs.findTabByIdAcrossWorkspaces(tabId)?.tab.claudeSessionId ?? null;
    const belongs = (request: { tabId?: string; sessionId?: string }) =>
      request.tabId
        ? request.tabId === tabId
        : !!sessionId && request.sessionId === sessionId;
    const permission = this.chat.permissionRequests().find(belongs);
    if (permission)
      return {
        id: permission.id,
        kind: 'approval',
        prompt: `${permission.toolName} requests permission. Use the card to approve or deny.`,
      };
    const request = this.chat.questionRequests().find(belongs);
    const question = request?.questions[0];
    if (!request || !question) return null;
    return {
      id: request.id,
      kind: 'question',
      prompt: question.question,
      // One spoken answer cannot fill a card with several questions.
      ...(request.questions.length === 1 && {
        answer: (text: string) =>
          this.chat.handleQuestionResponse(
            { id: request.id, answers: { [question.question]: text } },
            tabId,
          ),
      }),
    };
  }

  private lastReplyId(tabId: string): string | null {
    return (
      this.tabs
        .findTabByIdAcrossWorkspaces(tabId)
        ?.tab.messages.filter((message) => message.role === 'assistant')
        .at(-1)?.id ?? null
    );
  }

  private speakWaitingTurn(session: ChatVoiceSession): void {
    const { tabId, loop } = session;
    const tab = this.tabs.findTabByIdAcrossWorkspaces(tabId)?.tab;
    const replyId = this.lastReplyId(tabId);
    if (!tab?.claudeSessionId || !replyId || replyId === session.handledReplyId)
      return;
    session.handledReplyId = replyId;
    const reason = tab.lastTerminalReason;
    if (session.stopped || (reason && reason !== 'completed')) {
      this.speech.clear(tabId);
      return;
    }
    const { text } = voiceReplySource(
      {
        tabId,
        sessionId: tab.claudeSessionId,
        finalAssistantMessageId: replyId,
        lastAssistantMessage: null,
      },
      tab,
    );
    if (!text) return;
    this.countSpokenBlock(session, text);
    const remainder = this.speech.remainderWithKeysAtTurnEnd(tabId, text);
    const token = session.armFinishedTurn(session.deliveredPulseSeq);
    if (token !== null) loop.onTurnBoundary(text, token, true, remainder);
    this.speech.clear(tabId);
  }

  /** Speaks streamed spoken chunks of the running turn that nobody has heard yet. */
  private speakStream(
    session: ChatVoiceSession,
    state: StreamingState | null | undefined,
    streaming: boolean,
  ): void {
    const { tabId, loop } = session;
    // Before the microphone is open, and for a turn already at work when voice
    // began, nobody heard the start live: it is never spoken late.
    if (!session.openingsBaselined || !session.store.voiceActive()) {
      session.openingsBaselined = true;
      this.speech.skipCurrent(tabId, state, streaming);
      return;
    }
    const pending = this.speech.pending(tabId, state, streaming);
    if (!pending) return;
    // Stopped or synthesis-less turns drop chunks; muted chunks still reach the
    // loop so the block is marked cut and never plays from the middle after unmute.
    if (!session.stopped && session.store.provider().synthesis) {
      for (const chunk of pending.chunks)
        loop.speakStreamChunk(chunk.blockKey, chunk.text, chunk.closesBlock);
    }
  }

  private countSpokenBlock(session: ChatVoiceSession, reply: string): void {
    if (!session.loop.speaksReplies) return;
    const hasBlock = stripSpokenBlock(reply) !== reply;
    session.blocklessReplies.update((count) => (hasBlock ? 0 : count + 1));
  }

  private speak(session: ChatVoiceSession, pulse: TerminalTurnPulse): void {
    const { loop } = session;
    const replyId =
      pulse.finalAssistantMessageId ?? this.lastReplyId(session.tabId);
    if (
      pulse.classification === 'success' &&
      replyId !== null &&
      replyId === session.handledReplyId
    ) {
      // Spoken when the turn began to wait for its background work.
      session.deliveredPulseSeq = pulse.seq;
      session.stopped = false;
      return;
    }
    session.handledReplyId = replyId;
    const token = session.armFinishedTurn(pulse.seq);
    if (token === null) return;
    if (pulse.classification !== 'success') {
      const stopped =
        session.stopped ||
        pulse.terminalReason === 'aborted_streaming' ||
        pulse.terminalReason === 'aborted_tools';
      session.stopped = false;
      this.speech.clear(session.tabId);
      loop.abandonTurn(token, stopped ? 'aborted' : 'failed');
      return;
    }
    session.stopped = false;
    const tab = this.tabs.findTabByIdAcrossWorkspaces(pulse.tabId)?.tab;
    const reply = voiceReplySource(pulse, tab);
    // The recap never holds the block, so only the full reply tells.
    if (tab?.messages.some((message) => message.id === replyId))
      this.countSpokenBlock(session, reply.text);
    // A recap cut to its length limit can end inside a word: show it, do not speak it.
    const remainder = this.speech.remainderWithKeysAtTurnEnd(
      session.tabId,
      reply.text,
    );
    const excerpt = reply.truncated ? replyExcerpt(reply.text) : '';
    if (excerpt && loop.speaksReplies) loop.showReplyCaption(excerpt);
    loop.onTurnBoundary(reply.text, token, !excerpt, remainder);
    this.speech.clear(session.tabId);
  }

  private publishPresence(): void {
    const session = this.current();
    const active = session?.store.voiceActive();
    const state = session?.store.voiceState();
    const micOpen = session?.store.captureOpen() ?? false;
    const muted = session?.store.muted() ?? false;
    if (!session?.ownerToken) return;
    this.voiceOwner.publishPresence(
      session.ownerToken,
      active
        ? {
            state:
              state === 'listening' ||
              state === 'speaking' ||
              state === 'thinking'
                ? state
                : 'idle',
            micOpen,
            muted,
          }
        : null,
    );
  }
}
