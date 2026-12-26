/**
 * Tabs whose questions go to the project page instead of question cards.
 *
 * The query builder removes `AskUserQuestion` from such a session
 * (`Options.disallowedTools`); this registry is the backstop in
 * `canUseTool`, which denies a call that still arrives. A tab can have a
 * resumed query start before the old one is released, so registrations are
 * counted and a tab stays registered until every holder released it.
 */

/** Deny text for `AskUserQuestion` in a page-questions session. */
export const PAGE_QUESTION_DENY_MESSAGE =
  'Do not ask here. Add the question to the project page with ptah_project_state_update (questions) and go on.';

export class PageQuestionPolicy {
  private readonly holds = new Map<string, number>();

  /** Register `tabId`; the returned function releases this registration once. */
  hold(tabId: string): () => void {
    this.holds.set(tabId, (this.holds.get(tabId) ?? 0) + 1);
    let released = false;
    return () => {
      if (released) return;
      released = true;
      const left = (this.holds.get(tabId) ?? 1) - 1;
      if (left <= 0) this.holds.delete(tabId);
      else this.holds.set(tabId, left);
    };
  }

  has(tabId: string | undefined): boolean {
    return tabId !== undefined && this.holds.has(tabId);
  }
}
