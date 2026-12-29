import * as os from 'os';
import { builtinModules } from 'module';
import {
  CLAUDE_CLI_PROVIDER_ID,
  isBuiltInProviderId,
} from '@ptah-extension/shared';
import type {
  ErrorEvent,
  Event,
  EventHint,
  StackFrame,
  NodeOptions,
} from '@sentry/node';

export type Envelope = Parameters<
  ReturnType<NonNullable<NodeOptions['transport']>>['send']
>[0];
export type TransactionEvent = Parameters<
  NonNullable<NodeOptions['beforeSendTransaction']>
>[0];
type TraceContext = NonNullable<NonNullable<Event['contexts']>['trace']>;

export const ALLOWED_INTEGRATION_NAMES = [
  'InboundFilters',
  'FunctionToString',
  'LinkedErrors',
  'OnUncaughtException',
  'OnUnhandledRejection',
] as const;
export const ALLOWED_SPAN_NAMES: ReadonlySet<string> = new Set([
  'memory.embed',
  'memory.curate',
  'memory.search',
  'memory.searchRich',
  'memory.vecSearch',
  'memory.searchIndex',
]);
export const ALLOWED_MESSAGE_CONSTANTS: ReadonlySet<string> = new Set();
export const ALLOWED_TAG_KEYS = [
  'platform',
  'extensionVersion',
  'errorSource',
  'activeProvider',
  'errorCode',
] as const;
const WITHHELD = 'message withheld';
const escapeRegex = (value: string) =>
  value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
let machinePatterns: [RegExp, string][] | undefined;

