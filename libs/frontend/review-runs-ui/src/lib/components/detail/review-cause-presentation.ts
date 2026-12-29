import type { ReviewRun, ReviewStageStopCause, ReviewStatusSync, StageRecord } from '@ptah-extension/review-contracts';
import { stageModelNote } from '../review-stage-lane';

export interface CausePresentation { label: string; icon: string; tone: 'warn' | 'err'; detail: string }
const CAUSES: Record<ReviewStageStopCause, CausePresentation> = {
  'usage-limit': { label: 'Usage limit', icon: 'Gauge', tone: 'warn', detail: 'Reset time unknown' },
  auth: { label: 'Lane sign-in failed', icon: 'KeyRound', tone: 'err', detail: "The lane's provider rejected its credentials." },
  timeout: { label: 'Lane timed out', icon: 'TimerOff', tone: 'err', detail: 'No result before the lane time limit (15 min).' },
  deadline: { label: 'Run deadline reached', icon: 'Hourglass', tone: 'err', detail: 'The review deadline passed before the lane finished.' },
  'no-room': { label: 'No selectable lane', icon: 'Ban', tone: 'warn', detail: 'No lane was available for this stage.' },
  budget: { label: 'PR lane cap reached', icon: 'Gauge', tone: 'warn', detail: 'This review reached its lane launch budget.' },
  'operator-reserve': { label: 'Operator slot reserved', icon: 'Ban', tone: 'warn', detail: 'The concurrency setting reserves the available capacity for the operator.' },
  'review-capacity': { label: 'Review capacity full', icon: 'Gauge', tone: 'warn', detail: 'Other active review lanes occupied all review slots.' },
  'output-missing': { label: 'No output produced', icon: 'FileX', tone: 'err', detail: 'The lane ended without writing a result.' },
  'output-invalid': { label: 'Output was invalid', icon: 'FileWarning', tone: 'err', detail: 'The result did not match the expected format.' },
  'source-mutated': { label: 'Source changed during review', icon: 'ShieldAlert', tone: 'err', detail: 'The lane modified the checkout, so its result was discarded.' },
  'lane-failed': { label: 'Lane failed', icon: 'CircleX', tone: 'err', detail: '' },
  other: { label: 'Other', icon: 'CircleQuestionMark', tone: 'warn', detail: '' },
};
export function causePresentation(cause: ReviewStageStopCause | null | undefined): CausePresentation {
  return CAUSES[cause ?? 'other'] ?? CAUSES.other;
}
export interface CauseDetail { text: string; title: string | null }

export function truncateReviewDetail(text: string): CauseDetail {
  return { text: text.slice(0, 160), title: text.length > 160 ? text : null };
}

export interface CauseRow { cause: ReviewStageStopCause; resetAt: string | null; stages: StageRecord[]; lanes: string[]; details: CauseDetail[] }
export interface NoteRow { label: string; icon: 'ShieldOff' | 'Replace'; tone: 'warn' | 'info'; detail: string; stages: StageRecord[]; lanes: string[] }
export interface CauseSummary { rows: CauseRow[]; notes: NoteRow[] }

/** A current lens record: the backend names the latest try of each lens `lenses` with the lens in `scope`. */
function isCurrentLens(stage: StageRecord): boolean {
  return stage.name === 'lenses' && !!stage.scope;
}
/** Lens records (current or an earlier try) keep their sanitized `error`; the backend masks every other stage's text. */
function isLensRecord(stage: StageRecord): boolean {
  return isCurrentLens(stage) || stage.name === 'lens-attempt';
}

function stageCause(stage: StageRecord): ReviewStageStopCause | null {
  return stage.stop?.cause ?? (!stage.stop && isLensRecord(stage) && stage.error ? 'other' : null);
}

export function groupCauses(run: ReviewRun | null | undefined): CauseSummary {
  const rows: CauseRow[] = [];
  const modelNotes: NoteRow[] = [];
  let limitNote: NoteRow | undefined;
  for (const stage of run?.stages ?? []) {
    if (stage.stop?.limitCheckSkipped) {
      limitNote ??= { label: 'Ran without a limit check', icon: 'ShieldOff', tone: 'warn', detail: 'Usage limits could not be checked for this lane.', stages: [], lanes: [] };
      limitNote.stages.push(stage);
      if (stage.lane && !limitNote.lanes.includes(stage.lane)) limitNote.lanes.push(stage.lane);
    }
    const model = stageModelNote(stage);
    if (model) modelNotes.push({ ...model, icon: 'Replace', stages: [stage], lanes: stage.lane ? [stage.lane] : [] });
    const cause = stageCause(stage);
    if (!cause) continue;
    const resetAt = stage.stop?.resetAt ?? null;
    let row = rows.find((item) => item.cause === cause && item.resetAt === resetAt);
    if (!row) { row = { cause, resetAt, stages: [], lanes: [], details: [] }; rows.push(row); }
    row.stages.push(stage);
    if (stage.lane && !row.lanes.includes(stage.lane)) row.lanes.push(stage.lane);
    if (isLensRecord(stage) && stage.error && (cause === 'other' || cause === 'lane-failed' || cause === 'output-invalid')) {
      row.details.push(truncateReviewDetail(stage.error));
    }
  }
  const order = Object.keys(CAUSES);
  rows.sort((a, b) => order.indexOf(a.cause) - order.indexOf(b.cause));
  return { rows, notes: [...(limitNote ? [limitNote] : []), ...modelNotes] };
}

export function usageResetDetail(resetAt: string | null | undefined, now: number): string {
  const time = resetAt ? new Date(resetAt) : null;
  if (!time || !Number.isFinite(time.getTime())) return 'Reset time unknown';
  const clock = `${String(time.getHours()).padStart(2, '0')}:${String(time.getMinutes()).padStart(2, '0')}`;
  return time.getTime() > now ? `Resets ${clock}` : `Limit reset at ${clock}`;
}

export function causeLensCount(run: ReviewRun | null | undefined): { affected: number; total: number } | null {
  if ((run?.stages?.length ?? 0) >= 16) return null;
  const lenses = (run?.stages ?? []).filter(isCurrentLens);
  return { affected: lenses.filter((stage) => stageCause(stage) !== null).length, total: lenses.length };
}

export interface StatusSyncPresentation { state: 'written' | 'waiting' | 'retrying' | 'failed' | 'superseded'; label: string; tone: 'info' | 'warning' | 'error'; title: string }
export function statusSyncPresentation(sync: ReviewStatusSync | null | undefined): StatusSyncPresentation | null {
  if (!sync) return null;
  const labels = { auth: 'Bot authentication refused', 'rate-limit': 'GitHub rate limit reached', timeout: 'Timed out talking to GitHub', superseded: 'A newer attempt owns the GitHub status.', other: 'Status sync failed' };
  if (sync.kind === 'superseded') return { state: 'superseded', label: labels.superseded, tone: 'info', title: '' };
  if (!sync.error) return sync.pending ? { state: 'waiting', label: 'GitHub status is waiting to be written.', tone: 'info', title: '' } : { state: 'written', label: 'Written', tone: 'info', title: 'GitHub status' };
  return { state: sync.pending ? 'retrying' : 'failed', label: labels[sync.kind ?? 'other'] ?? labels.other, tone: sync.pending ? 'warning' : 'error', title: sync.pending ? 'GitHub status not updated' : 'GitHub status could not be written' };
}
