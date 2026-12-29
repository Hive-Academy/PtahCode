import {
  computed,
  effect,
  inject,
  Injectable,
  signal,
  untracked,
  type Signal,
} from '@angular/core';
import {
  ComposerRestoreService,
  PromptDeliveryStore,
} from '@ptah-extension/chat';
import { TabManagerService } from '@ptah-extension/chat-state';
import type {
  ProjectDecision,
  ProjectPart,
  ProjectQuestion,
  ProjectState,
} from '@ptah-extension/shared';
import {
  applyOutbox,
  choiceFingerprint,
  clampEntryText,
  decisionAnswerText,
  emptyOutboxRecord,
  matchesChoice,
  parseOutboxRecordCounting,
  partRemovalText,
  questionAnswerText,
  reconcileOutbox,
  reconcileOutboxResult,
  type OutboxEntry,
  type OutboxEntryKind,
  type OutboxRecord,
  type ProjectView,
} from './apply-outbox';
import { ProjectStateStore } from './project-state.store';

const STORAGE_PREFIX = 'ptah.projectOutbox.v2:';
const UNREADABLE_NOTICE =
  'Some answers saved on this page could not be read, so they were removed. Answer them again if you still need them.';
const STORAGE_NOTICE =
  'Your answers stay on this page for this session only. They could not be saved.';

/**
 * Shown when a new answer is refused because the earlier answer for the same
 * item already sits in the chat box. The page cannot read that box, so it
 * cannot tell whether the text is still there.
 */
export const COMPOSER_TEXT_MESSAGE =
  'Your earlier answer is already in your chat box. Clear it here, delete the text there, then answer again.';

/** Shown after "Clear my answer" for text that already left the composer queue. */
export const COMPOSER_TEXT_LEFT_MESSAGE =
  'Cleared on this page. If the text is still in your chat box, delete it there so it is not sent.';

/** Shown after "Put back": the page cannot see whether the text is still in the box. */
export const PUT_BACK_MESSAGE =
  'Put back in your chat box. If the answer is still there too, delete one copy.';

/**
 * One line ending and no trailing space or tab on any line, so a sent text
 * and a stored answer compare the same way on every line, not only the last.
 */
function normalizeSentLines(text: string): string {
  return text.replace(/\r\n?/g, '\n').replace(/[ \t]+$/gm, '');
}

/**
 * Index of `target` in the queued `pending` text where it fills whole lines
 * (it starts the text or follows a line break, and it ends the text or is
 * followed by one), or -1. A text that only sits inside another line, such
 * as "Plan: Free." inside "Meal plan: Free.", is not a match.
 */
function findWholeLines(pending: string, target: string): number {
  if (target.length === 0) return -1;
  let from = 0;
  for (;;) {
    const at = pending.indexOf(target, from);
    if (at < 0) return -1;
    const end = at + target.length;
    const startsLine = at === 0 || pending[at - 1] === '\n';
    const endsLine = end === pending.length || pending[end] === '\n';
    if (startsLine && endsLine) return at;
    from = at + 1;
  }
}

let entrySequence = 0;

/**
 * The answers a user has put on the page, kept locally. The page never
 * speaks as the user: an answer becomes text for the chat box, the user
 * presses Send, and the renderer sees that user message once the backend
 * accepted it (`sent-seen`). The file records a decision only when the
 * agent writes it.
 *
 * Call `recordFor` and `viewFor` from an injection context (a component
 * constructor or field initialiser), not from inside a `computed`: the first
 * call reads `localStorage`.
 */
@Injectable({ providedIn: 'root' })
export class ProjectOutboxService {
  private readonly store = inject(ProjectStateStore);
  private readonly tabs = inject(TabManagerService);
  private readonly composer = inject(ComposerRestoreService);
  private readonly delivery = inject(PromptDeliveryStore);

  private readonly records = signal<ReadonlyMap<string, OutboxRecord>>(
    new Map(),
  );
  private readonly loaded = new Set<string>();
  private readonly views = new Map<string, Signal<ProjectView | null>>();
  private readonly _storageNotice = signal<string | null>(null);

  /** One line shown when `localStorage` is not usable or a saved answer was lost. `null` otherwise. */
  public readonly storageNotice = this._storageNotice.asReadonly();

