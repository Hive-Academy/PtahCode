import { Injectable, computed, signal, type Signal } from '@angular/core';
import type { SessionRowActionsService } from '@ptah-extension/chat';

type RenameResult = Awaited<ReturnType<SessionRowActionsService['rename']>>;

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

  readonly composing = computed<ReadonlySet<string>>(() =>
    new Set([...this.entries().values()].filter(entry => entry.composing).map(entry => entry.tabId)),
  );

  entry(tabId: string): Signal<RailRenameEntry | null> {
    return computed(() => this.entries().get(tabId) ?? null);
  }

  open(tabId: string, draft: string): number {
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
    if (this.current(tabId, token)) this.write(tabId, null);
  }

  retain(tabIds: ReadonlySet<string>): void {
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
    if (!entry) return;
    if (result !== 'failed') {
      this.close(tabId, token);
      return;
    }
    // A retry gets a new token while the same popover and draft stay open.
    this.write(tabId, {
      ...entry,
      token: ++this.nextToken,
      renaming: false,
      error: "Couldn't rename. Try again.",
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
