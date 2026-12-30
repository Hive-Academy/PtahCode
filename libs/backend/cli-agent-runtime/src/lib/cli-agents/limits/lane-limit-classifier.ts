/**
 * Lane limit classifier (TASK_2026_596, Component 10; Req 3.3-3.5, 3.9).
 *
 * Decides whether a failed lane failed because its plan quota ran out, from
 * the text the CLI left behind. Pure: no clock, no I/O, no logging. The caller
 * passes the observation instant and logs the match at debug level.
 *
 * One pattern per wording, and each CLI is only checked against its own
 * wordings, so a lane that merely printed another vendor's message (a grep
 * over this very repository, for instance) is not misread as limited:
 *
 * - Claude      "5-hour limit reached ∙ resets 2am" (the `claude` CLI, a
 *               Ptah CLI lane on Claude, or the `anthropic` owner)
 * - Codex       "usage limit … try again at 5:05 PM"
 * - Antigravity "RESOURCE_EXHAUSTED … reset after 144h24m50s" (provisional)
 * - OpenCode    "Free usage exceeded" (provisional)
 * - Ollama      HTTP 429 with a limit wording (provisional)
 * - Grok        "subscription:free-usage-exhausted" (the `-32003` data), or
 *               "reached your free Grok Build usage limit" (`grok -p`);
 *               "HTTP 402 ... usage balance exhausted" (prepaid balance,
 *               pattern `grok-balance-exhausted`);
 *               "Grok is rate limited: Weekly usage limit reached"
 * - Kimi        "429 You've reached your 5-hour usage limit" (the
 *               `APIProviderQuotaExhaustedError` of a failed wire turn)
 *
 * A Ptah CLI lane is checked against its provider's wordings (Claude for
 * `anthropic`, Ollama for `ollama-cloud`) once its owner names the provider,
 * and against the Claude wording only while the provider is unknown.
 *
 * `MODEL_CAPACITY_EXHAUSTED` (the provider is out of capacity, not the
 * owner out of quota), timeouts and authentication failures are never quota.
 */
import {
  modelPoolKeyForModel,
  modelPoolKeys,
  normalizeModelPoolWindow,
  RECENT_FAILURE_RETRY_MS,
  usedPercent,
  resolveClockTimeReset,
  resolveRelativeReset,
  windowKindFromDuration,
  type OwnerLimitEvidence,
  type PlanLimitWindow,
  type PlanWindowKey,
} from '@ptah-extension/shared';

export const MAX_ERROR_DERIVED_RESET_MS = 8 * 24 * 60 * 60_000;

/** Codex wording. Shared with `sdk-error-summary.ts`, whose output it drives. */
export const USAGE_LIMIT_REGEX = /usage limit/i;

/** Codex retry hint. Shared with `sdk-error-summary.ts`. */
export const RETRY_AT_REGEX = /try again at\s+([^\n.)]+)/i;

/** Claude: "<window> limit reached ∙ resets <clock>[ (<IANA zone>)]". */
const CLAUDE_LIMIT_REGEX =
  /([^\n]{0,60})\blimit reached\b[^\n]{0,40}?\bresets\s+([^\n]{1,80})/i;

/** Antigravity: the duration after "reset after" or "resets in", on the same line. */
const ANTIGRAVITY_LIMIT_REGEX =
  /(?=[^\n]{0,500}\bRESOURCE_?EXHAUSTED\b)[^\n]{0,500}?\b(?:reset after|resets in)\s+((?:\d+d)?\s*(?:\d+h)?\s*(?:\d+m)?\s*(?:\d+(?:\.\d+)?s)?)/i;

const ANTIGRAVITY_QUOTA_NOTICE =
  /third-party quota reached\. please switch to gemini models or upgrade your subscription to increase your limits\. resets in\s+((?:\d+d)?\s*(?:\d+h)?\s*(?:\d+m)?\s*(?:\d+(?:\.\d+)?s)?)/i;
const ANTIGRAVITY_QUOTA_REGEX =
  /\bRESOURCE_EXHAUSTED\b[^\n]{0,500}\bquota exceeded\b/i;

const OPENCODE_LIMIT_REGEX = /Free usage exceeded/i;

