import { Check, FileText, LoaderCircle, TriangleAlert, X } from 'lucide-angular';
import { isAgentBudgetStopReason } from '@ptah-extension/shared';
import type { LaneEventRow } from './lane-event-row.types';

export type LaneEventTone = 'run' | 'done' | 'need' | 'err' | 'neutral';
export interface LaneEventChip {
  readonly label: string;
  readonly tone: LaneEventTone;
  readonly icon: typeof Check;
  readonly title?: string;
}
export interface LaneEventStat {
  readonly label: string;
  readonly value: string;
  readonly compact: string;
}
export interface LaneEventMetrics {
  readonly model?: string;
  readonly usageTotals?: {
    readonly model?: string;
    readonly totalTokens?: number;
    readonly inputTokens?: number;
    readonly outputTokens?: number;
    readonly costUsd?: number;
  } | null;
}
export interface LaneDeliverableDetail {
  readonly path: string;
  readonly state: string;
  readonly written: boolean;
}
export interface LaneCompletionDetails {
  readonly status?: string;
  readonly duration?: string;
  readonly exitCode?: number;
  readonly reports?: number;
  readonly reportsFailed?: number;
  readonly deliverables?: readonly LaneDeliverableDetail[] | null;
  readonly task?: string;
  readonly cliSessionId?: string;
  readonly extra: readonly string[];
}

export function laneEventTime(timestamp: number): string {
  return new Date(timestamp).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit', hour12: true });
}

