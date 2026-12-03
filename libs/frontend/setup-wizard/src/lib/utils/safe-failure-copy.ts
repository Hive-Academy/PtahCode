import {
  getAnthropicProvider,
  retiredProviderSuccessor,
  type SetupPairState,
} from '@ptah-extension/shared';

/**
 * Safe, actionable copy for wizard failures. Known failures map to fixed copy
 * without exposing paths, credentials or other details from backend text.
 */
export type FailureKind =
  | 'timeout'
  | 'offline'
  | 'permission'
  | 'disk-full'
  | 'partial'
  | 'plan-expired'
  | 'not-found'
  | 'setup-model'
  | 'unknown';

/** Patterns checked in order; the first match names the kind. */
const KIND_PATTERNS: ReadonlyArray<
  readonly [Exclude<FailureKind, 'unknown'>, RegExp]
> = [
  ['setup-model', /\bsetup_model_invalid\b/],
  ['timeout', /\btimed?[\s-]?out\b|\btimeout\b|\betimedout\b/],
  [
    'permission',
    /\beacces\b|\beperm\b|\berofs\b|permission denied|access is denied|read-only/,
  ],
  ['disk-full', /\benospc\b|no space left/],
  ['partial', /^\d+ file\(s\) failed to install$/],
  [
    'plan-expired',
    /\b(plan|preview) token\b|\bplan\b.*\b(expired|stale|missing|mismatch)/,
  ],
  [
    'offline',
    /\beconnrefused\b|\benotfound\b|\beconnreset\b|\bnetwork\b|fetch failed|\boffline\b/,
  ],
  ['not-found', /\benoent\b|\b404\b|not found/],
];

const KIND_COPY: Readonly<Record<Exclude<FailureKind, 'unknown'>, string>> = {
  'setup-model':
    'Setup model cannot run guidance. Update Background models and retry.',
  timeout: 'The request timed out. Try again.',
  permission:
    'The folder did not allow the write (permission denied). Check the folder permissions and try again.',
  'disk-full': 'The disk is full. Free some space and try again.',
  partial: 'Some files could not be installed. Retry the failed files.',
  'plan-expired':
    'The comparison is out of date. Open the install again to compare the files.',
  offline:
    'The source could not be reached. Check your connection and try again.',
  'not-found': 'A file was not found at its source. Try again later.',
};

type SetupFailure = Extract<SetupPairState, { kind: 'invalid' | 'unavailable' }>;
type BackgroundFailureCause = Exclude<
  Extract<SetupFailure, { kind: 'unavailable' }>['cause'],
  'provider-unavailable'
>;

const BACKGROUND_FAILURE_COPY: Readonly<Record<BackgroundFailureCause, string>> = {
  'deferred-provider':
    'This provider is not available for background tasks yet. Choose another provider.',
  'role-exception': 'This provider cannot run this step. Choose another provider.',
  'not-installed':
    'This provider’s command-line app is not installed. Install it and try again.',
  'runtime-unavailable': 'This provider could not start. Try again.',
  'cooling-down': 'This provider has reached a usage limit.',
};

const SETUP_CAUSES = [
  'provider-unknown',
  'provider-unsupported',
  'provider-missing',
  'model-missing',
  'model-stale',
  'not-signed-in',
  'provider-unavailable',
  ...Object.keys(BACKGROUND_FAILURE_COPY),
].join('|');
const SETUP_REFUSAL = new RegExp(
  String.raw`\bsetup_model_invalid\s+reason=(${SETUP_CAUSES})(?![\w-])(?:\s+provider=([a-z0-9][a-z0-9._-]{0,63}))?(?:\s+retryAfterMs=(\d+)(?![\w.-]))?`,
  'i',
);
const SETUP_RPC_REFUSAL = new RegExp(
  String.raw`\bsetup_model_invalid:\s+(?:Setup|Workspace) model cannot run (?:guidance|agent generation) \((${SETUP_CAUSES})(?:; provider=([a-z0-9][a-z0-9._-]{0,63}))?(?:; retryAfterMs=(\d+))?\)`,
  'i',
);
const PROVIDER_LABELS: Readonly<Record<string, string>> = {
  anthropic: 'Anthropic',
  claude: 'Claude',
  codex: 'Codex',
  google: 'Google',
  kimi: 'Kimi',
  ollama: 'Ollama',
  openai: 'OpenAI',
  openrouter: 'OpenRouter',
};

