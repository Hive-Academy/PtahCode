/**
 * Plan-limit row identity (TASK_2026_2402): the row id, the scoped id used
 * to key raw windows against built rows, and window de-duplication on
 * canonical identity plus the raw reading.
 */
import type { PlanLimitWindow } from '../../types/plan-limit.types';
import { normalizeModelPoolWindow } from './model-pools';



/** Stable row identity: pool scope plus window key. */
export function limitRowId(
  window: Pick<PlanLimitWindow, 'key' | 'modelScope'>,
): string {
  return `${window.modelScope ?? ''}|${window.key}`;
}

/**
 * Row identity after pool normalisation: a group-only pooled window
 * (Gemini, Claude and GPT) gets its pool scope first, so two pools'
 * `weekly` windows never share `|weekly`. Use it wherever a raw window is
 * keyed against a built row (state maps, merges, session-vs-lane lookups).
 */
export function scopedLimitRowId(
  providerId: string,
  window: PlanLimitWindow,
): string {
  return limitRowId(normalizeModelPoolWindow(providerId, window));
}

/** Known provider aliases of a canonical window key (Kimi `other:monthly`). */
const KEY_ALIASES: Readonly<Record<string, string>> = {
  'other:five_hour': 'five_hour',
  'other:5h': 'five_hour',
  'other:limit5h': 'five_hour',
  'other:weekly': 'weekly',
  'other:7d': 'weekly',
  'other:limit7d': 'weekly',
  'other:monthly': 'monthly',
  'other:monthtotal': 'monthly',
};

/** Canonical identity: scope plus the key with known aliases resolved. */
function canonicalIdentity(window: PlanLimitWindow): string {
  const key = KEY_ALIASES[window.key.toLowerCase()] ?? window.key;
  return `${window.modelScope ?? ''}|${key}`;
}

/** The raw reading, compared exactly (never through formatted text). */
function rawReading(window: PlanLimitWindow): string {
  const used = window.used;
  const value =
    used === undefined
      ? 'none'
      : used.kind === 'percent'
        ? `p:${used.percent}`
        : `a:${used.amount}/${used.limit}/${used.unit}`;
  return `${value}|${window.resetsAt ?? ''}|${isDisabledWindow(window)}`;
}

/** True when the provider marked the window as not applying right now. */
export function isDisabledWindow(window: PlanLimitWindow): boolean {
  // Defensive read: `disabled` is an optional contract field that may be absent.
  return (
    'disabled' in window &&
    (window as { readonly disabled?: unknown }).disabled === true
  );
}

/**
 * Drops a window only when it repeats an earlier one exactly: the same
 * canonical identity (scope plus key, known aliases resolved) and the same
 * raw reading. Formatted text is never compared, so two scopes that both
 * show "Weekly 20%" stay. A repeated row id keeps the first (canonical key
 * sorts first) so track-by stays unique.
 */
export function dedupeWindows(windows: readonly PlanLimitWindow[]): PlanLimitWindow[] {
  const seen = new Set<string>();
  const ids = new Set<string>();
  return windows.filter((window) => {
    const signature = `${canonicalIdentity(window)}#${rawReading(window)}`;
    const id = limitRowId(window);
    if (seen.has(signature) || ids.has(id)) return false;
    seen.add(signature);
    ids.add(id);
    return true;
  });
}
