import { DestroyRef, Injectable, inject, signal } from '@angular/core';
import { TabManagerService } from '@ptah-extension/chat-state';
import { VSCodeService } from '@ptah-extension/core';
import type { ChatFile } from './file-picker.service';
import { PromptDeliveryStore } from './prompt-delivery.store';
import {
  REMOTE_DRAFT_DEBOUNCE_MS,
  type ReadDraft,
  RemoteDraftStorage,
} from './remote-draft-storage';

export interface ComposerDraftImage {
  id: string;
  data: string;
  mediaType: string;
  dataUrl: string;
  name: string;
  /** Set for an image a remote client uploaded (RT-06); `data` and `dataUrl` are then empty. */
  uploadId?: string;
}

export interface ComposerDraft {
  text: string;
  files: ChatFile[];
  images: ComposerDraftImage[];
}

/**
 * What stays of `current` once `submitted` was accepted: `current` itself when
 * its text is a newer edit, else only the attachments added since, without the
 * sent text, or `null` when nothing is left. Attachments are compared by key,
 * because an edit during the send can build new lists of the same files.
 */
export function draftLeftAfterSend(
  current: ComposerDraft,
  submitted: ComposerDraft,
): ComposerDraft | null {
  if (current.text.trim() !== submitted.text.trim()) return current;
  const { files, images } = attachmentsNotSent(current, submitted);
  return files.length > 0 || images.length > 0
    ? { text: '', files, images }
    : null;
}

/** The attachments of `current` that `sent` did not carry, compared by key. */
function attachmentsNotSent(
  current: ComposerDraft,
  sent: ComposerDraft,
): Pick<ComposerDraft, 'files' | 'images'> {
  const sentFiles = new Set(sent.files.map((file) => file.path));
  const sentImages = new Set(sent.images.map((image) => image.id));
  return {
    files: current.files.filter((file) => !sentFiles.has(file.path)),
    images: current.images.filter((image) => !sentImages.has(image.id)),
  };
}

/** A mounted composer. A call for a tab is ignored when it shows another one. */
export interface LiveComposer {
  /** The draft it shows for `tabId`, or `null` when it shows another tab. */
  read(tabId: string): ComposerDraft | null;
  /** `submitted` was accepted for `tabId`: drops what `draftLeftAfterSend` drops. */
  dropSent(tabId: string, submitted: ComposerDraft): void;
  /** The attachments of `sent` went out for `tabId`; its text stays. */
  dropAttachments(tabId: string, sent: ComposerDraft): void;
  /** Saves an edit that its save effect has not seen yet; else does nothing. */
  saveEdit(): void;
}

@Injectable({ providedIn: 'root' })
export class ComposerDraftStore {
  private readonly tabManager = inject(TabManagerService);
  private readonly drafts = signal<ReadonlyMap<string, ComposerDraft>>(
    new Map(),
  );
  /**
   * Mounted composers. Several can mount at once (the main view and one per
   * canvas tile), so this is a set, not one entry per tab: each composer
   * decides from its current context whether it shows the requested tab.
   */
  private readonly liveComposers = new Set<LiveComposer>();
  /**
   * Only a paired phone or browser stores its unsent text: the system can
   * discard its page at any time. The desktop app keeps drafts in memory only.
   */
  private readonly remoteDrafts = inject(VSCodeService).isRemoteClient
    ? new RemoteDraftStorage()
    : null;
  /** Remote client only, like the stored drafts that it is asked about. */
  private readonly delivery = this.remoteDrafts
    ? inject(PromptDeliveryStore)
    : null;
  private readonly pendingPersists = new Map<
    string,
    ReturnType<typeof setTimeout>
  >();
  /** The number of the last save per tab; it only grows. */
  private readonly revisions = new Map<string, number>();
  /**
   * Remote client only: the text of each send in flight, per tab, trimmed. Its
   * stored copy is marked "being sent", so a reload after a refused send brings
   * it back; any other text is stored as usual.
   */
  private readonly sending = new Map<string, string[]>();
  private readonly notKeptTabs = signal<ReadonlySet<string>>(new Set());
  /** Set once the injector is gone; the storage then belongs to a new store. */
  private destroyed = false;
  /**
   * Tabs whose unsent text the remote client could not save for a reload.
   * This includes blocked or full storage and a pairing that changed or ended.
   */
  readonly notKept = this.notKeptTabs.asReadonly();