  public constructor() {
    // The file wins: drop what it already records or contradicts.
    effect(() => {
      const entries = this.store.entries();
      const records = this.records();
      for (const [rootKey, record] of records) {
        const state = entries.get(rootKey)?.state;
        if (!state) continue;
        const { record: next, choiceChanged } = reconcileOutboxResult(record, state);
        if (next !== record) {
          untracked(() => {
            if (choiceChanged) {
              this._storageNotice.set('The choice changed after you answered. Please confirm it again.');
            }
            this.dropQueuedText(record, next);
            this.write(rootKey, next);
          });
        }
      }
    });

    // The user's own message that holds the text means the user pressed Send.
    // It counts once the backend accepted it: the bubble is written before the
    // send, and a failed send leaves it there. A peer message is not the user.
    effect(() => {
      const waiting = this.waitingRoots();
      if (waiting.length === 0) return;
      const tabList = this.tabs.tabs();
      for (const { rootKey, tabId, entries } of waiting) {
        const tab =
          tabList.find((t) => t.id === tabId) ??
          untracked(() => this.tabs.findTabByIdAcrossWorkspaces(tabId)?.tab);
        if (!tab) continue;
        const seen = entries.filter((entry) =>
          tab.messages.some(
            (message) =>
              message.role === 'user' &&
              !message.inboundPeer &&
              message.timestamp >= (entry.composedAt ?? entry.createdAt) &&
              findWholeLines(
                normalizeSentLines(message.rawContent ?? ''),
                normalizeSentLines(entry.text).trim(),
              ) >= 0 &&
              this.delivery.isDelivered(message.id),
          ),
        );
        if (seen.length > 0) {
          const state = this.store.entry(rootKey)().state;
          untracked(() => this.markSent(rootKey, seen, state));
        }
      }
    });
  }

  /** The local record of one workspace. Loads it from storage on the first call. */
  public recordFor(rootKey: string): Signal<OutboxRecord> {
    this.ensureLoaded(rootKey);
    return computed(() => this.records().get(rootKey) ?? emptyOutboxRecord());
  }

  /** File plus local overlay, or `null` while the store holds no state. */
  public viewFor(rootKey: string): Signal<ProjectView | null> {
    this.ensureLoaded(rootKey);
    let view = this.views.get(rootKey);
    if (!view) {
      const entry = this.store.entry(rootKey);
      view = computed(() => {
        const state = entry().state;
        if (!state) return null;
        return applyOutbox(
          state,
          this.records().get(rootKey) ?? emptyOutboxRecord(),
        );
      });
      this.views.set(rootKey, view);
    }
    return view;
  }

  /** Associate older stored entries that lack an originating tab with the page opening them. */
  public bindTab(rootKey: string, tabId: string): void {
    this.ensureLoaded(rootKey);
    const record = this.records().get(rootKey);
    const needsTab = (entry: OutboxEntry) =>
      entry.phase === 'in-composer' && entry.tabId === undefined;
    if (record?.entries.some(needsTab)) {
      this.write(rootKey, {
        ...record,
        entries: record.entries.map((e) => (needsTab(e) ? { ...e, tabId } : e)),
      });
    }
  }

  public draftDecision(
    rootKey: string,
    decision: ProjectDecision,
    optionId: string,
  ): boolean {
    const storedDecision = this.store.entry(rootKey)().state?.decisions.find((item) => item.id === decision.id);
    if (!storedDecision) return false;
    const option = decision.options.find((o) => o.id === optionId);
    const storedOption = storedDecision.options.find((o) => o.id === optionId);
    if (!option || !storedOption) return false;
    const fingerprint = choiceFingerprint(decision, option);
    if (fingerprint !== choiceFingerprint(storedDecision, storedOption)) return false;
    return this.draft(rootKey, {
      kind: 'decision',
      targetId: decision.id,
      value: option.id,
      fingerprint,
      text: decisionAnswerText(decision, option.label),
    });
  }

  public draftQuestion(
    rootKey: string,
    question: Pick<ProjectQuestion, 'id' | 'label'>,
    answer: string,
  ): boolean {
    if (answer.trim().length === 0) return false;
    return this.draft(rootKey, {
      kind: 'question',
      targetId: question.id,
      value: answer.trim(),
      text: questionAnswerText(question, answer),
    });
  }

  public draftPartRemoval(
    rootKey: string,
    part: Pick<ProjectPart, 'id' | 'name'>,
  ): boolean {
    return this.draft(rootKey, {
      kind: 'part-removal',
      targetId: part.id,
      value: 'remove',
      text: partRemovalText(part),
    });
  }