/** Parse known envelope fields while retaining unrecognized lines verbatim. */
export function parseLaneCompletion(body: string): LaneCompletionDetails {
  let status: string | undefined;
  let duration: string | undefined;
  let exitCode: number | undefined;
  let reports: number | undefined;
  let reportsFailed: number | undefined;
  let deliverables: LaneDeliverableDetail[] | null | undefined;
  let task: string | undefined;
  let cliSessionId: string | undefined;
  const extra: string[] = [];
  let inDeliverables = false;
  // The producer appends the lane's own report after this line; it is quoted text, never fields.
  let inClosingReport = false;
  for (const line of body.split(/\r?\n/)) {
    if (!line.trim()) continue;
    if (inClosingReport) { extra.push(line); continue; }
    if (line === 'Closing report:') { inClosingReport = true; inDeliverables = false; extra.push(line); continue; }
    const first = /^Lane [^\r\n]+ finished: (.+?)(?: \(exit code (-?\d+)\))? after (\d+(?:ms|s)|\d+m \d+s)\.$/.exec(line);
    if (first && duration === undefined) {
      status = first[1];
      exitCode = first[2] === undefined ? undefined : Number(first[2]);
      duration = first[3];
      inDeliverables = false;
      continue;
    }
    // The first match wins: a child recap further down can repeat these prefixes.
    // The producer writes the task line before the deliverables; a later one is quoted text.
    if (line.startsWith('Task: ') && deliverables === undefined && reports === undefined) {
      task ??= line.slice(6);
      inDeliverables = false;
      continue;
    }
    if (line.startsWith('Deliverables: none were declared at spawn')) {
      deliverables = null;
      inDeliverables = false;
      continue;
    }
    if (line === 'Deliverables:') { deliverables = []; inDeliverables = true; continue; }
    if (inDeliverables && line.startsWith('- ')) {
      const file = /^- (.+) — (MISSING|EMPTY|\d+ bytes(?: \(NOT written by this run\))?(?: \(found outside the task folder, check by hand\))?)$/.exec(line);
      if (file) {
        (deliverables as LaneDeliverableDetail[]).push({
          path: file[1], state: file[2],
          written: !/^(?:MISSING|EMPTY)$|\(NOT written by this run\)|\(found outside the task folder/.test(file[2]),
        });
        continue;
      }
    }
    inDeliverables = false;
    const count = /^Reports sent by this lane before it ended: (\d+)\.$/.exec(line);
    if (count) { reports = Number(count[1]); continue; }
    // Only the producer's full form (with the resume suffix) names the session; a bare line is quoted text.
    const session = /^CLI Session ID: (.+?) — pass it as resume_session_id.*$/.exec(line);
    if (session) { cliSessionId ??= session[1]; continue; }
    const delivery = /^Report delivery: \d+ sent; (\d+) failed\.$/.exec(line);
    if (delivery) reportsFailed = Number(delivery[1]);
    // The failed-report recovery step must stay visible; other Next lines are prompts for the parent.
    if (/^Next: \d+ report attempts failed/.test(line)) { extra.push(line); continue; }
    if (line.startsWith('Next:') ||
      line.startsWith('Read the lane output before you trust this result') ||
      line.startsWith('declare "deliverables"')) continue;
    extra.push(line);
  }
  return { status, duration, exitCode, reports, reportsFailed, deliverables, task, cliSessionId, extra };
}

/**
 * Why a failure card no longer reads as current: a later run of the same lane or CLI session
 * finished the work. It is decided from the host's facts in the envelope tag, never from text.
 */
export type LaneStaleReason = 'superseded';

/** How one completion ended, as the chip and the stale rule both read it. */
export interface LaneRowOutcome {
  readonly completed: LaneEventRow['events'][number] | undefined;
  readonly completion: LaneCompletionDetails | null;
  readonly timedOut: boolean;
  readonly stopped: boolean;
  readonly budgetStop: boolean;
  readonly failed: boolean;
  readonly unverified: boolean;
  readonly noDeliverable: boolean;
  /** The card reads as a failure or as incomplete work (red or amber), not as a stop or a finish. */
  readonly needsAttention: boolean;
  /** The lane finished and nothing about it is a failure, a stop or a missing deliverable. */
  readonly finishedWell: boolean;
}

/** The outcome of one completion event; `undefined` is a row that has not completed. */
export function laneCompletionOutcome(completed: LaneEventRow['events'][number] | undefined): LaneRowOutcome {
  const completion = completed ? parseLaneCompletion(completed.body) : null;
  const status = (completed?.status ?? completion?.status ?? '').toLowerCase();
  const verdict = (completed?.verdict ?? '').toLowerCase();
  const timedOut = status === 'timeout' || status === 'timed out';
  // A `stopped` verdict is a caller stop (the user's Stop or ptah_agent_stop).
  const stopped = status === 'stopped' || status === 'cancelled' || verdict === 'stopped';
  const budgetStop = stopped && isAgentBudgetStopReason(completed?.stopReason);
  const failed = ['failed', 'error', 'killed'].includes(status)
    || (verdict === 'failed' && (!stopped || Boolean(completed?.stopReason) && !budgetStop));
  const unverified = verdict === 'unverified';
  // The producer says a no-deliverable lane is NOT done (lane-completion-envelope.ts).
  const noDeliverable = verdict === 'no-deliverable';
  const needsAttention = timedOut || (!budgetStop && (failed || (Boolean(completed) && !stopped && noDeliverable)));
  const finishedWell = Boolean(completed) && !timedOut && !stopped && !failed && !noDeliverable && status !== 'handed-off';
  return { completed, completion, timedOut, stopped, budgetStop, failed, unverified, noDeliverable, needsAttention, finishedWell };
}

/**
 * The outcome the card shows: its newest completion. When every completion carries the host's
 * completion time, the latest time wins and, on a tie, the one that needs attention; a late
 * notice of an older run must not turn a newer failure green. Without times, the last by arrival.
 */
export function laneRowOutcome(row: LaneEventRow): LaneRowOutcome {
  const completions = row.events.filter(event => event.kind === 'completed');
  if (completions.length > 1 && completions.every(event => event.completedAt !== undefined)) {
    const outcomes = completions.map(event => laneCompletionOutcome(event));
    let best = 0;
    for (let i = 1; i < outcomes.length; i++) {
      const at = completions[i].completedAt as number;
      const bestAt = completions[best].completedAt as number;
      if (at > bestAt || (at === bestAt && outcomes[i].needsAttention && !outcomes[best].needsAttention)) best = i;
    }
    return outcomes[best];
  }
  return laneCompletionOutcome(completions.at(-1));
}

/** A superseded failure keeps its words but loses its alarm tone: it is history, not a task for the user. */
function staleChip(chip: LaneEventChip): LaneEventChip {
  return { label: 'Superseded', tone: 'neutral', icon: FileText, title: `${chip.label}: a later run finished this work` };
}

export function deriveLaneEventPresentation(row: LaneEventRow, metrics: LaneEventMetrics | null = null, laterCompleted = false, monitorStatus: string | null = null, stale: LaneStaleReason | null = null): {
  readonly chip: LaneEventChip;
  readonly files: readonly string[];
  readonly images: number;
  readonly stats: readonly LaneEventStat[];
  readonly summary: string;
  readonly completion: LaneCompletionDetails | null;
  readonly peerTitle: string | null;
} {
  const { completed, completion, timedOut, stopped, budgetStop, failed, unverified, noDeliverable, needsAttention } = laneRowOutcome(row);
  const liveChip: LaneEventChip = timedOut
    ? { label: 'Timed out', tone: 'err', icon: TriangleAlert }
    : budgetStop ? { label: 'Budget stop', tone: 'need', icon: TriangleAlert }
    : failed ? { label: 'Failed', tone: 'err', icon: X }
    : stopped ? { label: 'Stopped', tone: 'neutral', icon: FileText }
    : completed && noDeliverable ? { label: 'Incomplete · no deliverable', tone: 'need', icon: TriangleAlert }
    : completed ? { label: 'Completed', tone: 'done', icon: Check,
      ...(unverified
        ? { title: completion?.deliverables?.some(file => /found outside the task folder/.test(file.state))
          ? 'a deliverable was found outside the task folder: check it by hand'
          : 'deliverables not checked' }
        : {}) }
    : monitorStatus === 'running' && !laterCompleted
      ? { label: 'Running', tone: 'run', icon: LoaderCircle }
      : { label: 'Report', tone: 'neutral', icon: FileText };
  const chip = stale && needsAttention ? staleChip(liveChip) : liveChip;

  const stats: LaneEventStat[] = [];
  // First, because the collapsed card truncates the end of the stat line.
  if (completion?.reportsFailed) {
    const failedReports = completion.reportsFailed;
    stats.push({ label: 'Failed reports', value: String(failedReports), compact: `${failedReports} failed ${failedReports === 1 ? 'report' : 'reports'}` });
  }
  if (completion?.duration) stats.push({ label: 'Duration', value: completion.duration, compact: completion.duration });
  const reportCount = completion?.reports ?? row.events.filter(event => event.kind === 'report').length;
  if (completion?.reports !== undefined || reportCount > 0) {
    stats.push({ label: 'Reports', value: String(reportCount), compact: `${reportCount} ${reportCount === 1 ? 'report' : 'reports'}` });
  }
  if (completion?.exitCode !== undefined && completion.exitCode !== 0) {
    stats.push({ label: 'Exit', value: String(completion.exitCode), compact: `exit ${completion.exitCode}` });
  }
  if (completion?.deliverables?.length) {
    const written = completion.deliverables.filter(file => file.written).length;
    const count = completion.deliverables.length;
    stats.push({ label: 'Deliverables', value: `${written}/${count} files`, compact: `${written}/${count} files` });
  }
  if (budgetStop && (noDeliverable || unverified)) {
    const label = noDeliverable ? 'No deliverable' : 'Unverified';
    stats.push({ label: 'Verdict', value: label, compact: label });
  }
  const model = metrics?.usageTotals?.model ?? metrics?.model;
  if (model) stats.push({ label: 'Lane total model', value: model, compact: `lane total ${model}` });
  const usage = metrics?.usageTotals;
  const tokens = usage?.totalTokens ?? (usage?.inputTokens !== undefined && usage.outputTokens !== undefined
    ? usage.inputTokens + usage.outputTokens : undefined);
  if (tokens !== undefined && Number.isFinite(tokens)) {
    stats.push({ label: 'Lane total tokens', value: tokens.toLocaleString('en-US'), compact: `lane total ${tokens.toLocaleString('en-US')} tokens` });
  }
  if (usage?.costUsd !== undefined && Number.isFinite(usage.costUsd)) {
    stats.push({ label: 'Lane total cost', value: `$${usage.costUsd.toFixed(3)}`, compact: `lane total $${usage.costUsd.toFixed(3)}` });
  }

  const report = row.events.filter(event => event.kind === 'report').at(-1);
  const reportLine = report?.body.split(/\r?\n/).find(line => line.trim())?.trim();
  const elapsed = completion?.duration ? ` ${failed || timedOut || stopped ? 'after' : 'in'} ${completion.duration}` : '';
  const exit = failed && completion?.exitCode !== undefined && completion.exitCode !== 0 ? ` (exit ${completion.exitCode})` : '';
  const summary = budgetStop ? `Stopped by budget${elapsed}`
    : reportLine ?? (timedOut ? `Timed out${elapsed}` : failed ? `Failed${elapsed}${exit}`
      : stopped ? `Stopped${elapsed}` : completed ? `Finished${elapsed}` : chip.label);
  const peer = row.peerLabel.trim();
  const names = new Set([row.agent.trim().toLowerCase(), row.cli.trim().toLowerCase()]);
  const peerTitle = peer && !peer.toLowerCase().split(/\s*[·•]\s*/).every(part => names.has(part)) ? peer : null;
  return {
    chip, stats, summary, completion, peerTitle,
    files: row.events.flatMap(event => event.files ?? []),
    images: row.events.reduce((count, event) => count + (event.imageCount ?? 0), 0),
  };
}
