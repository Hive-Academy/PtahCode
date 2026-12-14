import { CONNECTION_DISPLAY_NAMES, connectionDisplayName } from '@ptah-extension/shared';
/** Pure dashboard formatting and UTC day labels. */
import {
  canonicalUsageProviderId,
  resolveModelDisplayName,
  UNKNOWN_USAGE_PROVIDER_ID,
  usageSentinelModelLabel,
} from '@ptah-extension/shared';

const DAY_MS = 24 * 60 * 60 * 1000;

/** Hard stop for day enumeration so a broken window cannot loop forever. */
const MAX_WINDOW_DAYS = 400;

// ---------------------------------------------------------------------------
// Formatting (pure; the components reuse these so every surface agrees)
// ---------------------------------------------------------------------------

const usdFormat = new Intl.NumberFormat('en-US', {
  style: 'currency',
  currency: 'USD',
});
const compactUsdFormat = new Intl.NumberFormat('en-US', {
  style: 'currency',
  currency: 'USD',
  notation: 'compact',
  maximumFractionDigits: 1,
});
const smallUsdFormat = new Intl.NumberFormat('en-US', {
  style: 'currency',
  currency: 'USD',
  maximumSignificantDigits: 2,
});
const compactTokenFormat = new Intl.NumberFormat('en-US', {
  notation: 'compact',
  maximumFractionDigits: 1,
});
const percentFormat = new Intl.NumberFormat('en-US', {
  style: 'percent',
  maximumFractionDigits: 1,
});
const shortDayFormat = new Intl.DateTimeFormat('en-US', {
  month: 'short',
  day: 'numeric',
  timeZone: 'UTC',
});
const shortDayYearFormat = new Intl.DateTimeFormat('en-US', {
  month: 'short',
  day: 'numeric',
  year: 'numeric',
  timeZone: 'UTC',
});

/** "$1,234.56" — the big total and table costs. */
export function formatUsd(value: number): string {
  return usdFormat.format(value);
}

/** "$1.2K" — chart axis labels and compact cost chips. */
export function formatCompactUsd(value: number): string {
  return compactUsdFormat.format(value);
}

/**
 * Chart axis and readout values: sub-dollar amounts keep two significant
 * digits so small scales never collapse to identical "$0" labels.
 */
export function formatChartUsd(value: number): string {
  if (value > 0 && value < 1) return smallUsdFormat.format(value);
  return compactUsdFormat.format(value);
}

/** "48B", "46.2M" — token counts everywhere. */
export function formatCompactTokens(value: number): string {
  return compactTokenFormat.format(value);
}

/** "34.3%" — share columns and quality panel. */
export function formatPercent(value: number): string {
  return percentFormat.format(value);
}

const tokenCountFormat = new Intl.NumberFormat('en-US', {
  maximumFractionDigits: 0,
});

/**
 * Table cost cells: "$1,234.56", and two significant digits ("$0.0034") for
 * a positive amount under a cent, so a real cost never reads as "$0.00".
 */
export function formatTableUsd(value: number): string {
  if (value > 0 && value < 0.01) return smallUsdFormat.format(value);
  return usdFormat.format(value);
}

/**
 * One cost cell label: `unknownLabel` when unpriced, "≥ $3.00" when the
 * known sum is a lower bound, "$3.00" otherwise.
 */
export function formatCostCell(
  costUsd: number | null,
  lowerBound: boolean,
  unknownLabel = '—',
): string {
  if (costUsd === null) return unknownLabel;
  const label = formatTableUsd(costUsd);
  return lowerBound ? `≥ ${label}` : label;
}

/**
 * Share cells: "—" when unknown, "<0.1%" for a positive share that would
 * round to "0%", ">99.9%" for a share under one that would round to "100%".
 */
export function formatShare(share: number | null): string {
  if (share === null) return '—';
  if (share > 0 && share < 0.001) return '<0.1%';
  if (share > 0.999 && share < 1) return '>99.9%';
  return formatPercent(share);
}

/** "1,200,424,998" — an exact count with thousands separators. */
export function formatCount(value: number): string {
  return tokenCountFormat.format(value);
}

/** "12,345 tokens" — the exact count behind a compact token cell. */
export function formatTokenCount(value: number): string {
  return `${formatCount(value)} ${value === 1 ? 'token' : 'tokens'}`;
}

