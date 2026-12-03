import type { ReviewFinding, Severity } from '@ptah-extension/review-contracts';
import type { PtahChartTone } from '@ptah-extension/ui';
import { CircleCheck, CircleDot, CircleX, MessageSquare, OctagonAlert, ShieldAlert, ShieldCheck, TriangleAlert, Info, type LucideIconData } from 'lucide-angular';
import type { ReviewInk } from '../review-ink.directive';
import type { TriageState } from './review-finding-view';

/**
 * Look of one severity (design-spec D, F, R9). Every class is a complete
 * literal so Tailwind sees it. `color` is a CSS colour for the stacked bar:
 * the same state ink the text classes read, with the theme colour as fallback.
 */
export interface FindingSeverityStyle {
  readonly tone: PtahChartTone;
  readonly icon: LucideIconData;
  readonly ink: ReviewInk;
  readonly accent: 'border-l-state-err' | 'border-l-state-need' | 'border-l-info' | 'border-l-base-300';
  readonly color: string;
}

export const FINDING_SEVERITY_STYLE: Readonly<Record<Severity, FindingSeverityStyle>> = {
  Critical: { tone: 'err', icon: OctagonAlert, ink: 'text-state-err', accent: 'border-l-state-err', color: 'var(--state-ink-err, oklch(var(--er)))' },
  Major: { tone: 'warn', icon: TriangleAlert, ink: 'text-state-need', accent: 'border-l-state-need', color: 'var(--state-ink-need, oklch(var(--wa)))' },
  Minor: { tone: 'info', icon: Info, ink: 'text-state-run', accent: 'border-l-info', color: 'var(--state-ink-run, oklch(var(--in)))' },
  Nitpick: { tone: 'neutral', icon: MessageSquare, ink: 'text-base-content-muted', accent: 'border-l-base-300', color: 'var(--state-ink-idle, oklch(var(--bc)))' },
};

/** Label, icon and ink of one triage state, for the summary counts. */
export const FINDING_TRIAGE_STYLE: Readonly<Record<TriageState, { readonly label: string; readonly icon: LucideIconData; readonly ink: ReviewInk }>> = {
  open: { label: 'Open', icon: CircleDot, ink: 'text-state-run' },
  accepted: { label: 'Accepted', icon: CircleCheck, ink: 'text-state-done' },
  dismissed: { label: 'Dismissed', icon: CircleX, ink: 'text-state-idle' },
};

/** Human label of a verification value; the raw value stays in the chip `title`. */
export interface FindingVerificationStyle {
  readonly label: string;
  readonly icon: LucideIconData;
  readonly ink: ReviewInk;
}

export function findingVerificationStyle(verification: ReviewFinding['verification']): FindingVerificationStyle {
  return verification === 'cross-family'
    ? { label: 'Cross-family verified', icon: ShieldCheck, ink: 'text-state-done' }
    : { label: 'Same-family · weaker', icon: ShieldAlert, ink: 'text-state-need' };
}