  /**
   * Why a new answer for this item would be refused, or `null` when it can be
   * drafted. An `in-composer` answer whose text already left the composer
   * queue is in the chat box, where the page cannot replace it.
   */
  public draftBlockReason(
    rootKey: string,
    kind: OutboxEntryKind,
    targetId: string,
  ): string | null {
    this.ensureLoaded(rootKey);
    const stuck = (this.records().get(rootKey)?.entries ?? []).some(
      (e) =>
        e.kind === kind &&
        e.targetId === targetId &&
        e.phase === 'in-composer' &&
        !this.composerQueueHolds(e),
    );
    return stuck ? COMPOSER_TEXT_MESSAGE : null;
  }

  /** Why "Clear my answer" cannot work, or `null` when it can. A seen answer stays. */
  public withdrawBlockReason(rootKey: string, entryId: string): string | null {
    this.ensureLoaded(rootKey);
    const entry = this.records()
      .get(rootKey)
      ?.entries.find((e) => e.id === entryId);
    return entry?.phase === 'sent-seen'
      ? 'Ptah already has this answer.'
      : null;
  }

  /**
   * "Clear my answer" and undo. Not possible once the message was seen. An
   * `in-composer` entry is always taken off the page; its text is also taken
   * out of the composer queue while it is still waiting there. Once the chat
   * box has the text the page cannot remove it, so the user is told (see
   * `clearAnswer`).
   */
  public withdraw(rootKey: string, entryId: string): boolean {
    this.ensureLoaded(rootKey);
    const record = this.records().get(rootKey);
    const entry = record?.entries.find((e) => e.id === entryId);
    if (!record || !entry || entry.phase === 'sent-seen') return false;
    if (entry.phase === 'in-composer') {
      this.takeFromComposerQueue(entry);
    }
    this.write(rootKey, {
      ...record,
      entries: record.entries.filter((e) => e.id !== entryId),
    });
    return true;
  }

  /**
   * `withdraw` plus the line to show the user: why nothing was cleared, or
   * that the text may still be in the chat box. `message` is `null` when
   * there is nothing to say.
   */
  public clearAnswer(
    rootKey: string,
    entryId: string,
  ): { cleared: boolean; message: string | null } {
    const blocked = this.withdrawBlockReason(rootKey, entryId);
    if (blocked !== null) return { cleared: false, message: blocked };
    const entry = this.records()
      .get(rootKey)
      ?.entries.find((e) => e.id === entryId);
    const left =
      entry?.phase === 'in-composer' &&
      !this.composerQueueHolds(entry);
    const cleared = this.withdraw(rootKey, entryId);
    return {
      cleared,
      message: cleared && left ? COMPOSER_TEXT_LEFT_MESSAGE : null,
    };
  }

  /**
   * "Put in chat box". Composes only `drafted` entries, one sentence each,
   * queues them for the tab's composer and marks them `in-composer`. Never
   * sends. A second press finds nothing to add.
   */
  public composeDrafted(rootKey: string, tabId: string): number {
    this.bindTab(rootKey, tabId);
    const record = this.records().get(rootKey);
    const drafted = record?.entries.filter((e) => e.phase === 'drafted') ?? [];
    if (!record || drafted.length === 0) return 0;
    const now = Date.now();
    this.composer.restore(
      tabId,
      drafted.map((e) => e.text),
    );
    this.write(rootKey, {
      ...record,
      entries: record.entries.map((e) =>
        e.phase === 'drafted'
          ? { ...e, phase: 'in-composer', composedAt: now, tabId }
          : e,
      ),
    });
    return drafted.length;
  }

  /**
   * "Put back": queue one `in-composer` entry for the chat box again. Does
   * nothing while the text still waits in the queue. The page cannot read the
   * chat box, so a text the box already holds comes in twice (the caller says
   * so with `PUT_BACK_MESSAGE`).
   */
  public putBack(rootKey: string, tabId: string, entryId: string): boolean {
    this.bindTab(rootKey, tabId);
    const record = this.records().get(rootKey);
    const entry = record?.entries.find((e) => e.id === entryId);
    if (!record || !entry || entry.phase !== 'in-composer') return false;
    // Still waiting for the chat box: a second copy would be sent twice.
    if (this.composerQueueHolds(entry)) return false;
    const now = Date.now();
    this.composer.restore(tabId, [entry.text]);
    this.write(rootKey, {
      ...record,
      entries: record.entries.map((e) =>
        e.id === entryId ? { ...e, composedAt: now, tabId } : e,
      ),
    });
    return true;
  }