  constructor() {
    const unsubscribe = this.tabManager.onTabClosed(({ tabId }) => {
      // A closed chat is gone with its text, also text that no composer read.
      this.remoteDrafts?.discard(tabId);
      this.clear(tabId);
    });
    const destroyRef = inject(DestroyRef);
    destroyRef.onDestroy(unsubscribe);
    // A store that is gone must not write later, into the drafts of a new one.
    // Other services' destroy hooks can still save into it afterwards.
    destroyRef.onDestroy(() => {
      this.destroyed = true;
      for (const tabId of [...this.pendingPersists.keys()])
        this.cancelPersist(tabId);
    });
    if (this.remoteDrafts) {
      this.remoteDrafts.prune();
      this.persistBeforePageDiscard(destroyRef);
    }
  }

  get(tabId: string): ComposerDraft | undefined {
    return this.drafts().get(tabId);
  }

  /**
   * The draft to show in a composer that opens `tabId`. In the remote client,
   * text stored before a reload fills in when no draft is in memory; a draft in
   * memory is newer and always wins.
   */
  restoreFor(tabId: string): ComposerDraft | undefined {
    const draft = this.get(tabId);
    if (draft) return draft;
    const stored = this.remoteDrafts?.readDraft(tabId);
    if (stored === undefined) return undefined;
    // The page died during a send. Text that the host did not take comes back,
    // and is never sent.
    if (this.wasTaken(tabId, stored)) {
      this.remoteDrafts?.remove(tabId);
      return undefined;
    }
    // The mark stays until the user edits the text: the host can still take the
    // send after this reload, and the next reload checks the chat again.
    const restored: ComposerDraft = {
      text: stored.text,
      files: [],
      images: [],
    };
    this.setDraft(tabId, restored);
    return restored;
  }

  /**
   * Registers a mounted composer. Returns the release, which the composer calls
   * when it is destroyed.
   */
  registerLiveComposer(composer: LiveComposer): () => void {
    this.liveComposers.add(composer);
    return () => this.liveComposers.delete(composer);
  }

  /**
   * The draft a close check must see for `tabId`: the mounted composer's
   * current value when one shows the tab, else the draft in memory. When that
   * is empty, text stored in the browser counts: no composer may have opened
   * the chat since a reload, and a close deletes that text too.
   *
   * A pure read on purpose. The save effect runs on change detection, so a
   * close handled in the same frame as the last keystroke would otherwise see
   * no draft. Writing the live value into this store first (a `flushDraft`)
   * is not an option: the canvas rail also calls the close blocker inside a
   * `computed` (`clearFinishedCounts`), where writing a signal throws NG0600.
   */
  draftForClose(tabId: string): ComposerDraft | undefined {
    let draft = this.drafts().get(tabId);
    for (const composer of this.liveComposers) {
      const live = composer.read(tabId);
      if (live !== null) draft = live;
    }
    if (draft && (draft.text || draft.files.length || draft.images.length))
      return draft;
    const stored = this.remoteDrafts?.peekDraft(tabId);
    return stored && !this.wasTaken(tabId, stored)
      ? { text: stored.text, files: [], images: [] }
      : draft;
  }

  save(tabId: string, draft: ComposerDraft): void {
    this.setDraft(tabId, draft);
    if (draft.text.trim()) {
      if (this.remoteDrafts) this.schedulePersist(tabId);
    } else this.forgetStored(tabId);
  }

  /**
   * The user withdrew words (or took that back): saves `draft` and removes the
   * stored copy now. The usual delayed write then stores the new text.
   */
  replaceText(tabId: string, draft: ComposerDraft): void {
    this.forgetStored(tabId);
    this.save(tabId, draft);
  }

  clear(tabId: string): void {
    this.drafts.update((current) => {
      const next = new Map(current);
      next.delete(tabId);
      return next;
    });
    // Also the marked copy of a send in flight: the newest state wins.
    this.forgetStored(tabId);
  }

  /** Changes with every save, so a caller can tell a newer edit from an old one. */
  revisionOf(tabId: string): number {
    return this.revisions.get(tabId) ?? 0;
  }

