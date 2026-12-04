import type { ReviewUsageTotal, StageRecord } from '@ptah-extension/review-contracts';
import type { PtahMeterTone, PtahStatus } from '@ptah-extension/ui';
import { Check, CircleAlert, Clock, LoaderCircle, Minus, X } from 'lucide-angular';
import { tokensDisplay, type UsageFigure } from '../review-usage-format';

/** Stage status to the shared status word and ink. */
export const STAGE_STATUS: Record<StageRecord['status'], PtahStatus> = {
  queued: 'queued', running: 'running', succeeded: 'completed', partial: 'needs-review',
  failed: 'failed', superseded: 'warning', skipped: 'pending', interrupted: 'warning',
};

/** The round status node of a stepper step or lens row. The icon is decorative: the status word beside it is the text. */
export interface StageStatusNode {
  readonly icon: typeof Check;
  /** Complete literal class: the ink of the node border, tint and icon. */
  readonly toneClass: 'text-state-done' | 'text-state-run' | 'text-state-need' | 'text-state-err' | 'text-state-idle';
  readonly spin: boolean;
}

const NODES: Record<StageRecord['status'], StageStatusNode> = {
  succeeded: { icon: Check, toneClass: 'text-state-done', spin: false },
  running: { icon: LoaderCircle, toneClass: 'text-state-run', spin: true },
  queued: { icon: Clock, toneClass: 'text-state-idle', spin: false },
  skipped: { icon: Minus, toneClass: 'text-state-idle', spin: false },
  partial: { icon: CircleAlert, toneClass: 'text-state-need', spin: false },
  interrupted: { icon: CircleAlert, toneClass: 'text-state-need', spin: false },
  superseded: { icon: CircleAlert, toneClass: 'text-state-need', spin: false },
  failed: { icon: X, toneClass: 'text-state-err', spin: false },
};

export function stageStatusNode(status: StageRecord['status']): StageStatusNode {
  return NODES[status];
}

/** Meter ink of a lens duration bar, the same mapping the lens duration chart uses. */
export function stageMeterTone(status: StageRecord['status']): PtahMeterTone {
  if (status === 'succeeded') return 'ok';
  if (status === 'failed') return 'err';
  return status === 'partial' || status === 'interrupted' || status === 'superseded' ? 'warn' : 'neutral';
}

export function stageLabel(stage: StageRecord): string {
  if (stage.name === 'lenses' && stage.scope) return stage.scope;
  if (stage.name === 'lens-attempt' && stage.scope) return `Earlier lens try (${stage.scope})`;
  return {
    discovery: 'Discovery', context: 'Context', checks: 'Checks', triage: 'Triage', lenses: 'Lenses',
    'lens-attempt': 'Earlier lens try', verification: 'Verification', identity: 'Identity', publication: 'Publication',
  }[stage.name];
}

/** Seconds below one minute, then minutes and seconds (900000 ms -> "15m", 182000 ms -> "3m 2s"). */
export function formatStageDuration(ms: number): string {
  const total = Math.round(ms / 1000);
  if (total < 60) return `${total}s`;
  const minutes = Math.floor(total / 60); const seconds = total % 60;
  return seconds ? `${minutes}m ${seconds}s` : `${minutes}m`;
}

const COMPACT_DIGITS = 3;
const COMPACT = new Intl.NumberFormat('en-US', { notation: 'compact', maximumSignificantDigits: COMPACT_DIGITS });

/** Rounds down to the significant digits the compact form shows, so a lower bound never grows (634,500 -> 634,000). */
function floorToCompactDigits(value: number): number {
  if (value < 10 ** COMPACT_DIGITS) return Math.floor(value);
  const factor = 10 ** (Math.floor(Math.log10(value)) + 1 - COMPACT_DIGITS);
  return Math.floor(value / factor) * factor;
}

/**
 * A token total in compact form (`1.07M`, `634K`). The exact sentence of `tokensDisplay`
 * stays as `srText` (screen readers and the `title` tooltip); a lower bound keeps its `≥`,
 * rounds down so it never overstates the reported count, and an unknown total stays `—`, never 0.
 */
export function compactTokensDisplay(usage: ReviewUsageTotal | null | undefined): UsageFigure {
  const exact = tokensDisplay(usage);
  if (!usage || usage.totalTokens === null) return exact;
  const short = COMPACT.format(usage.tokensPartial ? floorToCompactDigits(usage.totalTokens) : usage.totalTokens);
  return { ...exact, text: usage.tokensPartial ? `≥ ${short}` : short };
}

export type FamilyVariant = 'cross' | 'same' | 'missing';

/** The lane family against the verifier family of a lens. */
export interface FamilyPair {
  readonly variant: FamilyVariant;
  /** Visible text; hidden from screen readers in favour of `srText`. */
  readonly text: string;
  readonly srText: string;
}

const UNAVAILABLE = 'Unavailable';

/** Compares the two families only when both are known; a missing side prints the known family and "Unavailable". */
export function familyPair(laneFamily: string | null | undefined, verifierFamily: string | null | undefined): FamilyPair {
  const lane = laneFamily?.trim() || null;
  const verifier = verifierFamily?.trim() || null;
  const spoken = `Lane family ${lane ?? UNAVAILABLE}, verifier family ${verifier ?? UNAVAILABLE}`;
  if (!lane || !verifier) {
    const text = lane ? `${lane} → verifier ${UNAVAILABLE}` : verifier ? `lane family ${UNAVAILABLE} → ${verifier}` : `Families ${UNAVAILABLE.toLowerCase()}`;
    return { variant: 'missing', text, srText: spoken };
  }
  // Exact equality, the same rule the verification stage uses to pick a cross-family verifier.
  if (lane === verifier) {
    return { variant: 'same', text: `${lane} → ${verifier}`, srText: `${spoken}; same family` };
  }
  return { variant: 'cross', text: `${lane} → ${verifier}`, srText: spoken };
}