/**
 * Short repository name: the last segment of a path or remote id without a
 * trailing ".git" ("/work/ptah-extension.git" → "ptah-extension",
 * "git@host:org/repo.git" → "repo"). A git common dir names its parent
 * folder ("C:\projects\PtahCode\.git" → "PtahCode"). Falls back to the id
 * itself.
 */
export function repositoryDisplayName(repositoryId: string): string {
  const segments = pathSegments(repositoryId);
  const last = segments.at(-1) ?? '';
  const parent = segments.at(-2);
  if (last.toLowerCase() === '.git' && parent !== undefined) return parent;
  const name = last.replace(/\.git$/i, '');
  return name.length > 0 ? name : repositoryId;
}

/** Non-empty segments of a path or remote id, split at `/`, `\` and `:`. */
export function pathSegments(path: string): string[] {
  return path.split(/[\\/:]/).filter((part) => part.length > 0);
}

/** An item's display name and the folders above it, nearest last. */
export interface NamedPath {
  readonly name: string;
  readonly parents: readonly string[];
}

/**
 * Per item, the shortest run of nearest parent folders ("projects",
 * "work/projects") that tells it apart from the other items with the same
 * name (case-insensitive); `null` when its name is unique. When no run of
 * parents differs, every parent is shown.
 */
export function nameDisambiguators(items: readonly NamedPath[]): (string | null)[] {
  const groups = new Map<string, { index: number; parents: readonly string[] }[]>();
  items.forEach((item, index) => {
    const key = item.name.toLowerCase();
    groups.set(key, [...(groups.get(key) ?? []), { index, parents: item.parents }]);
  });
  const result: (string | null)[] = items.map(() => null);
  for (const members of groups.values()) {
    if (members.length < 2) continue;
    const depth = Math.max(1, ...members.map((member) => member.parents.length));
    const suffix = (parents: readonly string[], count: number): string => parents.slice(-count).join('/');
    let count = 1;
    while (count < depth &&
      new Set(members.map((member) => suffix(member.parents, count).toLowerCase())).size < members.length) {
      count += 1;
    }
    for (const member of members) {
      const detail = suffix(member.parents, count);
      result[member.index] = detail.length > 0 ? detail : null;
    }
  }
  return result;
}

/** A drive-letter (`C:`) or UNC (`\\host`) prefix marks a Windows path. */
const WINDOWS_PATH_PREFIX = /^(?:[A-Za-z]:|\\\\)/;

/**
 * Identity of a worktree path, the same rule the session store groups by:
 * a Windows path folds `\` to `/` and case to lower case; every path loses
 * its trailing `/`. POSIX paths keep their case, so `/a/Repo` and `/a/repo`
 * stay distinct.
 */
export function worktreePathKey(path: string): string {
  const folded = WINDOWS_PATH_PREFIX.test(path)
    ? path.replace(/\\/g, '/').toLowerCase()
    : path;
  const trimmed = folded.replace(/\/+$/, '');
  return trimmed.length > 0 ? trimmed : folded;
}

/** Worktree folder name ("C:\work\repo-wt\" → "repo-wt"); the path itself when it has none. */
export function worktreeLabel(path: string): string {
  return path.split(/[\\/]/).filter((part) => part.length > 0).at(-1) ?? path;
}

/**
 * Short age of `fromIso` at `nowIso`: "Just now", "12m ago", "5h ago",
 * "3d ago", then the UTC day ("Oct 14") after 30 days. "—" when either
 * timestamp does not parse. A timestamp after `now` counts as "Just now".
 */
export function formatRelativeAge(fromIso: string, nowIso: string): string {
  const from = Date.parse(fromIso);
  const now = Date.parse(nowIso);
  if (Number.isNaN(from) || Number.isNaN(now)) return '—';
  const minutes = Math.floor(Math.max(0, now - from) / 60_000);
  if (minutes < 1) return 'Just now';
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.floor(hours / 24);
  if (days <= 30) return `${days}d ago`;
  return shortDayFormat.format(from);
}

// ---------------------------------------------------------------------------
// Inline bars (decorative next to a text value)
// ---------------------------------------------------------------------------

/** Smallest drawn width (%) of a positive value, so it never vanishes. */
const MIN_VISIBLE_BAR_PERCENT = 2;

/**
 * Bar width in percent of its track for `value` against `max`: 0 for an
 * unknown, zero or negative value or an unusable max; at least
 * {@link MIN_VISIBLE_BAR_PERCENT} for a positive value; at most 100.
 */
