import { Injectable, signal, type WritableSignal } from '@angular/core';
import type { Blueprint } from '@ptah-extension/shared';
import { emptyDraft, type BlueprintDraft } from './blueprint-flow.model';

/**
 * What the user entered on the blueprint screens, per blueprint. It lives
 * outside the page so Back and Escape keep every value: leaving the preview
 * for the list and coming back finds the same entries. A started project
 * clears its draft.
 */
@Injectable({ providedIn: 'root' })
export class BlueprintDraftStore {
  private readonly drafts = new Map<string, WritableSignal<BlueprintDraft>>();

  /** The draft of this blueprint version; a new one starts empty, with every optional feature off. */
  draftFor(blueprint: Blueprint): WritableSignal<BlueprintDraft> {
    const key = `${blueprint.id}@${blueprint.version}`;
    let draft = this.drafts.get(key);
    if (!draft) {
      draft = signal(emptyDraft(blueprint));
      this.drafts.set(key, draft);
    }
    return draft;
  }

  clear(blueprint: Blueprint): void {
    this.drafts.delete(`${blueprint.id}@${blueprint.version}`);
  }
}
