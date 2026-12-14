/**
 * Plan-limit time, age and pace formats (TASK_2026_2402, design-spec §4).
 * Pure: `now` and the time zone are parameters; nothing reads the clock.
 */
import {
  formatRelative,
  resolveTimeZone,
  wallClockParts,
  zoneAbbreviation,
  type LocalTimeOptions,
} from './plan-limit-format';

const MS_PER_MINUTE = 60_000;
const MS_PER_DAY = 86_400_000;
const PACE_ON_BAND = 10;

export interface PaceVm {
  /** 0..100, how far the window has run. */
  readonly elapsedPercent: number;
  /** used% - elapsed%, signed, rounded. */
  readonly deltaPoints: number;
  readonly state: 'under' | 'on' | 'ahead';
  readonly text: string;
  readonly projectedLimitText: string | null;
  readonly estimated: boolean;
}
/** Largest absolute epoch value a JavaScript `Date` can represent. */
const MAX_DATE_MS = 8.64e15;

/**
 * A provider instant that can be shown: finite, positive (the instant
 * contract treats a nonpositive value as missing) and inside the `Date`
 * range, so `Intl` formatting cannot throw.
 */
export function isProviderInstant(
  value: number | null | undefined,
): value is number {
  return (
    typeof value === 'number' &&
    Number.isFinite(value) &&
    value > 0 &&
    value <= MAX_DATE_MS
  );
}

/** A usable `now`: finite and inside the `Date` range. */
function isClock(now: number): boolean {
  return Number.isFinite(now) && Math.abs(now) <= MAX_DATE_MS;
}

function calendarDay(instant: number, zone: string): number {
  const parts = wallClockParts(instant, zone);
  return (
    Date.UTC(Number(parts.year), Number(parts.month) - 1, Number(parts.day)) /
    MS_PER_DAY
  );
}

/**
 * Short local absolute time (§4.1): "Today 17:40", "Tomorrow 09:00",
 * "Yesterday 23:10", "Fri 09:00", "Dec 12, 09:00", "Jan 3, 2027, 09:00".
 * Calendar days are compared in the target zone. Invalid input gives `null`.
 */
export function formatResetAbsolute(
  instant: number | undefined,
  now: number,
  time: LocalTimeOptions = {},
): string | null {
  if (!isProviderInstant(instant) || !isClock(now)) return null;
  const zone = resolveTimeZone(time.timeZone);
  const parts = wallClockParts(instant, zone);
  const clock = `${parts.hour}:${parts.minute}`;
  const diff = calendarDay(instant, zone) - calendarDay(now, zone);
  if (diff === 0) return `Today ${clock}`;
  if (diff === 1) return `Tomorrow ${clock}`;
  if (diff === -1) return `Yesterday ${clock}`;
  if (diff >= 2 && diff <= 6) return `${parts.weekday} ${clock}`;
  const nowYear = wallClockParts(now, zone).year;
  return parts.year === nowYear
    ? `${parts.monthName} ${Number(parts.day)}, ${clock}`
    : `${parts.monthName} ${Number(parts.day)}, ${parts.year}, ${clock}`;
}

/**
 * Full tooltip form (§4.4): "Fri, Dec 5, 2026, 17:40 CEST
 * (2026-12-05T16:40:00Z)". Invalid input gives `null`.
 */
export function formatInstantTitle(
  instant: number | undefined,
  time: LocalTimeOptions = {},
): string | null {
  if (!isProviderInstant(instant)) return null;
  const zone = resolveTimeZone(time.timeZone);
  const parts = wallClockParts(instant, zone);
  const abbreviation = zoneAbbreviation(instant, zone, time.zoneNameLocale);
  const iso = `${new Date(instant).toISOString().slice(0, 19)}Z`;
  return (
    `${parts.weekday}, ${parts.monthName} ${Number(parts.day)}, ${parts.year}, ` +
    `${parts.hour}:${parts.minute} ${abbreviation} (${iso})`
  );
}

/**
 * Observation age (§4.3): "Updated just now", "Updated 3m ago",
 * "Updated 1h ago", "Updated 2d ago". A future instant (clock skew) is
 * "just now"; a missing one gives `null`.
 */