export function barWidthPercent(value: number | null, max: number): number {
  if (value === null || !(value > 0) || !(max > 0)) return 0;
  const percent = (value / max) * 100;
  return Math.min(100, Math.max(MIN_VISIBLE_BAR_PERCENT, percent));
}

/** "Oct 14" for a "2026-10-14" UTC day. */
export function formatDayShort(day: string): string {
  const ms = parseUtcDay(day);
  return Number.isNaN(ms) ? day : shortDayFormat.format(ms);
}

// ---------------------------------------------------------------------------
// Day-window helpers
// ---------------------------------------------------------------------------

function parseUtcDay(day: string): number {
  return Date.parse(`${day}T00:00:00.000Z`);
}

function nextUtcDay(day: string): string {
  return new Date(parseUtcDay(day) + DAY_MS).toISOString().slice(0, 10);
}

/** Every UTC day in `[fromDay, untilDayExclusive)`, oldest first. */
export function enumerateDays(
  fromDay: string,
  untilDayExclusive: string,
): string[] {
  const from = parseUtcDay(fromDay);
  const until = parseUtcDay(untilDayExclusive);
  if (Number.isNaN(from) || Number.isNaN(until) || until <= from) return [];
  const days: string[] = [];
  let cursor = fromDay;
  while (parseUtcDay(cursor) < until && days.length < MAX_WINDOW_DAYS) {
    days.push(cursor);
    cursor = nextUtcDay(cursor);
  }
  return days;
}

/** "Oct 14 – Oct 20, 2026" for the header's date span. */
export function daySpanLabel(days: readonly string[]): string {
  if (days.length === 0) return '';
  const first = parseUtcDay(days[0]!);
  const last = parseUtcDay(days[days.length - 1]!);
  if (Number.isNaN(first) || Number.isNaN(last)) {
    return days.length === 1 ? days[0]! : `${days[0]} – ${days[days.length - 1]}`;
  }
  const sameYear =
    new Date(first).getUTCFullYear() === new Date(last).getUTCFullYear();
  const right = shortDayYearFormat.format(last);
  return sameYear
    ? `${shortDayFormat.format(first)} – ${right}`
    : `${shortDayYearFormat.format(first)} – ${right}`;
}

// ---------------------------------------------------------------------------
// Provider display names (ids in facts are machine slugs)
// ---------------------------------------------------------------------------

/** Names keyed by canonical provider id (see `canonicalUsageProviderId`). */
const PROVIDER_DISPLAY_NAMES: Readonly<Record<string, string>> = {
  [UNKNOWN_USAGE_PROVIDER_ID]: 'Unattributed',
  anthropic: 'Anthropic',
  // The ledger source records Claude sessions; its id is an internal name.
  'claude-ledger': 'Claude',
  'openai-codex': CONNECTION_DISPLAY_NAMES['openai-codex'],
  opencode: 'OpenCode',
  'opencode-go': 'OpenCode Go',
  'opencode-zen': 'OpenCode Zen',
  antigravity: 'Antigravity',
  'copilot-cli': 'GitHub Copilot',
  copilot: 'Copilot',
  ollama: 'Ollama',
  'ollama-cloud': 'Ollama Cloud',
  openrouter: 'OpenRouter',
  kimi: 'Kimi Code',
  'kimi-cli': 'Kimi',
  'z-ai': 'Z.ai',
  grok: 'Grok',
};

/** An explicit connection still identifies its payer before usage is folded. */
export function providerDisplayName(providerId: string): string {
  return connectionDisplayName(providerId) ?? usageFamilyDisplayName(providerId);
}

/** Folded Claude and Antigravity rows can include both payers. */
export function usageFamilyDisplayName(providerId: string): string {
  const id = canonicalUsageProviderId(providerId);
  if (Object.hasOwn(PROVIDER_DISPLAY_NAMES, id)) {
    return PROVIDER_DISPLAY_NAMES[id]!;
  }
  return id
    .split(/[-._]/)
    .filter((part) => part.length > 0)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(' ');
}

/**
 * Readable model name. The ledger's synthetic ids (`__unattributed__`,
 * `__session_residual__`) get a fixed label and never reach the resolver.
 */
export function usageModelDisplayName(
  modelId: string,
  availableModels?: ReadonlyArray<{ id: string; name: string }>,
): string {
  return usageSentinelModelLabel(modelId) ?? resolveModelDisplayName(modelId, availableModels);
}
