import type { EditRefusal, OpenReason } from './delegate-first-state';

const REFUSAL_GUIDANCE = [
  'Give this work to a lane. Call ptah_agent_spawn with the task and its deliverables, and do not name a lane (no cli, no ptahCliId). Ptah ranks the lanes and starts one. If you have a current route card, pass its route instead.',
  'If that run fails, call ptah_agent_spawn with the same route, the fallback lane of the card and a pinReason. Ptah accepts this fallback only after the first lane of the card was started. Ptah ignores any other lane that the user did not name.',
  'Still direct: reads, checks, commits, pushes, pull requests, files under .ptah/specs and .ptah/tmp, HANDOFF.md, files outside the repository, and files with conflict markers. A built-in subagent (Agent or Task) is not a replacement for a lane.',
  'After a lane ends you can fix up to 3 files and 120 lines directly. If a lane ends without a result, direct edits open.',
] as const;

export function refusalText(refusal: EditRefusal, lines: number): string {
  return [
    `Delegate-first: this edit was not made, because ${refusalDetail(refusal, lines)}. The direct limit is 1 file, 2 edit calls and 40 lines.`,
    ...REFUSAL_GUIDANCE,
  ].join('\n');
}

/** `null` means that no lane can take work, without an open state. */
export function noticeText(reason: OpenReason | null): string {
  return `Delegate-first: direct edits are open, because ${noticeReason(reason)}. Prefer a lane for the next larger change.`;
}

function refusalDetail(refusal: EditRefusal, lines: number): string {
  switch (refusal) {
    case 'second-file':
      return 'it changes a second file';
    case 'lines':
      return `it adds about ${lines} lines and passes the line limit`;
    case 'calls':
      return 'it is a third edit call';
    case 'repair-used':
      return 'the repair window is used';
  }
}

function noticeReason(reason: OpenReason | null): string {
  if (reason === null) return 'no lane can take work now';
  return reason.kind === 'lane-no-result'
    ? 'the last lane of this session ended without a result'
    : `Ptah could not start a lane (${reason.cause})`;
}