  /** "Yes, this is my choice": the user's own word for the option the file holds. */
  public confirmChoice(
    rootKey: string,
    decision: ProjectDecision,
    optionId: string,
  ): boolean {
    const current = this.store.entry(rootKey)().state?.decisions.find((item) => item.id === decision.id);
    const option = decision.options.find((item) => item.id === optionId);
    const currentOption = current?.options.find((item) => item.id === optionId);
    if (!current || !option || !currentOption) return false;
    const fingerprint = choiceFingerprint(decision, option);
    if (fingerprint !== choiceFingerprint(current, currentOption)) return false;
    this.ensureLoaded(rootKey);
    const record = this.records().get(rootKey) ?? emptyOutboxRecord();
    this.write(rootKey, {
      ...record,
      stateId: record.stateId || this.currentStateId(rootKey),
      confirmations: { ...record.confirmations, [decision.id]: optionId },
      confirmationFingerprints: { ...record.confirmationFingerprints, [decision.id]: fingerprint },
    });
    return true;
  }

  /** "Decide later". Never answers; it only moves the row down the list. */
  public defer(rootKey: string, decisionId: string): void {
    this.ensureLoaded(rootKey);
    const record = this.records().get(rootKey) ?? emptyOutboxRecord();
    if (record.deferred.includes(decisionId)) return;
    this.write(rootKey, {
      ...record,
      stateId: record.stateId || this.currentStateId(rootKey),
      deferred: [...record.deferred, decisionId],
    });
  }

  private draft(
    rootKey: string,
    input: Pick<OutboxEntry, 'kind' | 'targetId' | 'value' | 'text' | 'fingerprint'>,
  ): boolean {
    this.ensureLoaded(rootKey);
    const record = this.records().get(rootKey) ?? emptyOutboxRecord();
    // A replaced draft must not leave its old sentence in the chat box. While
    // it is only queued it is taken out; once in the box it cannot be, so the
    // answer is not replaced (`draftBlockReason` says why).
    if (this.draftBlockReason(rootKey, input.kind, input.targetId) !== null) {
      return false;
    }
    const replaced = record.entries.filter(
      (e) =>
        e.kind === input.kind &&
        e.targetId === input.targetId &&
        e.phase === 'in-composer',
    );
    const entry: OutboxEntry = {
      id: `a${Date.now().toString(36)}${(++entrySequence).toString(36)}`,
      ...input,
      // One bound for what is written and what is read back (`parseOutboxRecord`).
      value: clampEntryText(input.value),
      text: clampEntryText(input.text),
      phase: 'drafted',
      createdAt: Date.now(),
    };
    const next: OutboxRecord = {
      ...record,
      stateId: record.stateId || this.currentStateId(rootKey),
      entries: [
        ...record.entries.filter(
          (e) => !(e.kind === input.kind && e.targetId === input.targetId),
        ),
        entry,
      ],
      deferred:
        input.kind === 'decision'
          ? record.deferred.filter((id) => id !== input.targetId)
          : record.deferred,
    };
    // The file already holds this: there is nothing to send.
    const state = this.store.entry(rootKey)().state;
    if (state && !reconcileOutbox(next, state).entries.includes(entry)) {
      return false;
    }
    for (const old of replaced) this.takeFromComposerQueue(old);
    this.write(rootKey, next);
    return true;
  }

  /**
   * Reconciliation removed these `in-composer` entries. Take their text out
   * of the composer queue too, so an obsolete answer is not sent later. Text
   * the user already has in the editable chat box is not ours to change.
   */
  private dropQueuedText(before: OutboxRecord, after: OutboxRecord): void {
    const kept = new Set(after.entries.map((e) => e.id));
    for (const entry of before.entries) {
      if (entry.phase === 'in-composer' && !kept.has(entry.id)) {
        this.takeFromComposerQueue(entry);
      }
    }
  }

  /** Whether `text` still waits in the composer queue of the originating tab. */
  private composerQueueHolds({ tabId, text }: OutboxEntry): boolean {
    if (tabId === undefined) return false;
    const pending = this.composer.pendingFor(tabId);
    return pending !== null && findWholeLines(pending, text.trim()) >= 0;
  }

  /**
   * Remove `text` from the composer queue, keeping the other waiting texts.
   * Returns false when it is not there (it already reached the chat box).
   */
  private takeFromComposerQueue({ tabId, text }: OutboxEntry): boolean {
    if (tabId === undefined) return false;
    const pending = this.composer.pendingFor(tabId);
    const target = text.trim();
    const at = pending === null ? -1 : findWholeLines(pending, target);
    if (pending === null || at < 0) return false;
    // Cut the matched line(s) and one line break, and keep every other line
    // exactly as it was queued.
    const end = at + target.length;
    const rest =
      end < pending.length
        ? pending.slice(0, at) + pending.slice(end + 1)
        : pending.slice(0, Math.max(0, at - 1));
    this.composer.consume(tabId);
    this.composer.restore(tabId, [rest]);
    return true;
  }

