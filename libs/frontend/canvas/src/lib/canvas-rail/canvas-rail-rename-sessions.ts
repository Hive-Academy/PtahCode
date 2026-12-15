import { Injectable, computed, signal, type Signal } from '@angular/core';
import type { SessionRowActionsService } from '@ptah-extension/chat';

type RenameResult = Awaited<ReturnType<SessionRowActionsService['rename']>>;

const RENAME_FAILED = "Couldn't rename. Try again.";

export interface RailRenameEntry {
  readonly tabId: string;
  readonly token: number;
  readonly draft: string;
  readonly composing: boolean;
  readonly renaming: boolean;
  readonly error: string;
}

@Injectable({ providedIn: 'root' })
export class CanvasRailRenameSessions {
  private readonly entries = signal<ReadonlyMap<string, RailRenameEntry>>(new Map());
  private nextToken = 0;
  /** Tokens of submits whose panel closed while the request ran, mapped to their tab id. */
  private readonly dismissedInFlight = new Map<number, string>();

  readonly composing = computed<ReadonlySet<string>>(() =>
    new Set([...this.entries().values()].filter(entry => entry.composing).map(entry => entry.tabId)),
  );

  entry(tabId: string): Signal<RailRenameEntry | null> {
    return computed(() => this.entries().get(tabId) ?? null);
  }

  open(tabId: string, draft: string): number {
    // A submit in flight keeps its entry, so its result still closes the panel or shows the error.
    const inFlight = this.entries().get(tabId);
    if (inFlight?.renaming) return inFlight.token;
    const token = ++this.nextToken;
    this.write(tabId, { tabId, token, draft, composing: false, renaming: false, error: '' });
    return token;
  }

  setDraft(tabId: string, token: number, draft: string): void {
    const entry = this.current(tabId, token);
    if (entry && !entry.renaming) this.write(tabId, { ...entry, draft, error: '' });
  }

  setComposing(tabId: string, token: number, composing: boolean): void {
    const entry = this.current(tabId, token);
    if (entry && entry.composing !== composing) this.write(tabId, { ...entry, composing });
  }

  submit(tabId: string, token: number, run: (name: string) => Promise<RenameResult>): void {
    const entry = this.current(tabId, token);
    if (!entry || entry.renaming || entry.composing) return;
    this.write(tabId, { ...entry, renaming: true, error: '' });
    void this.finish(entry, run);
  }

  close(tabId: string, token: number): void {
    const entry = this.current(tabId, token);
    if (!entry) return;
    if (entry.renaming) this.dismissedInFlight.set(token, tabId);
    this.write(tabId, null);
  }

  retain(tabIds: ReadonlySet<string>): void {
    for (const [token, tabId] of this.dismissedInFlight) {
      if (!tabIds.has(tabId)) this.dismissedInFlight.delete(token);
    }
    this.entries.update(entries => {
      const retained = new Map([...entries].filter(([id]) => tabIds.has(id)));
      return retained.size === entries.size ? entries : retained;
    });
  }

  private async finish(
    { tabId, token, draft }: RailRenameEntry,
    run: (name: string) => Promise<RenameResult>,
  ): Promise<void> {
    let result: RenameResult;
    try {
      result = await run(draft);
    } catch {
      result = 'failed';
    }

    const entry = this.current(tabId, token);
    if (!entry) {
      // The panel was dismissed during the request. A failure opens it again with the error,
      // unless a newer Rename of this tab is open or the tab is gone.
      const dismissed = this.dismissedInFlight.delete(token);
      if (dismissed && result === 'failed' && !this.entries().has(tabId)) {
        this.write(tabId, {
          tabId,
          token: ++this.nextToken,
          draft,
          composing: false,
          renaming: false,
          error: RENAME_FAILED,
        });
      }
      return;
    }
    if (result !== 'failed') {
      this.close(tabId, token);
      return;
    }
    // A retry gets a new token while the same popover and draft stay open.
    this.write(tabId, {
      ...entry,
      token: ++this.nextToken,
      renaming: false,
      error: RENAME_FAILED,
    });
  }

  private current(tabId: string, token: number): RailRenameEntry | undefined {
    const entry = this.entries().get(tabId);
    return entry?.token === token ? entry : undefined;
  }

  private write(tabId: string, entry: RailRenameEntry | null): void {
    this.entries.update(entries => {
      const next = new Map(entries);
      if (entry) next.set(tabId, entry);
      else next.delete(tabId);
      return next;
    });
  }
}