export function formatUpdatedAgo(
  instant: number | null | undefined,
  now: number,
): string | null {
  if (!isProviderInstant(instant) || !isClock(now)) return null;
  const minutes = Math.floor((now - instant) / MS_PER_MINUTE);
  if (minutes < 1) return 'Updated just now';
  if (minutes < 60) return `Updated ${minutes}m ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `Updated ${hours}h ago`;
  return `Updated ${Math.floor(hours / 24)}d ago`;
}

/** Row reset text: "Resets in 2h 14m", "Resets in <1m", or `null` for a passed/unknown reset. */
export function formatResetRelative(resetsAt: number, now: number): string | null {
  if (!isProviderInstant(resetsAt) || !isClock(now) || resetsAt <= now) return null;
  if (resetsAt - now < MS_PER_MINUTE) return 'Resets in <1m';
  return `Resets ${formatRelative(resetsAt, now)}`;
}

/**
 * Coarse reset span for the row's status column: "3h", "2d", "14m", "<1m".
 * One unit only, so the column stays narrow enough for a one-line row; the
 * row's tooltip keeps {@link formatResetRelative} and the absolute instant.
 * `null` for a passed or unknown reset.
 */
export function formatResetSpan(resetsAt: number, now: number): string | null {
  if (!isProviderInstant(resetsAt) || !isClock(now) || resetsAt <= now) return null;
  const minutes = Math.floor((resetsAt - now) / MS_PER_MINUTE);
  if (minutes < 1) return '<1m';
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h`;
  return `${Math.floor(hours / 24)}d`;
}

function spanText(ms: number): string {
  // formatRelative(now + ms, now) is "in 1h 40m"; keep the span only.
  return formatRelative(ms, 0).replace(/^in /, '');
}

export interface PaceInput {
  readonly usedPercent: number;
  readonly now: number;
  readonly resetsAt?: number;
  readonly durationMins?: number;
  readonly lastResetAt?: number;
  /** The used value is an estimate. */
  readonly estimatedValue?: boolean;
}

/**
 * Pace (§4.6): how the used share compares with the elapsed share of the
 * window. `null` when the window start or end cannot be derived, or the
 * reset has passed.
 */
export function computePace(input: PaceInput): PaceVm | null {
  const { usedPercent: used, now, resetsAt, durationMins, lastResetAt } = input;
  if (!Number.isFinite(used) || !isProviderInstant(resetsAt) || !isClock(now))
    return null;
  if (resetsAt <= now) return null;
  let start: number | undefined;
  let fromDuration = false;
  if (isProviderInstant(lastResetAt)) start = lastResetAt;
  else if (durationMins !== undefined && Number.isFinite(durationMins) && durationMins > 0) {
    start = resetsAt - durationMins * MS_PER_MINUTE;
    fromDuration = true;
  }
  if (start === undefined || resetsAt <= start) return null;
  const elapsedMs = now - start;
  const elapsedPercent = Math.min(
    100,
    Math.max(0, (elapsedMs / (resetsAt - start)) * 100),
  );
  const deltaPoints = Math.round(used - elapsedPercent);
  const estimated = fromDuration || input.estimatedValue === true;
  const prefix = estimated ? '~' : '';
  const state: PaceVm['state'] =
    Math.abs(deltaPoints) <= PACE_ON_BAND
      ? 'on'
      : deltaPoints > 0
        ? 'ahead'
        : 'under';
  const text =
    state === 'on'
      ? `${prefix}On pace`
      : state === 'ahead'
        ? `${prefix}${deltaPoints} pts ahead of pace`
        : `${prefix}${Math.abs(deltaPoints)} pts under pace`;
  let projectedLimitText: string | null = null;
  if (elapsedPercent >= 10 && used > 0 && used < 100 && elapsedMs > 0) {
    const msToFull = (100 - used) / (used / elapsedMs);
    if (now + msToFull < resetsAt)
      projectedLimitText = `limit in ~${spanText(msToFull)}`;
  }
  return {
    elapsedPercent,
    deltaPoints,
    state,
    text,
    projectedLimitText,
    estimated,
  };
}

