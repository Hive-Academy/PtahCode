import type { ConfirmationDialogOptions } from '@ptah-extension/chat';
import type { CompactRailState } from '@ptah-extension/chat-ui';
import type { RailTabFacts, RailTreeTile } from './canvas-rail-parent-resolver';
import type { RailTreeRoot } from './canvas-rail-tree';
import type { RailClearCandidate, RailClearCheck } from './canvas-rail-view';

export function isRailFinishedChild(
  state: CompactRailState | undefined,
  facts: RailTabFacts | null,
  needsYouCount: number,
): boolean {
  return state === 'done' && facts?.status === 'loaded' && needsYouCount === 0 &&
    !facts.hasQueuedInput && !facts.hasBackgroundWork;
}

/** Confirm-time identities in the same order as the parent's displayed children. */
export function railFinishedChildren<T extends RailTreeTile>(
  root: RailTreeRoot<T>,
  states: ReadonlyMap<string, CompactRailState>,
  factsFor: (tabId: string) => RailTabFacts | null,
  needsYouCount: (tabId: string) => number,
): readonly RailClearCandidate[] {
  const candidates: RailClearCandidate[] = [];
  for (const { tabId } of root.children) {
    const facts = factsFor(tabId);
    if (facts && isRailFinishedChild(states.get(tabId), facts, needsYouCount(tabId))) {
      candidates.push({ tabId, sessionId: facts.sessionId });
    }
  }
  return candidates;
}

export function railClearCheck(
  parentId: string,
  { tabId, sessionId }: RailClearCandidate,
  tree: { readonly rootOf: ReadonlyMap<string, string>; isParentRow(id: string): boolean },
  states: ReadonlyMap<string, CompactRailState>,
  factsFor: (tabId: string) => RailTabFacts | null,
  needsYouCount: (tabId: string) => number,
): RailClearCheck {
  const facts = factsFor(tabId);
  if (!facts) return 'gone';
  if (tree.rootOf.get(tabId) !== parentId || !tree.isParentRow(parentId)) return 'moved';
  if (facts.sessionId !== sessionId) return 'session changed';
  if (!isRailFinishedChild(states.get(tabId), facts, needsYouCount(tabId))) return 'no longer finished';
  return 'eligible';
}

/** Temporary message input, to become ChildTabCloseResult after #1775. */
type FinishedCloseResult = {
  readonly outcome: 'closed' | 'not-open' | 'skipped';
  readonly reason?: string;
};

export function railSkipReasonText(code: string): string {
  switch (code) {
    case 'unsent-input': return 'draft';
    case 'permission-prompt': return 'permission request';
    case 'live-turn': return 'live turn';
    default: return code.replaceAll('-', ' ');
  }
}

export function railClearFinishedMessage(
  results: readonly FinishedCloseResult[],
  denominator: number,
): string {
  if (denominator === 0) return 'No finished sessions to close';
  const closed = results.filter(result => result.outcome === 'closed').length;
  if (closed === denominator) return `Closed ${closed} finished ${closed === 1 ? 'session' : 'sessions'}`;

  const message = `Closed ${closed} of ${denominator} finished sessions`;
  const skipped = results.filter(result => result.outcome === 'skipped');
  if (skipped.length === 0) return message;

  const reasons = skipped.flatMap(({ reason }) => reason ? [railSkipReasonText(reason)] : []);
  const suffix = `${message}; ${skipped.length} skipped`;
  return reasons.length ? `${suffix}: ${reasons.join(', ')}` : suffix;
}

export function railClearFinishedConfirm(count: number, parentTitle: string): ConfirmationDialogOptions {
  const session = count === 1 ? 'session' : 'sessions';
  const tab = count === 1 ? 'tab' : 'tabs';
  return {
    title: `Close ${count} finished ${session}?`,
    message: `Closes the ${tab} of the ${count} finished child ${session} of “${parentTitle}” on this board. The parent and its running or waiting children stay open.`,
    cancelLabel: 'Keep Open',
    confirmLabel: 'Close',
    confirmStyle: 'error',
  };
}