/** Ollama: a 429 next to a limit wording; a bare "429" is too common in output. */
const OLLAMA_LIMIT_REGEX =
  /\b429\b[^\n]{0,80}?\b(?:too many requests|usage limit|quota)\b/i;

/**
 * Grok free-usage exhaustion. ACP carries the code in the `-32003` "Rate
 * limited" error's `data` (string, or the `body_preview` object's `code`);
 * `grok -p` prints the second wording, whose apostrophes may be curly. The
 * window is a rolling 24 hours with no reset instant, so none is derived.
 */
const GROK_LIMIT_REGEX =
  /subscription:free-usage-exhausted|reached your free Grok Build usage limit/i;

/** The Grok provider line, optionally prefixed by the adapter's output label. */
export const GROK_WEEKLY_LIMIT_ERROR =
  /^(?:\[Grok\][ \t]{1,8})?Grok is rate limited[ \t]{0,8}:[ \t]{0,8}Weekly usage limit reached[.!]?(?:[ \t]{1,8}It resets in[ \t]{1,8}([\w., \t-]{1,40})\.)?(?::[ \t]{0,8}Buy credits to keep going now, or upgrade your plan for more weekly usage\.)?[ \t]{0,8}\r?$/im;
const GROK_WEEKLY_LIMIT_LINES = new RegExp(
  GROK_WEEKLY_LIMIT_ERROR.source,
  'gim',
);

/**
 * Grok prepaid-balance exhaustion: HTTP 402 next to "usage balance exhausted".
 * The 402 must carry a status prefix (`HTTP`, `HTTP/1.1`, `status`,
 * `statusCode`, `"status":`, `API error`), before or after the wording, so a
 * bare "402" or the wording alone is not misread.
 */
const GROK_BALANCE_STATUS = String.raw`(?:\bHTTP(?:/\d(?:\.\d)?)?|\bAPI error|\bstatus(?:Code)?)[\s:=("]{0,6}402\b`;
const GROK_BALANCE_REGEX = new RegExp(
  `${GROK_BALANCE_STATUS}[^\\n]{0,160}\\busage balance exhausted\\b|\\busage balance exhausted\\b[^\\n]{0,80}${GROK_BALANCE_STATUS}`,
  'i',
);

/**
 * Kimi 5-hour quota: the wire turn fails with an
 * `APIProviderQuotaExhaustedError` whose text opens with the 429. The window
 * is named but no reset instant is stated, so none is derived. A generic Kimi
 * 429 without the quota wording stays unclassified.
 */
const KIMI_LIMIT_REGEX =
  /\b429\b[^\n]{0,80}\b5[- ]hour usage limit\b|APIProviderQuotaExhaustedError/i;

/** Capacity, not quota (Req 3.9). A text carrying it is never classified. */
const MODEL_CAPACITY_REGEX = /MODEL_CAPACITY_EXHAUSTED/i;

