import type { ChildTabCloseBlocker, ConfirmationDialogOptions } from '@ptah-extension/chat';
import type { ChildTabCloseService } from '@ptah-extension/chat-state';
import type { CompactRailState } from '@ptah-extension/chat-ui';
import type { ChildTabCloseResult, ChildTabCloseSkipReason } from '@ptah-extension/shared';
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
  blockerOf: (tabId: string) => ChildTabCloseSkipReason | null,
): readonly RailClearCandidate[] {
  const candidates: RailClearCandidate[] = [];
  for (const { tabId } of root.children) {
    const facts = factsFor(tabId);
    if (facts && isRailFinishedChild(states.get(tabId), facts, needsYouCount(tabId)) && !blockerOf(tabId)) {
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
  blockerOf: (tabId: string) => ChildTabCloseSkipReason | null,
): RailClearCheck {
  const facts = factsFor(tabId);
  if (!facts) return 'gone';
  if (tree.rootOf.get(tabId) !== parentId || !tree.isParentRow(parentId)) return 'moved';
  if (facts.sessionId !== sessionId) return 'session changed';
  const blocked = blockerOf(tabId);
  if (blocked) return { blocked };
  if (!isRailFinishedChild(states.get(tabId), facts, needsYouCount(tabId))) return 'no longer finished';
  return 'eligible';
}

export function closeFinishedChild(
  closer: Pick<ChildTabCloseService, 'closeIfSafe'>,
  blocker: Pick<ChildTabCloseBlocker, 'blockerOf'>,
  tabId: string,
  expectedSessionId: string | null,
): Promise<ChildTabCloseResult> {
  return closer.closeIfSafe(tabId, expectedSessionId, { extraBlocker: (tab) => blocker.blockerOf(tab.id) });
}

type RailClearSkipReason = Exclude<RailClearCheck, 'eligible' | 'gone' | object> | 'workspace changed';

export type RailClearResult = ChildTabCloseResult | {
  readonly tabId: string;
  readonly outcome: 'skipped';
  readonly reason: RailClearSkipReason;
};

export function railSkipReasonText(code: ChildTabCloseSkipReason | RailClearSkipReason): string {
  switch (code) {
    case 'unsent-input': return 'draft';
    case 'permission-prompt': return 'permission request';
    case 'live-turn': return 'live turn';
    default: return code.replaceAll('-', ' ');
  }
}

export function railClearFinishedMessage(
  results: readonly RailClearResult[],
  denominator: number,
): string {
  if (denominator === 0) return 'No finished sessions to close';
  const closed = results.filter(result => result.outcome === 'closed').length;
  if (closed === denominator) return `Closed ${closed} finished ${closed === 1 ? 'session' : 'sessions'}`;

  const message = `Closed ${closed} of ${denominator} finished sessions`;
  const skipped = results.filter(result => result.outcome === 'skipped');
  if (skipped.length === 0) return message;

  const reasons = skipped.map(({ reason }) => railSkipReasonText(reason));
  return `${message}; ${skipped.length} skipped: ${reasons.join(', ')}`;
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