  private waitingRoots(): {
    rootKey: string;
    tabId: string;
    entries: OutboxEntry[];
  }[] {
    const waiting: {
      rootKey: string;
      tabId: string;
      entries: OutboxEntry[];
    }[] = [];
    for (const [rootKey, record] of this.records()) {
      const byTab = new Map<string, OutboxEntry[]>();
      for (const entry of record.entries) {
        if (entry.phase !== 'in-composer' || !entry.tabId) continue;
        const entries = byTab.get(entry.tabId);
        if (entries) entries.push(entry);
        else byTab.set(entry.tabId, [entry]);
      }
      for (const [tabId, entries] of byTab) {
        waiting.push({ rootKey, tabId, entries });
      }
    }
    return waiting;
  }

  /** `in-composer` to `sent-seen`; a decision also stores the user's confirmation. */
  private markSent(rootKey: string, seen: OutboxEntry[], state: ProjectState | null): void {
    const record = this.records().get(rootKey);
    if (!record) return;
    const ids = new Set<string>();
    const confirmations = new Map(Object.entries(record.confirmations));
    const fingerprints = new Map(Object.entries(record.confirmationFingerprints ?? {}));
    for (const entry of seen) {
      if (entry.kind === 'decision' && entry.fingerprint !== undefined) {
        const decision = state?.decisions.find((item) => item.id === entry.targetId);
        if (!decision || !matchesChoice(decision, entry.value, entry.fingerprint)) continue;
      }
      ids.add(entry.id);
      if (entry.kind !== 'decision') continue;
      confirmations.set(entry.targetId, entry.value);
      if (entry.fingerprint === undefined) fingerprints.delete(entry.targetId);
      else fingerprints.set(entry.targetId, entry.fingerprint);
    }
    if (ids.size === 0) return;
    this.write(rootKey, {
      ...record,
      confirmations: Object.fromEntries(confirmations),
      confirmationFingerprints: Object.fromEntries(fingerprints),
      entries: record.entries.map((e) =>
        ids.has(e.id) && e.phase === 'in-composer'
          ? { ...e, phase: 'sent-seen' }
          : e,
      ),
    });
  }

  private currentStateId(rootKey: string): string {
    return this.store.entry(rootKey)().state?.stateId ?? '';
  }

  private ensureLoaded(rootKey: string): void {
    if (this.loaded.has(rootKey)) return;
    this.loaded.add(rootKey);
    const stored = this.readStorage(rootKey);
    if (stored) {
      this.records.update((map) => new Map(map).set(rootKey, stored));
    }
  }

  private write(rootKey: string, record: OutboxRecord): void {
    this.records.update((map) => new Map(map).set(rootKey, record));
    this.writeStorage(rootKey, record);
  }

  private readStorage(rootKey: string): OutboxRecord | null {
    let raw: string | null;
    try {
      raw = localStorage.getItem(STORAGE_PREFIX + rootKey);
    } catch {
      // degradation-audit: reported - storage is unusable, so answers live in memory and a notice says so.
      this._storageNotice.set(STORAGE_NOTICE);
      return null;
    }
    if (raw === null) return null;
    const parsed = parseOutboxRecordCounting(raw);
    if (!parsed) {
      this.removeStorage(rootKey);
      this._storageNotice.set(UNREADABLE_NOTICE);
      return null;
    }
    if (parsed.dropped > 0) this._storageNotice.set(UNREADABLE_NOTICE);
    return parsed.record;
  }

  private writeStorage(rootKey: string, record: OutboxRecord): void {
    const empty =
      record.entries.length === 0 &&
      record.deferred.length === 0 &&
      Object.keys(record.confirmations).length === 0;
    if (empty) {
      this.removeStorage(rootKey);
      return;
    }
    try {
      localStorage.setItem(STORAGE_PREFIX + rootKey, JSON.stringify(record));
    } catch {
      // degradation-audit: reported - memory only, with a notice on the page.
      this._storageNotice.set(STORAGE_NOTICE);
    }
  }

  private removeStorage(rootKey: string): void {
    try {
      localStorage.removeItem(STORAGE_PREFIX + rootKey);
    } catch {
      // degradation-audit: reported - memory only, with a notice on the page.
      this._storageNotice.set(STORAGE_NOTICE);
    }
  }
}