function setupModelCopy(raw: string | null | undefined): string {
  const match = SETUP_REFUSAL.exec(raw ?? '') ?? SETUP_RPC_REFUSAL.exec(raw ?? '');
  if (!match) return KIND_COPY['setup-model'];
  const reason = match[1].toLowerCase();
  const provider = match[2]?.toLowerCase();
  const label =
    provider && Object.hasOwn(PROVIDER_LABELS, provider)
      ? PROVIDER_LABELS[provider]
      : undefined;
  switch (reason) {
    case 'not-signed-in':
      return `Sign in to ${label ?? 'the configured provider'}. Then retry guidance.`;
    case 'model-stale':
      return `The saved model${label ? ` for ${label}` : ''} is not available. Choose another model in Settings > Background models.`;
    case 'model-missing':
      return `The Setup model${label ? ` for ${label}` : ''} is not set. Choose a model in Settings > Background models.`;
    case 'provider-missing':
      return 'The Setup provider is not set. Choose a provider and model in Settings > Background models.';
    case 'provider-unknown':
      return 'The Setup provider is not recognized. Choose a provider in Settings > Background models.';
    case 'provider-unsupported':
      return 'The Setup provider is not supported. Choose another provider in Settings > Background models.';
    case 'provider-unavailable':
      return `${label ?? 'The Setup provider'} is unavailable. Check the provider connection and retry.`;
    case 'deferred-provider':
    case 'role-exception':
    case 'not-installed':
    case 'runtime-unavailable':
      return BACKGROUND_FAILURE_COPY[reason];
    case 'cooling-down':
      return coolingDownCopy(Number(match[3]));
    default:
      return KIND_COPY['setup-model'];
  }
}

function coolingDownCopy(retryAfterMs: number): string {
  const message = BACKGROUND_FAILURE_COPY['cooling-down'];
  if (!Number.isFinite(retryAfterMs)) return `${message} Try again later.`;
  if (retryAfterMs <= 0) return `${message} Try again now.`;
  const seconds = Math.ceil(retryAfterMs / 1000);
  return `${message} Try again in ${seconds} ${seconds === 1 ? 'second' : 'seconds'}.`;
}

function setupStateCopy(state: SetupFailure): string {
  const subject = state.source === 'setup' ? 'Setup' : 'The workspace model';
  const scope = state.source === 'setup' ? 'Setup' : 'the workspace model';
  const providerName =
    (state.provider && getAnthropicProvider(state.provider)?.name) ||
    (state.provider === 'openai' ? 'OpenAI' : 'the selected provider');

  switch (state.cause) {
    case 'provider-missing':
      return `${subject} has no provider selected.`;
    case 'provider-unknown': {
      const successor = retiredProviderSuccessor(state.provider);
      return successor
        ? `${subject} uses a provider that has been replaced. Choose ${successor.name} or another provider.`
        : `${subject} uses a provider that is no longer offered.`;
    }
    case 'provider-unsupported':
      return `${subject} cannot run with ${providerName}. Choose another provider.`;
    case 'model-missing':
      return `${subject} has no model selected for ${providerName}.`;
    case 'model-stale':
      return `${subject} uses a model that ${providerName} no longer offers.`;
    case 'not-signed-in':
      return `${providerName} is not signed in for ${scope}.`;
    case 'provider-unavailable':
      return `${subject} could not reach ${providerName}.`;
    case 'deferred-provider':
    case 'role-exception':
    case 'not-installed':
    case 'runtime-unavailable':
      return BACKGROUND_FAILURE_COPY[state.cause];
    case 'cooling-down':
      return coolingDownCopy(state.retryAfterMs);
  }
}

/** Classify a raw failure text without exposing it. */
export function failureKind(raw: string | null | undefined): FailureKind {
  const text = (raw ?? '').trim().toLowerCase();
  if (!text) return 'unknown';
  for (const [kind, pattern] of KIND_PATTERNS) {
    if (pattern.test(text)) return kind;
  }
  return 'unknown';
}

/**
 * Fixed copy for a Setup state or classified failure. Unknown failure text
 * uses the caller's fallback.
 */
export function safeFailureCopy(state: SetupFailure): string;
export function safeFailureCopy(
  raw: string | null | undefined,
  fallback: string,
): string;
export function safeFailureCopy(
  raw: SetupFailure | string | null | undefined,
  fallback = '',
): string {
  if (raw && typeof raw === 'object') return setupStateCopy(raw);
  const kind = failureKind(raw);
  if (kind === 'setup-model') return setupModelCopy(raw);
  return kind === 'unknown' ? fallback : KIND_COPY[kind];
}