function getMachinePatterns(): [RegExp, string][] {
  if (machinePatterns) return machinePatterns;
  const patterns: [RegExp, string][] = [];
  const home = os.homedir();
  if (home) {
    for (const value of new Set([
      home,
      home.replace(/\\/g, '/'),
      home.replace(/\//g, '\\'),
      encodeURIComponent(home),
    ])) {
      patterns.push([
        new RegExp(escapeRegex(value) + '(?:[\\\\/][^\\s<>"\']*)?', 'gi'),
        '<path>',
      ]);
    }
  }
  const host = os.hostname();
  if (host.length >= 3)
    patterns.push([new RegExp(escapeRegex(host), 'gi'), '<host>']);
  try {
    const user = os.userInfo().username;
    if (user.length >= 3)
      patterns.push([new RegExp(`\\b${escapeRegex(user)}\\b`, 'gi'), '<user>']);
  } catch {
    /* Some hosts do not provide account information. */
  }
  machinePatterns = patterns;
  return patterns;
}

export function scrubText(value: unknown): string {
  if (typeof value !== 'string') return '';
  let text = value.slice(0, 4096);
  for (const [pattern, replacement] of getMachinePatterns())
    text = text.replace(pattern, replacement);
  return text
    .replace(/file:(?:\/\/)?[^\s<>"']+/gi, '<path>')
    .replace(/[a-z][a-z0-9+.-]{0,64}:\/\/[^\s<>"']+/gi, '<url>')
    .replace(/[A-Z0-9._%+-]{1,64}@[A-Z0-9.-]{1,253}\.[A-Z]{2,63}/gi, '<email>')
    .replace(/\b(?:Bearer|Basic|Token)\s+[^\s<>"']+/gi, 'Bearer <redacted>')
    .replace(
      /\b([\w.-]{0,64}(?:key|token|secret|password|passwd|pwd|auth|credential|cookie|signature|session)[\w.-]{0,64})\s{0,64}[:=]\s{0,64}(?:"[^"\r\n]*"|'[^'\r\n]*'|[^\s,;<>]+)/gi,
      '$1=<redacted>',
    )
    .replace(
      /\b(?:[spr]k-|gh[pousr]_|github_pat_|xox[a-z]?-|glpat-|AKIA|AIza|ya29\.)[A-Za-z0-9_+/.=-]{8,}/g,
      '<redacted>',
    )
    .replace(
      /\beyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+/g,
      '<redacted>',
    )
    .replace(/[A-Za-z0-9+/_=-]{32,}/g, (token) =>
      /[A-Za-z]/.test(token) && /\d/.test(token) ? '<redacted>' : token,
    )
    .replace(/\b[A-Z]:[\\/][^\s<>"']*|\\\\[^\s<>"']+|~\/[^\s<>"']*/gi, '<path>')
    .replace(/(^|[\s"'(=:,])\/[^\s<>"']*/g, '$1<path>')
    .replace(/[^\s<>"']{0,256}%(?:2f|5c)[^\s<>"']*/gi, '<path>')
    .replace(/\b(?:\d{1,3}\.){3}\d{1,3}\b/g, '<ip>')
    .slice(0, 1000);
}

const finite = (value: unknown): value is number =>
  typeof value === 'number' && Number.isFinite(value);
const safeText = (value: unknown, pattern: RegExp): value is string =>
  typeof value === 'string' &&
  pattern.test(value) &&
  scrubText(value) === value;
const codePattern =
  /^(?:E[A-Z0-9_]{1,30}|SQLITE_[A-Z_]{1,40}|HTTP_[1-5][0-9]{2})$/;

export function sanitizeTags(tags: Event['tags'] = {}): Record<string, string> {
  const result: Record<string, string> = {};
  for (const key of ALLOWED_TAG_KEYS) {
    const value = tags[key];
    if (typeof value !== 'string') continue;
    switch (key) {
      case 'platform':
        if (['electron', 'vscode', 'cli', 'web'].includes(value))
          result[key] = value;
        break;
      case 'extensionVersion':
        if (
          safeText(
            value,
            /^\d{1,4}\.\d{1,4}\.\d{1,6}(?:-[0-9A-Za-z.-]{1,32})?$/,
          )
        )
          result[key] = value;
        break;
      case 'errorSource':
        // A colon here separates an RPC namespace from its method name, as in
        // `auth:getApiKeyStatus`, so the scrubber reads it as a dot. The value
        // must still be an identifier path that the scrubber leaves unchanged.
        result[key] =
          value.length <= 80 &&
          safeText(
            value.replace(/:/g, '.'),
            /^[A-Za-z][A-Za-z0-9]*(?:[._-][A-Za-z0-9]+){0,6}$/,
          )
            ? value
            : 'other';
        break;
      case 'activeProvider':
        result[key] =
          isBuiltInProviderId(value) || value === CLAUDE_CLI_PROVIDER_ID
            ? value
            : 'custom';
        break;
      case 'errorCode':
        if (safeText(value, codePattern)) result[key] = value;
        break;
    }
  }
  return result;
}

export function sanitizeSpanAttributes(
  attributes: Record<string, unknown> = {},
): Record<string, string | number | boolean> {
  const result: Record<string, string | number | boolean> = {};
  for (const key of ['op', 'trigger']) {
    const value = attributes[key];
    if (
      safeText(
        value,
        key === 'op' ? /^[a-z0-9._-]{1,64}$/i : /^[a-z0-9_-]{1,32}$/i,
      )
    )
      result[key] = value;
  }
  for (const key of ['topK', 'batchSize', 'dims', 'queryLength'])
    if (finite(attributes[key])) result[key] = attributes[key];
  if (matches(attributes['sentry.op'], /^[a-z0-9._-]{1,64}$/i))
    result['sentry.op'] = attributes['sentry.op'];
  if (matches(attributes['sentry.origin'], /^[a-z0-9._]{1,64}$/))
    result['sentry.origin'] = attributes['sentry.origin'];
  if (
    typeof attributes['sentry.source'] === 'string' &&
    ['custom', 'url', 'route', 'view', 'component', 'task'].includes(
      attributes['sentry.source'],
    )
  )
    result['sentry.source'] = attributes['sentry.source'];
  if (finite(attributes['sentry.sample_rate']))
    result['sentry.sample_rate'] = attributes['sentry.sample_rate'];
  return result;
}

const matches = (value: unknown, pattern: RegExp): value is string =>
  typeof value === 'string' && pattern.test(value);
const versionPattern = /^\d{1,4}\.\d{1,4}\.\d{1,6}(?:-[0-9A-Za-z.-]{1,32})?$/;
const releasePattern =
  /^ptah-extension@\d{1,4}\.\d{1,4}\.\d{1,6}(?:-[0-9A-Za-z.-]{1,32})?$/;
const environmentPattern = /^(production|development)$/;
const sdkNamePattern = /^sentry\.[a-z.]{1,40}$/;
const normalizeFilename = (value: string) =>
  value
    .replace(/^file:\/\//i, '')
    .replace(/\\/g, '/')
    .replace(/^\/([A-Za-z]:\/)/, '$1');
export function deriveAppRoots(location: string): string[] {
  location = location.replace(/^file:\/\//i, '');
  try {
    location = decodeURI(location);
  } catch {
    // Keep undecodable paths unchanged, as the SDK stack parser does.
  }
  const filename = normalizeFilename(location);
  const asarRoot = filename.match(/^(.*?\/app\.asar)(?:\.unpacked)?\//)?.[1];
  if (asarRoot) return [asarRoot, `${asarRoot}.unpacked`];
  const sourceRoot = filename.indexOf('/libs/backend/vscode-core/');
  return [
    filename.slice(0, sourceRoot >= 0 ? sourceRoot : filename.lastIndexOf('/')),
  ];
}

// Capture this module's location once, including when it is part of an ESM bundle.
const appRoots = deriveAppRoots(
  new Error().stack
    ?.split('\n')[1]
    ?.match(
      /(?:\(|at )((?:file:\/\/)?(?:\/|[A-Za-z]:[\\/]).*):\d+:\d+\)?$/,
    )?.[1] ?? '',
);
const builtins = new Set(
  builtinModules.map((name) => name.replace(/^node:/, '')),
);
const internalPath = /^[a-z0-9_]+(?:\/[a-z0-9_]+){0,6}$/;

function sanitizeFilename(
  value: unknown,
  envelopePass: boolean,
  roots: readonly string[],
): string {
  if (typeof value !== 'string') return 'external';
  const filename = normalizeFilename(value);
  if (filename === 'native') return filename;
  if (filename.startsWith('node:internal/')) {
    const path = filename.slice('node:internal/'.length);
    return path.length <= 100 && internalPath.test(path)
      ? filename
      : 'external';
  }
  if (filename.startsWith('node:')) {
    const name = filename.slice(5);
    return /^[a-z0-9_./-]{1,100}$/.test(name) &&
      builtins.has(name.split('/')[0])
      ? filename
      : 'external';
  }
  let relative: string | undefined;
  if (envelopePass && filename.startsWith('app:///'))
    relative = filename.slice(7);
  else
    for (const root of roots) {
      const windows = /^[A-Za-z]:/.test(root);
      if (
        root &&
        (windows
          ? filename.toLowerCase().startsWith(root.toLowerCase() + '/')
          : filename.startsWith(root + '/'))
      ) {
        relative = filename.slice(root.length + 1);
        break;
      }
    }
  if (
    !relative ||
    !/^[A-Za-z0-9._@/+-]{1,200}\.(?:js|cjs|mjs|ts|tsx|jsx)$/.test(relative) ||
    relative.split('/').some((part) => part === '..')
  )
    return 'external';
  return `app:///${relative}`;
}

// Frames under the app root keep file name, line, column and an identifier-form function name.
export function sanitizeFrame(
  frame: StackFrame,
  envelopePass = false,
  roots: readonly string[] = appRoots,
): StackFrame {
  const filename = sanitizeFilename(frame.filename, envelopePass, roots);
  return {
    filename,
    function:
      filename !== 'external' &&
      typeof frame.function === 'string' &&
      frame.function.length <= 128 &&
      /^(?:(?:new|async) )?(?:[A-Za-z_$][A-Za-z0-9_$]*|<anonymous>)(?:\.(?:[A-Za-z_$][A-Za-z0-9_$]*|<anonymous>))*(?: \[as [A-Za-z_$][A-Za-z0-9_$]*\])?$/.test(
        frame.function,
      )
        ? frame.function
        : '?',
    ...(finite(frame.lineno) ? { lineno: frame.lineno } : {}),
    ...(finite(frame.colno) ? { colno: frame.colno } : {}),
    ...(typeof frame.in_app === 'boolean' ? { in_app: frame.in_app } : {}),
  };
}

type StackParser = typeof import('@sentry/node').defaultStackParser;
function sanitizeFrames(
  frames: StackFrame[],
  message: string | undefined,
  parser: StackParser | undefined,
  envelopePass: boolean,
): StackFrame[] {
  const remaining = [...frames];
  if (!envelopePass && message && parser)
    for (const parsed of parser(message)) {
      const index = remaining.findIndex(
        (frame) =>
          frame.filename === parsed.filename &&
          frame.function === parsed.function &&
          frame.lineno === parsed.lineno &&
          frame.colno === parsed.colno,
      );
      if (index >= 0) remaining.splice(index, 1);
    }
  return remaining.map((frame) => sanitizeFrame(frame, envelopePass));
}
function sanitizeSdk(sdk: Event['sdk']): Event['sdk'] {
  return sdk &&
    matches(sdk.name, sdkNamePattern) &&
    matches(sdk.version, versionPattern)
    ? { name: sdk.name, version: sdk.version }
    : undefined;
}

function baseEvent(event: Event): Event {
  return {
    ...(typeof event.event_id === 'string' &&
    /^[0-9a-f]{32}$/i.test(event.event_id)
      ? { event_id: event.event_id }
      : {}),
    ...(finite(event.timestamp) ? { timestamp: event.timestamp } : {}),
    ...(matches(event.platform, /^(node|javascript)$/)
      ? { platform: event.platform }
      : {}),
    ...(matches(event.release, releasePattern)
      ? { release: event.release }
      : {}),
    ...(matches(event.environment, environmentPattern)
      ? { environment: event.environment }
      : {}),
    ...(sanitizeSdk(event.sdk) ? { sdk: sanitizeSdk(event.sdk) } : {}),
    tags: sanitizeTags(event.tags),
  };
}

function sanitizeTrace(
  trace: {
    trace_id?: unknown;
    span_id?: unknown;
    parent_span_id?: unknown;
    op?: unknown;
    status?: unknown;
    origin?: unknown;
    data?: Record<string, unknown>;
  },
  transaction: boolean,
): TraceContext | undefined {
  const result: Record<string, unknown> = {};
  for (const key of ['trace_id', 'span_id', 'parent_span_id'] as const) {
    const value = trace[key];
    if (
      typeof value === 'string' &&
      /^[0-9a-f]+$/i.test(value) &&
      value.length === (key === 'trace_id' ? 32 : 16)
    )
      result[key] = value;
  }
  if (transaction) {
    for (const key of ['op', 'status', 'origin'] as const)
      if (safeText(trace[key], /^[a-z0-9._-]{1,64}$/i))
        result[key] = trace[key];
    result['data'] = sanitizeSpanAttributes(
      trace['data'] as Record<string, unknown> | undefined,
    );
  }
  return typeof result['trace_id'] === 'string' &&
    typeof result['span_id'] === 'string'
    ? { ...result, trace_id: result['trace_id'], span_id: result['span_id'] }
    : undefined;
}

function errorCode(original: unknown): string | undefined {
  if (!original || typeof original !== 'object') return undefined;
  const error = original as Record<string, unknown>;
  if (safeText(error['code'], /^(?:E[A-Z0-9_]{1,30}|SQLITE_[A-Z_]{1,40})$/))
    return error['code'];
  for (const key of ['status', 'statusCode']) {
    const status = error[key];
    if (
      finite(status) &&
      Number.isInteger(status) &&
      status >= 100 &&
      status <= 599
    )
      return `HTTP_${status}`;
  }
  return undefined;
}

export function sanitizeErrorEvent(
  event: ErrorEvent,
  hint?: EventHint,
  stackParser?: StackParser,
  envelopePass = false,
): ErrorEvent | null {
  try {
    const result: ErrorEvent = { ...baseEvent(event), type: undefined };
    if (
      event.level &&
      ['fatal', 'error', 'warning', 'log', 'info', 'debug'].includes(
        event.level,
      )
    )
      result.level = event.level;
    if (event.message !== undefined || event.logentry) {
      const message = event.message ?? event.logentry?.message;
      result.message =
        typeof message === 'string' && ALLOWED_MESSAGE_CONSTANTS.has(message)
          ? scrubText(message)
          : WITHHELD;
    }
    const code = errorCode(hint?.originalException);
    if (code) result.tags = { ...result.tags, errorCode: code };
    if (event.exception?.values)
      result.exception = {
        values: event.exception.values.map((exception) => ({
          type: matches(
            exception.type,
            /^(?:Error|TypeError|RangeError|ReferenceError|SyntaxError|EvalError|URIError|AggregateError|SystemError|AbortError|DOMException|[A-Z][A-Za-z0-9]{0,39}(?:Error|Exception))$/,
          )
            ? exception.type
            : 'Error',
          value: WITHHELD,
          ...(exception.mechanism
            ? {
                mechanism: {
                  type: safeText(
                    exception.mechanism.type,
                    /^[a-z0-9._-]{1,64}$/i,
                  )
                    ? exception.mechanism.type
                    : 'generic',
                  ...(typeof exception.mechanism.handled === 'boolean'
                    ? { handled: exception.mechanism.handled }
                    : {}),
                  ...(finite(exception.mechanism.exception_id)
                    ? { exception_id: exception.mechanism.exception_id }
                    : {}),
                  ...(finite(exception.mechanism.parent_id)
                    ? { parent_id: exception.mechanism.parent_id }
                    : {}),
                  ...(typeof exception.mechanism.is_exception_group ===
                  'boolean'
                    ? {
                        is_exception_group:
                          exception.mechanism.is_exception_group,
                      }
                    : {}),
                },
              }
            : {}),
          ...(exception.stacktrace?.frames
            ? {
                stacktrace: {
                  frames: sanitizeFrames(
                    exception.stacktrace.frames,
                    exception.value,
                    stackParser,
                    envelopePass,
                  ),
                },
              }
            : {}),
        })),
      };
    if (event.contexts?.trace)
      result.contexts = { trace: sanitizeTrace(event.contexts.trace, false) };
    if (event.transaction && ALLOWED_SPAN_NAMES.has(event.transaction))
      result.transaction = event.transaction;
    return result;
  } catch {
    // degradation-audit: optional-capability - an error report that cannot be
    // cleaned is dropped, so the SDK sends nothing for it.
    return null;
  }
}

export function sanitizeTransactionEvent(
  event: TransactionEvent,
): TransactionEvent | null {
  try {
    if (!event.transaction || !ALLOWED_SPAN_NAMES.has(event.transaction))
      return null;
    const result: TransactionEvent = {
      ...baseEvent(event),
      type: 'transaction',
      transaction: event.transaction,
    };
    if (finite(event.start_timestamp))
      result.start_timestamp = event.start_timestamp;
    if (event.contexts?.trace)
      result.contexts = { trace: sanitizeTrace(event.contexts.trace, true) };
    result.spans = (event.spans ?? [])
      .filter(
        (span) => span.description && ALLOWED_SPAN_NAMES.has(span.description),
      )
      .map((span) => ({
        ...sanitizeTrace(span, true),
        description: span.description,
        ...(finite(span.start_timestamp)
          ? { start_timestamp: span.start_timestamp }
          : {}),
        ...(finite(span.timestamp) ? { timestamp: span.timestamp } : {}),
      })) as NonNullable<Event['spans']>;
    return result;
  } catch {
    // degradation-audit: optional-capability - a trace that cannot be cleaned
    // is dropped, so the SDK sends nothing for it.
    return null;
  }
}

export function sanitizeBreadcrumb(): null {
  return null;
}

export function sanitizeEnvelope(envelope: Envelope): void {
  try {
    for (let i = envelope[1].length - 1; i >= 0; i--) {
      const item = envelope[1][i];
      const type = item[0].type;
      const sanitized =
        type === 'event'
          ? sanitizeErrorEvent(
              item[1] as ErrorEvent,
              undefined,
              undefined,
              true,
            )
          : type === 'transaction'
            ? sanitizeTransactionEvent(item[1] as TransactionEvent)
            : null;
      if (sanitized && (type === 'event' || type === 'transaction')) {
        item[0] = { type };
        item[1] = sanitized;
      } else envelope[1].splice(i, 1);
    }
    const header = envelope[0];
    const cleanedHeader: Envelope[0] = {};
    if (matches(header['event_id'], /^[0-9a-f]{32}$/i))
      cleanedHeader['event_id'] = header['event_id'];
    if (typeof header['sent_at'] === 'string')
      cleanedHeader['sent_at'] = header['sent_at'];
    if (typeof header['dsn'] === 'string') cleanedHeader['dsn'] = header['dsn'];
    const sdk = sanitizeSdk(header['sdk']);
    if (sdk) cleanedHeader['sdk'] = sdk;
    const trace = header['trace'];
    if (trace && typeof trace === 'object') {
      const cleaned: Record<string, string> = {};
      const patterns: Record<string, RegExp> = {
        trace_id: /^[0-9a-f]{32}$/i,
        public_key: /^[0-9a-z]{1,64}$/i,
        release: releasePattern,
        environment: environmentPattern,
        sample_rate: /^(?:0(?:\.\d{1,20})?|1(?:\.0{1,20})?)$/,
        sample_rand: /^(?:0(?:\.\d{1,20})?|1(?:\.0{1,20})?)$/,
        sampled: /^(true|false)$/,
      };
      for (const [key, pattern] of Object.entries(patterns)) {
        const value = (trace as Record<string, unknown>)[key];
        if (matches(value, pattern)) cleaned[key] = value;
      }
      const transaction = (trace as Record<string, unknown>)['transaction'];
      if (
        typeof transaction === 'string' &&
        ALLOWED_SPAN_NAMES.has(transaction)
      )
        cleaned['transaction'] = transaction;
      cleanedHeader['trace'] = cleaned;
    }
    envelope[0] = cleanedHeader;
  } catch {
    envelope[0] = {};
    envelope[1].splice(0);
  }
}

export function buildRestrictedInitOptions(
  Sentry: typeof import('@sentry/node'),
): Partial<Parameters<typeof Sentry.init>[0]> {
  return {
    defaultIntegrations: false,
    spotlight: false,
    // Keep full exception messages available for removing message-derived frames.
    maxValueLength: 0,
    integrations: [
      Sentry.inboundFiltersIntegration(),
      Sentry.functionToStringIntegration(),
      Sentry.linkedErrorsIntegration(),
      Sentry.onUncaughtExceptionIntegration(),
      Sentry.onUnhandledRejectionIntegration(),
    ],
    sendDefaultPii: false,
    includeServerName: false,
    tracePropagationTargets: [],
    enableLogs: false,
    sendClientReports: false,
    maxBreadcrumbs: 30,
    beforeSend: (event, hint) =>
      sanitizeErrorEvent(event, hint, Sentry.defaultStackParser),
    beforeSendTransaction: sanitizeTransactionEvent,
    beforeBreadcrumb: sanitizeBreadcrumb,
  };
}
