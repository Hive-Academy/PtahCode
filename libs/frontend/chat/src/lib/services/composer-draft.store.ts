import { DestroyRef, Injectable, inject, signal } from '@angular/core';
import { TabManagerService } from '@ptah-extension/chat-state';
import type { DraftRef } from '@ptah-extension/chat-types';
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
 * Desktop host only: the key prefix of a protected draft, one key per tab, so
 * a keystroke never writes another tab's text.
 */
export const TARGET_DRAFTS_KEY_PREFIX = 'ptah.target-draft.';

interface ProtectedDraft {
  readonly tabId: string;
  readonly text: string;
  readonly revision: number;
}

function parseProtectedDraft(
  key: string,
  stored: string | null,
): ProtectedDraft | null {
  if (stored === null) return null;
  const value: unknown = JSON.parse(stored);
  if (typeof value !== 'object' || value === null) return null;
  const { version, text, revision } = value as Record<string, unknown>;
  if (
    version !== 1 ||
    typeof text !== 'string' ||
    typeof revision !== 'number' ||
    !Number.isSafeInteger(revision) ||
    revision < 0
  ) {
    return null;
  }
  return { tabId: key.slice(TARGET_DRAFTS_KEY_PREFIX.length), text, revision };
}

function sameItems<T>(a: readonly T[], b: readonly T[]): boolean {
  return a === b || (a.length === b.length && a.every((v, i) => v === b[i]));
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

/**
 * Unsent composer content for each tab.
 *
 * On the desktop host, a local draft lives in memory only. The text of a tab
 * that is not a local chat is protected: it is written to `localStorage` on
 * each change and read back at startup, before its tab is restored. Files and
 * images are not: such a chat cannot send them.
 *
 * A paired phone or browser keeps no protected copy. It stores its unsent text
 * only through `RemoteDraftStorage`, which an unpairing purges.
 *
 * Every change of a draft gives it a new content revision (`draftRef`), so a
 * late confirmation of an older text can never clear a newer one. That number
 * is not `revisionOf`, which changes with every save, also one without a change.
 */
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
   * Paired phone or browser only: the system can discard its page at any
   * time, so its unsent text is stored here. The desktop host protects the
   * text of non-local chats instead (`protect`).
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
  /** The number of the last save per tab; it only grows (`revisionOf`). */
  private readonly saveRevisions = new Map<string, number>();
  /** The number of the last change per tab, kept across a restart (`draftRef`). */
  private readonly contentRevisions = new Map<string, number>();
  /** Desktop host only: tabs with a protected copy. */
  private readonly protectedTabs = new Set<string>();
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
    this.recover();
    const unsubscribe = this.tabManager.onTabClosed(({ tabId, kind }) => {
      // A closed chat is gone with its text, also text that no composer read.
      this.remoteDrafts?.discard(tabId);
      this.clear(tabId);
      if (kind === 'reset') return;
      this.discardProtected(tabId);
      this.contentRevisions.delete(tabId);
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

  /** The draft as an exit or a send refers to it. */
  draftRef(tabId: string): DraftRef {
    const draft = this.drafts().get(tabId);
    return {
      tabId,
      revision: this.contentRevisions.get(tabId) ?? 0,
      dirty:
        draft !== undefined &&
        (draft.text !== '' ||
          draft.files.length > 0 ||
          draft.images.length > 0),
    };
  }

  /**
   * Make the current draft survive a restart if the tab needs that. Every
   * change of a draft calls it (`advance`). False means that no protected copy
   * holds the text: always on a paired client, which keeps its text only in
   * `RemoteDraftStorage`.
   */
  protect(tabId: string): boolean {
    // A store that is gone must not write the storage of a new one. A paired
    // client must not keep text that an unpairing does not purge.
    if (this.destroyed || this.remoteDrafts) return false;
    const tab = this.tabManager.findTabByIdAcrossWorkspaces(tabId)?.tab;
    // A tab of a workspace that is not open yet keeps what is stored.
    if (!tab)
      return this.protectedTabs.has(tabId) || !this.draftRef(tabId).dirty;
    const kind = tab.target?.kind;
    if (kind === undefined || kind === 'local') {
      // An old copy must not come back into a local chat.
      this.discardProtected(tabId);
      return true;
    }
    try {
      // An empty text is stored too: it keeps the revision across a restart.
      localStorage.setItem(
        TARGET_DRAFTS_KEY_PREFIX + tabId,
        JSON.stringify({
          version: 1,
          text: this.drafts().get(tabId)?.text ?? '',
          revision: this.contentRevisions.get(tabId) ?? 0,
        }),
      );
      this.protectedTabs.add(tabId);
      return true;
    } catch (error: unknown) {
      // degradation-audit: reported - logged at warn and returned as false; the
      // text stays in memory and the next change tries again.
      console.warn('[ComposerDraftStore] Failed to protect a draft', {
        errorName: error instanceof Error ? error.name : typeof error,
      });
      return false;
    }
  }

  /**
   * Clear a draft that was submitted. False, and no change, when the draft
   * changed after `submitted` was read.
   */
  clearSubmitted(submitted: Pick<DraftRef, 'tabId' | 'revision'>): boolean {
    const { tabId, revision } = submitted;
    if (!this.drafts().has(tabId)) return false;
    if (this.contentRevisions.get(tabId) !== revision) return false;
    this.clear(tabId);
    return true;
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
    const existed = this.drafts().has(tabId);
    this.drafts.update((current) => {
      const next = new Map(current);
      next.delete(tabId);
      return next;
    });
    // Also the marked copy of a send in flight: the newest state wins.
    this.forgetStored(tabId);
    if (existed) this.advance(tabId);
  }

  /**
   * The save counter: changes with every save, also one without a change, so a
   * caller can tell a newer edit from an old one. Not the content revision of
   * `draftRef`.
   */
  revisionOf(tabId: string): number {
    return this.saveRevisions.get(tabId) ?? 0;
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
    const previous = this.drafts().get(tabId);
    const changed =
      previous?.text !== draft.text ||
      !sameItems(previous.files, draft.files) ||
      !sameItems(previous.images, draft.images);
    this.saveRevisions.set(tabId, this.revisionOf(tabId) + 1);
    this.drafts.update((current) => {
      const next = new Map(current);
      next.set(tabId, draft);
      return next;
    });
    if (changed) this.advance(tabId);
  }

  /** A new draft revision, and a protected copy when the tab needs one. */
  private advance(tabId: string): void {
    this.contentRevisions.set(
      tabId,
      (this.contentRevisions.get(tabId) ?? 0) + 1,
    );
    this.protect(tabId);
  }

  private discardProtected(tabId: string): void {
    if (this.remoteDrafts || this.destroyed || !this.protectedTabs.has(tabId))
      return;
    try {
      localStorage.removeItem(TARGET_DRAFTS_KEY_PREFIX + tabId);
      this.protectedTabs.delete(tabId);
    } catch (error: unknown) {
      // degradation-audit: reported - logged at warn; the tab stays tracked, so
      // the next discard tries again.
      console.warn('[ComposerDraftStore] Failed to discard a protected draft', {
        errorName: error instanceof Error ? error.name : typeof error,
      });
    }
  }

  /** Desktop host only: a paired client has no protected copies to read. */
  private recover(): void {
    if (this.remoteDrafts) return;
    const recovered = new Map<string, ComposerDraft>();
    try {
      for (let index = 0; index < localStorage.length; index++) {
        const key = localStorage.key(index);
        if (key?.startsWith(TARGET_DRAFTS_KEY_PREFIX)) {
          this.recoverDraft(key, recovered);
        }
      }
    } catch (error: unknown) {
      // degradation-audit: reported - logged at warn; drafts read before the
      // failure are kept and the composer continues in memory.
      console.warn('[ComposerDraftStore] Failed to list protected drafts', {
        errorName: error instanceof Error ? error.name : typeof error,
      });
    }
    if (recovered.size > 0) this.drafts.set(recovered);
  }

  private recoverDraft(
    key: string,
    recovered: Map<string, ComposerDraft>,
  ): void {
    try {
      const draft = parseProtectedDraft(key, localStorage.getItem(key));
      if (!draft) return;
      this.protectedTabs.add(draft.tabId);
      this.contentRevisions.set(draft.tabId, draft.revision);
      if (draft.text) {
        recovered.set(draft.tabId, { text: draft.text, files: [], images: [] });
      }
    } catch (error: unknown) {
      // degradation-audit: reported - logged at warn; the unreadable record
      // stays in storage and the other drafts still load.
      console.warn('[ComposerDraftStore] Failed to read a protected draft', {
        errorName: error instanceof Error ? error.name : typeof error,
      });
    }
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
    // A store that is gone must not remove what a new one stored.
    if (this.destroyed) return;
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