/** A calendar date the clock-time parser would silently drop. */
const DATE_HINT_REGEX =
  /\b(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\.?\s+\d|\d{4}-\d{2}-\d{2}|\b\d{1,2}\/\d{1,2}\b/i;

/** An IANA zone in parentheses after a reset clock, e.g. `(Europe/Berlin)`. */
const IANA_ZONE_REGEX = /\(([A-Za-z_]+(?:\/[A-Za-z0-9_+-]+)+)\)/;

const FIVE_HOUR_REGEX = /\b5[- ]hour\b/i;
const WEEKLY_REGEX = /\bweekly\b/i;
const CLAUDE_FAMILY_REGEX = /\b(opus|sonnet|haiku)\b/i;

const WEEKLY_MODEL_PREFIX = 'weekly_model:';
const FIVE_HOUR_MINUTES = 300;
const WEEKLY_MINUTES = 10_080;

/** Which wording matched. Carried for the caller's debug log only. */
export type LaneLimitPattern =
  | 'claude-limit-reached'
  | 'codex-usage-limit'
  | 'antigravity-resource-exhausted'
  | 'opencode-free-usage'
  | 'ollama-429'
  | 'grok-free-usage'
  | 'grok-balance-exhausted'
  | 'grok-weekly'
  | 'kimi-5-hour-usage-limit';

export interface LaneLimitClassification {
  readonly failureKind: 'quota';
  /** Present only when the message named the window. */
  readonly windowKey?: PlanWindowKey;
  /** Model family of a model-scoped window (`weekly_model:<scope>`). */
  readonly modelScope?: string;
  /** Absent when the message gave no reset, or one that cannot be resolved. */
  readonly resetsAt?: number;
  readonly resetSource: 'error-derived';
  readonly pattern: LaneLimitPattern;
}

export interface LaneLimitInput {
  /** A `CliType` (`codex`, `ptah-cli`, …) or a provider id (`ollama-cloud`). */
  readonly cliOrProvider: string;
  /** Candidate texts, most specific first (error segments, then output tail). */
  readonly texts: readonly string[];
  readonly observedAt: number;
  /** IANA zone for clock times without one; the host zone when absent. */
  readonly tz?: string;
}

type PatternMatcher = (
  text: string,
  observedAt: number,
  tz: string | undefined,
) => LaneLimitClassification | null;

const matchClaude: PatternMatcher = (text, observedAt, tz) => {
  const match = CLAUDE_LIMIT_REGEX.exec(text);
  if (!match) return null;
  const [, prefix, resetText] = match;
  const zone = IANA_ZONE_REGEX.exec(resetText)?.[1] ?? tz;
  return quota('claude-limit-reached', {
    ...claudeWindow(prefix),
    resetsAt: resolveClockTimeReset(resetText, observedAt, zone),
  });
};

const matchCodex: PatternMatcher = (text, observedAt, tz) => {
  if (!USAGE_LIMIT_REGEX.test(text)) return null;
  const retryAt = RETRY_AT_REGEX.exec(text)?.[1];
  // "try again at Oct 5th, 2025 5:05 PM" names a day the clock parser cannot
  // place; an unknown reset is honest, a reset on the wrong day is not.
  const resetsAt =
    retryAt && !DATE_HINT_REGEX.test(retryAt)
      ? resolveClockTimeReset(retryAt, observedAt, tz)
      : undefined;
  return quota('codex-usage-limit', { resetsAt });
};

const matchAntigravity: PatternMatcher = (text, observedAt) => {
  const match =
    ANTIGRAVITY_QUOTA_NOTICE.exec(text) ?? ANTIGRAVITY_LIMIT_REGEX.exec(text);
  const duration = match?.[1].trim();
  if (!duration && !ANTIGRAVITY_QUOTA_REGEX.test(text)) return null;
  return quota('antigravity-resource-exhausted', {
    resetsAt: duration ? resolveRelativeReset(duration, observedAt) : undefined,
  });
};

const matchOpenCode: PatternMatcher = (text) =>
  OPENCODE_LIMIT_REGEX.test(text) ? quota('opencode-free-usage', {}) : null;

const matchOllama: PatternMatcher = (text) =>
  OLLAMA_LIMIT_REGEX.test(text) ? quota('ollama-429', {}) : null;

const matchGrok: PatternMatcher = (text) =>
  GROK_LIMIT_REGEX.test(text)
    ? quota('grok-free-usage', {})
    : GROK_BALANCE_REGEX.test(text)
      ? quota('grok-balance-exhausted', {})
      : null;

const matchGrokWeekly: PatternMatcher = (text, observedAt) => {
  const match = GROK_WEEKLY_LIMIT_ERROR.exec(text);
  if (!match) return null;
  const reset = match[1]
    ? resolveRelativeReset(match[1], observedAt)
    : undefined;
  return quota('grok-weekly', {
    windowKey: 'weekly',
    resetsAt:
      reset !== undefined &&
      reset > observedAt &&
      reset - observedAt <= MAX_ERROR_DERIVED_RESET_MS
        ? reset
        : undefined,
  });
};

const matchKimi: PatternMatcher = (text) =>
  KIMI_LIMIT_REGEX.test(text)
    ? quota('kimi-5-hour-usage-limit', { windowKey: 'five_hour' })
    : null;

/**
 * Wordings per CLI or provider. A Ptah CLI lane is classified by its provider
 * when its recorded owner names one ({@link laneLimitWording}). With no
 * provider known it gets the Claude wording only: the Ollama "429 … too many
 * requests" wording is also what an Anthropic rate limit prints, so matching
 * it on an unknown provider would misread a plain rate limit as quota.
 */
const MATCHERS: Readonly<Record<string, readonly PatternMatcher[]>> = {
  claude: [matchClaude],
  codex: [matchCodex],
  antigravity: [matchAntigravity],
  opencode: [matchOpenCode],
  grok: [matchGrok, matchGrokWeekly],
  kimi: [matchKimi],
  'ptah-cli': [matchClaude],
  anthropic: [matchClaude],
  'ollama-cloud': [matchOllama],
};

/** Owner providers whose own wordings a Ptah CLI lane is classified by. */
const PTAH_CLI_WORDING_PROVIDERS: ReadonlySet<string> = new Set([
  'anthropic',
  'ollama-cloud',
]);

/**
 * The `cliOrProvider` a lane is classified under: a Ptah CLI lane's owner
 * provider when it has its own wordings, otherwise the CLI itself.
 */
export function laneLimitWording(
  cli: string,
  ownerProviderId: string | undefined,
): string {
  return cli === 'ptah-cli' &&
    ownerProviderId !== undefined &&
    PTAH_CLI_WORDING_PROVIDERS.has(ownerProviderId)
    ? ownerProviderId
    : cli;
}

/**
 * Classify a lane failure. Returns `null` when no quota wording of this CLI
 * appears, which leaves the run a plain failure (Req 3.9).
 */
export function classifyLaneLimit(
  input: LaneLimitInput,
): LaneLimitClassification | null {
  const matchers = MATCHERS[input.cliOrProvider];
  if (!matchers) return null;
  for (const output of input.texts) {
    // Broad quota matchers also recognize fragments of this provider's line.
    const text =
      input.cliOrProvider === 'grok'
        ? output
        : output.replace(GROK_WEEKLY_LIMIT_LINES, '');
    if (text.length === 0 || MODEL_CAPACITY_REGEX.test(text)) continue;
    for (const matcher of matchers) {
      const result = matcher(text, input.observedAt, input.tz);
      if (result) return capReset(result, input.observedAt);
    }
  }
  return null;
}

function capReset(
  result: LaneLimitClassification,
  observedAt: number,
): LaneLimitClassification {
  return result.resetsAt === undefined
    ? result
    : {
        ...result,
        resetsAt: Math.min(
          result.resetsAt,
          observedAt + MAX_ERROR_DERIVED_RESET_MS,
        ),
      };
}

/** Classify a standalone provider notice in successful turn output. */
export function classifyAntigravityQuotaNotice(
  text: string,
  observedAt: number,
): LaneLimitClassification | null {
  const match = ANTIGRAVITY_QUOTA_NOTICE.exec(text);
  if (
    !match?.[1].trim() ||
    !/^\s*(?:⚠️?\s*)?$/.test(text.slice(0, match.index)) ||
    MODEL_CAPACITY_REGEX.test(text)
  )
    return null;
  const result = matchAntigravity(text, observedAt, undefined);
  return result ? capReset(result, observedAt) : null;
}

/** Pool providers use owner marks; legacy providers can name a window. */
export type LaneLimitEvidence =
  | { readonly kind: 'window'; readonly window: PlanLimitWindow }
  | { readonly kind: 'owner'; readonly evidence: OwnerLimitEvidence };

export function laneLimitEvidence(
  classification: LaneLimitClassification,
  observedAt: number,
  providerId: string,
  modelId?: string | null,
  windows: readonly PlanLimitWindow[] = [],
): LaneLimitEvidence {
  const usesPools = modelPoolKeys(providerId).length > 0;
  const modelScope = usesPools
    ? modelPoolKeyForModel(providerId, modelId)
    : classification.modelScope;
  const window =
    classification.windowKey === undefined
      ? undefined
      : laneWindowDescriptor(
          classification.windowKey,
          classification.modelScope,
        );
  const reading =
    classification.resetsAt === undefined &&
    usesPools &&
    modelScope !== undefined
      ? latestResetWindow(
          windows.map((candidate) =>
            normalizeModelPoolWindow(providerId, candidate),
          ),
          modelScope,
          window?.kind,
          observedAt,
        )
      : undefined;
  const errorReset =
    classification.resetsAt !== undefined
      ? {
          resetsAt: classification.resetsAt,
          resetSource: classification.resetSource,
        }
      : undefined;
  const reset =
    errorReset ??
    (reading
      ? {
          resetsAt: reading.resetsAt,
          ...(reading.resetSource !== undefined && {
            resetSource: reading.resetSource,
          }),
        }
      : usesPools
        ? {
            resetsAt: observedAt + RECENT_FAILURE_RETRY_MS,
            resetSource: 'estimated' as const,
          }
        : undefined);
  const scope = modelScope === undefined ? {} : { modelScope };
  const exhaustion: OwnerLimitEvidence = {
    observedAt,
    source: 'error-derived',
    ...(classification.pattern === 'grok-balance-exhausted' && {
      pattern: classification.pattern,
    }),
    ...reset,
    ...scope,
  };
  if (usesPools || window === undefined) {
    return { kind: 'owner', evidence: exhaustion };
  }
  return {
    kind: 'window',
    window: {
      ...window,
      ...scope,
      ...errorReset,
      exhaustion,
      observedAt,
    },
  };
}

function latestResetWindow(
  windows: readonly PlanLimitWindow[],
  modelScope: string,
  preferredKind: PlanLimitWindow['kind'] | undefined,
  observedAt: number,
): (PlanLimitWindow & { readonly resetsAt: number }) | undefined {
  const candidates = windows
    .filter(
      (window): window is PlanLimitWindow & { readonly resetsAt: number } =>
        window.modelScope === modelScope &&
        (preferredKind === undefined || window.kind === preferredKind) &&
        window.resetsAt !== undefined &&
        window.resetsAt > observedAt,
    )
    .sort((a, b) => {
      const aPercent = usedPercent(a.used) ?? -Infinity;
      const bPercent = usedPercent(b.used) ?? -Infinity;
      return aPercent === bPercent
        ? b.resetsAt - a.resetsAt
        : bPercent - aPercent;
    });
  return candidates[0];
}

function quota(
  pattern: LaneLimitPattern,
  fields: Pick<
    LaneLimitClassification,
    'windowKey' | 'modelScope' | 'resetsAt'
  >,
): LaneLimitClassification {
  return {
    failureKind: 'quota',
    ...(fields.windowKey !== undefined && { windowKey: fields.windowKey }),
    ...(fields.modelScope !== undefined && { modelScope: fields.modelScope }),
    ...(fields.resetsAt !== undefined && { resetsAt: fields.resetsAt }),
    resetSource: 'error-derived',
    pattern,
  };
}

/** The window a Claude message names in the words before "limit reached". */
function claudeWindow(
  prefix: string,
): Pick<LaneLimitClassification, 'windowKey' | 'modelScope'> {
  if (FIVE_HOUR_REGEX.test(prefix)) return { windowKey: 'five_hour' };
  if (!WEEKLY_REGEX.test(prefix)) return {};
  const family = CLAUDE_FAMILY_REGEX.exec(prefix)?.[1]?.toLowerCase();
  return family
    ? { windowKey: `weekly_model:${family}`, modelScope: family }
    : { windowKey: 'weekly' };
}

/**
 * Kind and label of a window a lane names, matching the labels the ledger
 * gives the same keys.
 */
export function laneWindowDescriptor(
  key: PlanWindowKey,
  modelScope: string | undefined,
): Pick<PlanLimitWindow, 'key' | 'kind' | 'label'> {
  if (key === 'five_hour') return windowKindFromDuration(FIVE_HOUR_MINUTES, 0);
  if (key === 'weekly') return windowKindFromDuration(WEEKLY_MINUTES, 0);
  if (key === 'monthly') return { key, kind: 'monthly', label: 'Monthly' };
  if (key === 'overage') return { key, kind: 'overage', label: 'Overage' };
  if (!key.startsWith(WEEKLY_MODEL_PREFIX)) {
    return { key, kind: 'other', label: 'Other' };
  }
  const scope = modelScope ?? key.slice(WEEKLY_MODEL_PREFIX.length);
  return {
    key,
    kind: 'weekly_model',
    label: `Weekly · ${scope.charAt(0).toUpperCase()}${scope.slice(1)}`,
  };
}