  /**
   * `submitted` was accepted. `revision` is the save it was sent from: the
   * sender's own last one, or `null` when it has none. While that is still the
   * last save, the draft is the sent one, whatever it holds. After any other
   * save, also one before the send, only the content decides. Every composer on
   * the tab drops the sent draft, too, or its next save would bring it back.
   */
  settleSend(
    tabId: string,
    submitted: ComposerDraft,
    revision: number | null,
  ): void {
    for (const composer of this.liveComposers)
      composer.dropSent(tabId, submitted);
    const current = this.get(tabId);
    if (!current) return this.forgetStored(tabId);
    const left =
      this.revisionOf(tabId) === revision
        ? null
        : draftLeftAfterSend(current, submitted);
    if (left === current) return;
    if (left) this.save(tabId, left);
    else this.clear(tabId);
  }

  /**
   * `submitted` was accepted, but a rollover moved its draft to `tabId` after
   * an edit during the send. The edit stays; what went out with the message
   * does not go out again.
   */
  settleMovedSend(tabId: string, submitted: ComposerDraft): void {
    this.settleSend(tabId, submitted, null);
    for (const composer of this.liveComposers)
      composer.dropAttachments(tabId, submitted);
    this.dropSentAttachments(tabId, submitted);
  }

  /** Takes the attachments of `sent` out of the draft in memory; its text stays. */
  dropSentAttachments(tabId: string, sent: ComposerDraft): void {
    const current = this.get(tabId);
    if (!current) return;
    const { files, images } = attachmentsNotSent(current, sent);
    if (
      files.length === current.files.length &&
      images.length === current.images.length
    )
      return;
    this.save(tabId, { text: current.text, files, images });
  }

  /**
   * `text` has gone out by voice, but a composer still holds it until the next
   * render. Its stored copy goes now; the memory stays. `revision` is the one
   * from the start of the send: a later save with other text is a newer edit,
   * which stays stored. Returns whether there is such an edit.
   */
  retireStored(tabId: string, text: string, revision: number): boolean {
    const left = this.get(tabId)?.text.trim() ?? '';
    const newer =
      left !== '' &&
      this.revisionOf(tabId) !== revision &&
      left !== text.trim(); // Equal: the composer saved the sent words meanwhile.
    if (!newer) this.forgetStored(tabId);
    return newer;
  }

  /**
   * A send can take many seconds, and a phone can discard the page before the
   * host answers. The first of `texts` is the submitted text. Its stored copy
   * stays, marked "being sent": if the page dies and the host refused the send,
   * the text is back after a reload (it is shown, never sent by itself); if the
   * host took it, the end of the send removes the copy. Any other text, such as
   * an edit typed during the send, is stored as usual.
   */
  beginSend(tabId: string, texts: readonly string[]): void {
    if (!this.remoteDrafts) return;
    const marks = texts.map((text) => text.trim()).filter(Boolean);
    this.sending.set(tabId, [...(this.sending.get(tabId) ?? []), ...marks]);
    // Voice can submit its first words without a typed draft. Never replace
    // unrelated text that a composer already holds.
    const current = this.get(tabId)?.text.trim();
    const submitted = texts[0];
    if (submitted?.trim() && (!current || marks.includes(current)))
      this.store(tabId, submitted, true, true);
  }

  /**
   * Stores what is still unsent: a kept draft, or text typed during the send.
   * At once, because the page can already be hidden and about to be discarded.
   */
  endSend(tabId: string, texts: readonly string[]): void {
    if (!this.remoteDrafts) return;
    const marks = this.sending.get(tabId);
    if (marks) {
      for (const text of texts.map((entry) => entry.trim()).filter(Boolean)) {
        const at = marks.indexOf(text);
        if (at >= 0) marks.splice(at, 1);
      }
      if (marks.length === 0) this.sending.delete(tabId);
    }
    const current = this.get(tabId);
    if (!current) return;
    // A refused voice send saves the words before ending the send. That
    // save only clears the mark; it must not replace another page's draft.
    if (current.text === texts[0]) this.cancelPersist(tabId);
    this.persistNow(tabId);
  }

  private setDraft(tabId: string, draft: ComposerDraft): void {
    this.revisions.set(tabId, this.revisionOf(tabId) + 1);
    this.drafts.update((current) => {
      const next = new Map(current);
      next.set(tabId, draft);
      return next;
    });
  }

