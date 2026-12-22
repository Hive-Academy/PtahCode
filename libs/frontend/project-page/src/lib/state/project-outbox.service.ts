import {
  computed,
  effect,
  inject,
  Injectable,
  signal,
  untracked,
  type Signal,
} from '@angular/core';
import { ComposerRestoreService } from '@ptah-extension/chat';
import { TabManagerService } from '@ptah-extension/chat-state';
import type {
  ProjectDecision,
  ProjectPart,
  ProjectQuestion,
} from '@ptah-extension/shared';
import {
  applyOutbox,
  decisionAnswerText,
  emptyOutboxRecord,
  parseOutboxRecord,
  partRemovalText,
  questionAnswerText,
  reconcileOutbox,
  type OutboxEntry,
  type OutboxRecord,
  type ProjectView,
} from './apply-outbox';
import { ProjectStateStore } from './project-state.store';

const STORAGE_PREFIX = 'ptah.projectOutbox.v2:';
const STORAGE_NOTICE =
  'Your answers stay on this page for this session only. They could not be saved.';

/** Shown when an answer already sits in the chat box and cannot be taken back from the page. */
export const COMPOSER_TEXT_MESSAGE =
  'The answer is already in your chat box. Delete the text there.';

let entrySequence = 0;

/**
 * The answers a user has put on the page, kept locally. The page never
 * speaks as the user: an answer becomes text for the chat box, the user
 * presses Send, and the renderer sees that user message (`sent-seen`). The
 * file records a decision only when the agent writes it.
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

  private readonly records = signal<ReadonlyMap<string, OutboxRecord>>(
    new Map(),
  );
  /** Root key to the tab whose chat box holds this root's `in-composer` text. */
  private readonly composerTabs = signal<ReadonlyMap<string, string>>(
    new Map(),
  );
  private readonly loaded = new Set<string>();
  private readonly views = new Map<string, Signal<ProjectView | null>>();
  private readonly _storageNotice = signal<string | null>(null);

  /** One line shown when `localStorage` is not usable. `null` otherwise. */
  public readonly storageNotice = this._storageNotice.asReadonly();

  public constructor() {
    // The file wins: drop what it already records or contradicts.
    effect(() => {
      const entries = this.store.entries();
      const records = this.records();
      for (const [rootKey, record] of records) {
        const state = entries.get(rootKey)?.state;
        if (!state) continue;
        const next = reconcileOutbox(record, state);
        if (next !== record) {
          untracked(() => {
            this.dropQueuedText(rootKey, record, next);
            this.write(rootKey, next);
          });
        }
      }
    });

    // A user message that holds the text means the user pressed Send.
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
              message.timestamp >= (entry.composedAt ?? entry.createdAt) &&
              (message.rawContent ?? '').includes(entry.text),
          ),
        );
        if (seen.length > 0) {
          untracked(() => this.markSent(rootKey, seen));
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

  /**
   * Tells the outbox which tab's chat box holds this workspace's text, so
   * it can watch that tab for the sent message. Call it when the page opens:
   * it also covers `in-composer` entries restored from storage.
   */
  public bindTab(rootKey: string, tabId: string): void {
    if (this.composerTabs().get(rootKey) === tabId) return;
    this.composerTabs.update((map) => new Map(map).set(rootKey, tabId));
  }

  public draftDecision(
    rootKey: string,
    decision: Pick<ProjectDecision, 'id' | 'title' | 'options'>,
    optionId: string,
  ): boolean {
    const option = decision.options.find((o) => o.id === optionId);
    if (!option) return false;
    return this.draft(rootKey, {
      kind: 'decision',
      targetId: decision.id,
      value: option.id,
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
   * Why "Clear my answer" cannot work yet, or `null` when it can. An
   * `in-composer` entry whose text already reached the chat box cannot be
   * taken back from here: the user must delete the text there.
   */
  public withdrawBlockReason(rootKey: string, entryId: string): string | null {
    this.ensureLoaded(rootKey);
    const entry = this.records()
      .get(rootKey)
      ?.entries.find((e) => e.id === entryId);
    if (!entry) return null;
    if (entry.phase === 'sent-seen') return 'Ptah already has this answer.';
    if (entry.phase !== 'in-composer') return null;
    return this.composerQueueHolds(rootKey, entry.text)
      ? null
      : COMPOSER_TEXT_MESSAGE;
  }

  /**
   * "Clear my answer" and undo. Not possible once the message was seen. An
   * `in-composer` entry is cleared only when its text is still waiting in the
   * composer queue (it is taken out), or when the caller says the user
   * deleted the text from the chat box (`composerTextDeleted`). Otherwise the
   * answer could still be sent, so nothing changes and `false` comes back.
   */
  public withdraw(
    rootKey: string,
    entryId: string,
    options: { composerTextDeleted?: boolean } = {},
  ): boolean {
    this.ensureLoaded(rootKey);
    const record = this.records().get(rootKey);
    const entry = record?.entries.find((e) => e.id === entryId);
    if (!record || !entry || entry.phase === 'sent-seen') return false;
    if (
      entry.phase === 'in-composer' &&
      !this.takeFromComposerQueue(rootKey, entry.text) &&
      options.composerTextDeleted !== true
    ) {
      return false;
    }
    this.write(rootKey, {
      ...record,
      entries: record.entries.filter((e) => e.id !== entryId),
    });
    return true;
  }

  /**
   * "Put in chat box". Composes only `drafted` entries, one sentence each,
   * queues them for the tab's composer and marks them `in-composer`. Never
   * sends. A second press finds nothing to add.
   */
  public composeDrafted(rootKey: string, tabId: string): number {
    this.ensureLoaded(rootKey);
    const record = this.records().get(rootKey);
    const drafted = record?.entries.filter((e) => e.phase === 'drafted') ?? [];
    if (!record || drafted.length === 0) return 0;
    const now = Date.now();
    this.bindTab(rootKey, tabId);
    this.composer.restore(
      tabId,
      drafted.map((e) => e.text),
    );
    this.write(rootKey, {
      ...record,
      entries: record.entries.map((e) =>
        e.phase === 'drafted'
          ? { ...e, phase: 'in-composer', composedAt: now }
          : e,
      ),
    });
    return drafted.length;
  }

  /** "Put back": queue one `in-composer` entry for the chat box again. */
  public putBack(rootKey: string, tabId: string, entryId: string): boolean {
    this.ensureLoaded(rootKey);
    const record = this.records().get(rootKey);
    const entry = record?.entries.find((e) => e.id === entryId);
    if (!record || !entry || entry.phase !== 'in-composer') return false;
    const now = Date.now();
    this.bindTab(rootKey, tabId);
    this.composer.restore(tabId, [entry.text]);
    this.write(rootKey, {
      ...record,
      entries: record.entries.map((e) =>
        e.id === entryId ? { ...e, composedAt: now } : e,
      ),
    });
    return true;
  }

  /** "Yes, this is my choice": the user's own word for the option the file holds. */
  public confirmChoice(
    rootKey: string,
    decisionId: string,
    optionId: string,
  ): void {
    this.ensureLoaded(rootKey);
    const record = this.records().get(rootKey) ?? emptyOutboxRecord();
    this.write(rootKey, {
      ...record,
      stateId: record.stateId || this.currentStateId(rootKey),
      confirmations: { ...record.confirmations, [decisionId]: optionId },
    });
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
    input: Pick<OutboxEntry, 'kind' | 'targetId' | 'value' | 'text'>,
  ): boolean {
    this.ensureLoaded(rootKey);
    const record = this.records().get(rootKey) ?? emptyOutboxRecord();
    // A replaced draft must not leave its old sentence in the chat box. While
    // it is only queued it is taken out; once in the box it cannot be, so the
    // answer is not replaced.
    const replaced = record.entries.filter(
      (e) =>
        e.kind === input.kind &&
        e.targetId === input.targetId &&
        e.phase === 'in-composer',
    );
    if (replaced.some((e) => !this.composerQueueHolds(rootKey, e.text))) {
      return false;
    }
    const entry: OutboxEntry = {
      id: `a${Date.now().toString(36)}${(++entrySequence).toString(36)}`,
      ...input,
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
    for (const old of replaced) this.takeFromComposerQueue(rootKey, old.text);
    this.write(rootKey, next);
    return true;
  }

  /**
   * Reconciliation removed these `in-composer` entries. Take their text out
   * of the composer queue too, so an obsolete answer is not sent later. Text
   * the user already has in the editable chat box is not ours to change.
   */
  private dropQueuedText(
    rootKey: string,
    before: OutboxRecord,
    after: OutboxRecord,
  ): void {
    const kept = new Set(after.entries.map((e) => e.id));
    for (const entry of before.entries) {
      if (entry.phase === 'in-composer' && !kept.has(entry.id)) {
        this.takeFromComposerQueue(rootKey, entry.text);
      }
    }
  }

  /** Whether `text` still waits in the composer queue of the workspace's tab. */
  private composerQueueHolds(rootKey: string, text: string): boolean {
    const tabId = this.composerTabs().get(rootKey);
    if (tabId === undefined) return false;
    const pending = this.composer.pendingFor(tabId);
    return pending !== null && pending.includes(text.trim());
  }

  /**
   * Remove `text` from the composer queue, keeping the other waiting texts.
   * Returns false when it is not there (it already reached the chat box).
   */
  private takeFromComposerQueue(rootKey: string, text: string): boolean {
    const tabId = this.composerTabs().get(rootKey);
    if (tabId === undefined) return false;
    const pending = this.composer.pendingFor(tabId);
    const target = text.trim();
    if (pending === null || !pending.includes(target)) return false;
    const rest = pending
      .replace(target, '')
      .split('\n')
      .filter((line) => line.trim().length > 0);
    this.composer.consume(tabId);
    this.composer.restore(tabId, rest);
    return true;
  }

  private waitingRoots(): {
    rootKey: string;
    tabId: string;
    entries: OutboxEntry[];
  }[] {
    const tabIds = this.composerTabs();
    const waiting: {
      rootKey: string;
      tabId: string;
      entries: OutboxEntry[];
    }[] = [];
    for (const [rootKey, record] of this.records()) {
      const tabId = tabIds.get(rootKey);
      const entries = record.entries.filter((e) => e.phase === 'in-composer');
      if (tabId && entries.length > 0)
        waiting.push({ rootKey, tabId, entries });
    }
    return waiting;
  }

  /** `in-composer` to `sent-seen`; a decision also stores the user's confirmation. */
  private markSent(rootKey: string, seen: OutboxEntry[]): void {
    const record = this.records().get(rootKey);
    if (!record) return;
    const ids = new Set(seen.map((e) => e.id));
    const confirmations = { ...record.confirmations };
    for (const entry of seen) {
      if (entry.kind === 'decision')
        confirmations[entry.targetId] = entry.value;
    }
    this.write(rootKey, {
      ...record,
      confirmations,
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
    const record = parseOutboxRecord(raw);
    if (!record) {
      this.removeStorage(rootKey);
      return null;
    }
    return record;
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
