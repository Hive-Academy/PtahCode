import type {
  CompactRailBoardSummary,
  CompactRailRelation,
  CompactRailState,
} from './compact-lane.types';

const ROLLUP_ORDER: readonly CompactRailState[] = [
  'needs', 'error', 'running', 'background', 'idle', 'done',
];

const STATE_WORDS: Record<CompactRailState, { full: string; short: string }> = {
  needs: { full: 'need input', short: 'need' },
  error: { full: 'error', short: 'err' },
  running: { full: 'running', short: 'run' },
  background: { full: 'background', short: 'bg' },
  idle: { full: 'idle', short: 'idle' },
  done: { full: 'done', short: 'done' },
};

export function railRollupEntries(board: CompactRailBoardSummary) {
  return ROLLUP_ORDER.flatMap((state) => {
    const count = board.rollup.find((item) => item.state === state)?.count ?? 0;
    if (count <= 0) return [];
    const { full, short } = STATE_WORDS[state];
    const word = state === 'error' && count > 1 ? 'errors' : full;
    return [{ state, count, words: `${count} ${word}`, short }];
  });
}

function rollupWords(board: CompactRailBoardSummary): string[] {
  return railRollupEntries(board).map((entry) => entry.words);
}

export function railRollupText(board: CompactRailBoardSummary): string {
  const words = rollupWords(board);
  if (board.offBoard > 0) words.push(`+${board.offBoard} off board`);
  return words.join(' · ');
}

export function railCompactRollupText(board: CompactRailBoardSummary): string {
  const [first] = railRollupEntries(board);
  if (!first) return '';
  const rest = board.boardCount - first.count;
  return `●${first.count} ${first.short}${rest > 0 ? ` +${rest}` : ''}`;
}

export function railCompactRelationText(board: CompactRailBoardSummary): string {
  return [String(board.boardCount), railCompactRollupText(board)]
    .filter(Boolean)
    .join(' · ');
}

export function railTreeItemName(parts: {
  readonly title: string;
  readonly stateLabel: string;
  readonly relation: CompactRailRelation;
  readonly branch: string | null;
  readonly task: string | null;
  readonly asksPermission: boolean;
}): string {
  const { title, stateLabel, relation, branch, task, asksPermission } = parts;
  const { level, total, totalRunning, board, missingParentLabel } = relation;
  const name = [title, stateLabel];
  if (level === 1) {
    if (total > 0 || board) {
      name.push(`${total} child sessions (${totalRunning} running)`);
    }
    if (board) {
      name.push(`${board.boardCount} on this board: ${rollupWords(board).join(' · ')}`);
      if (board.offBoard > 0) name.push(`${board.offBoard} not on the board`);
      if (board.hiddenAttention > 0) name.push(`${board.hiddenAttention} children need input`);
    }
    if (missingParentLabel !== null) name.push(`parent: ${missingParentLabel}`);
  }
  if (branch) name.push(`branch ${branch}`);
  if (task) name.push(`task ${task}`);
  if (asksPermission) name.push('asks permission');
  return name.join(', ');
}