  /**
   * Writes `text` and keeps track of a text that the storage cannot keep.
   * `newSend`: a send of this text starts now, so its time is new, too.
   */
  private store(
    tabId: string,
    text: string,
    sending: boolean,
    newSend = false,
  ): void {
    if (!this.remoteDrafts || this.destroyed) return;
    // Without a pending edit, only the send mark is changing. A different
    // draft written by another page must survive both marking and unmarking.
    const onlyIfUnchanged = !this.pendingPersists.has(tabId);
    this.cancelPersist(tabId);
    const kept =
      this.remoteDrafts.write(tabId, text, {
        sending,
        onlyIfUnchanged,
        sameSend: !newSend,
      }) ||
      // Only the mark could not be written: the text itself is still stored.
      this.remoteDrafts.peekDraft(tabId)?.text === text;
    this.setNotKept(tabId, !kept);
  }

  private setNotKept(tabId: string, notKept: boolean): void {
    if (this.notKeptTabs().has(tabId) === notKept) return;
    this.notKeptTabs.update((current) => {
      const next = new Set(current);
      if (notKept) next.add(tabId);
      else next.delete(tabId);
      return next;
    });
  }

  /**
   * `stored` was being sent, and the chat shows it as a message of the user that
   * the host took since. The sender adds its bubble before it calls the host, so
   * a bubble that was never accepted proves nothing. If the host clock runs
   * behind, prefer showing the draft again over discarding a refused repeat of
   * a recent message such as "continue".
   */
  private wasTaken(tabId: string, stored: ReadDraft): boolean {
    if (!stored.sending) return false;
    const messages =
      this.tabManager.findTabByIdAcrossWorkspaces(tabId)?.tab.messages ?? [];
    // Any user message since the text was stored: another message can have
    // followed the accepted one before this page came back.
    return messages.some(
      (message) =>
        message.role === 'user' &&
        message.rawContent?.trim() === stored.text.trim() &&
        message.timestamp >= stored.updatedAt &&
        this.delivery?.isDelivered(message.id) === true,
    );
  }

  /**
   * At once: a late write must not bring back sent or erased text. Only text
   * this page stored goes (see `RemoteDraftStorage.remove`).
   */
  private forgetStored(tabId: string): void {
    this.cancelPersist(tabId);
    this.remoteDrafts?.remove(tabId);
    this.setNotKept(tabId, false);
  }

  private schedulePersist(tabId: string): void {
    this.cancelPersist(tabId);
    if (this.destroyed) return;
    this.pendingPersists.set(
      tabId,
      setTimeout(() => this.persistNow(tabId), REMOTE_DRAFT_DEBOUNCE_MS),
    );
  }

  private cancelPersist(tabId: string): void {
    clearTimeout(this.pendingPersists.get(tabId));
    this.pendingPersists.delete(tabId);
  }

  /** Stores the current text, not the text at the time of the save. */
  private persistNow(tabId: string): void {
    // Not `draftForClose`: with two composers on one tab, that is the value of
    // the last one registered, not of the last one edited.
    const text = this.get(tabId)?.text ?? '';
    this.store(
      tabId,
      text,
      this.sending.get(tabId)?.includes(text.trim()) === true,
    );
  }

  /**
   * Phones discard hidden pages without `unload`, so store pending text first,
   * also text typed since the last render, which no composer has saved yet.
   */
  private persistBeforePageDiscard(destroyRef: DestroyRef): void {
    const flush = (): void => {
      for (const composer of this.liveComposers) composer.saveEdit();
      for (const tabId of [...this.pendingPersists.keys()]) {
        this.persistNow(tabId);
      }
    };
    const onVisibilityChange = (): void => {
      if (document.visibilityState === 'hidden') flush();
    };
    document.addEventListener('visibilitychange', onVisibilityChange);
    window.addEventListener('pagehide', flush);
    destroyRef.onDestroy(() => {
      document.removeEventListener('visibilitychange', onVisibilityChange);
      window.removeEventListener('pagehide', flush);
      for (const tabId of [...this.pendingPersists.keys()]) {
        this.cancelPersist(tabId);
      }
    });
  }
}
