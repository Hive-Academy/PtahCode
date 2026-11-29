/**
 * Shared admission guard for decision-model requests (R19, R20, R26, R27,
 * R28, R34; plan-part-ce E1).
 *
 * Every `POST /v1/systemone` to an Ollama daemon or a custom endpoint asks
 * `admit` first. The guard keeps one state per normalised `(baseUrl, model)`
 * key, so a backoff started by one caller (scope, pre-flight, gate 0.1) also
 * holds for every other caller. It sends only read-only GET probes
 * (`/api/ps`, `/api/tags`, `/v1/models`); it never sends a POST itself.
 *
 * A model load is allowed only when the residency is known, the budget can
 * cover a load, local memory is proven sufficient, no backoff is active and
 * no other load for the key is in flight. The load reservation is taken in
 * one synchronous block after the last `await` (CE2-9), so two concurrent
 * callers can never both receive a load ticket.
 */
import { freemem } from 'node:os';
import { loggableErrorName } from '@ptah-extension/shared';
import type { LaneRoutingLogger } from '../lane-routing-logger';
import {
  isLoopbackBase,
  parseEndpointBaseUrl,
  systemOneUrl,
} from './decision-endpoint.url';
import type { DecisionEndpoint } from './decision-model.target';
import type {
  DecisionModelSelection,
  DecisionRoutingStatus,
  DecisionRoutingTarget,
} from './decision-model.types';
import {
  OLLAMA_CATALOG_MAX_MODELS,
  OllamaTagEntrySchema,
  OllamaTagsResponseSchema,
} from './ollama-catalog.schema';
import type { SystemOneFetch, SystemOneSkipCause } from './system-one.client';
import {
  labelMatches,
  ollamaPsUrl,
  residentFromPsBody,
  selectRequestBudgetMs,
  SYSTEM_ONE_LOAD_TIMEOUT_MS,
  SYSTEM_ONE_RESIDENCY_PROBE_TIMEOUT_MS,
} from './system-one.residency';

/** No new load attempt for a key within this window after a skipped, failed or aborted load (R27). */
export const DECISION_GUARD_BACKOFF_MS = 300_000;

/** Most keys the guard remembers; the least recently touched idle key is evicted. */
const DECISION_GUARD_MAX_ENTRIES = 32;

/** Ollama's list of installed models. */
const OLLAMA_TAGS_PATH = '/api/tags';

/** Reachability probe of a non-Ollama custom endpoint (R19). */
const OPENAI_MODELS_PATH = '/v1/models';

/** Local memory rule (R20): free bytes must cover the model size times this factor. */
const LOAD_MEMORY_FACTOR = 1.25;

export type DecisionGuardTargetClass = 'ollama' | 'non-ollama' | 'unclassified';

export type DecisionGuardSkipCause = SystemOneSkipCause;

export interface DecisionGuardRequest {
  readonly selection: DecisionModelSelection;
  readonly target: DecisionEndpoint;
  /** Budget of a request whose model is already loaded. */
  readonly warmMs: number;
  /** Load budget, set only when no timeout is saved; `undefined` otherwise. */
  readonly coldMs: number | undefined;
  /** Combined with the 1000 ms probe timeout. */
  readonly signal?: AbortSignal;
}

export interface DecisionGuardTicket {
  readonly key: string;
  /** True when the admitted request may load the model. */
  readonly loads: boolean;
}

export type DecisionGuardDecision =
  | {
      readonly kind: 'send';
      readonly ticket: DecisionGuardTicket;
      readonly budgetMs: number;
    }
  | {
      readonly kind: 'skip';
      readonly cause: DecisionGuardSkipCause;
      readonly detail: string;
    };

export type DecisionGuardSettlement = 'succeeded' | 'failed' | 'aborted';

export interface DecisionGuardSeams {
  readonly fetch?: SystemOneFetch;
  /** Monotonic clock in ms. */
  readonly now?: () => number;
  /** Free host memory in bytes, or `null` when unknown. */
  readonly freeMemoryBytes?: () => number | null;
}

interface GuardEntry {
  classification: DecisionGuardTargetClass;
  /** Monotonic time the backoff ends, or `null` when none. */
  backoffUntil: number | null;
  loadInFlight: boolean;
  lastResident: boolean | null;
}

/** Outcome of `GET /api/ps`. `resident` is `null` unless a 2xx ps list answered. */
type PsProbe =
  | { readonly kind: 'transport' }
  | {
      readonly kind: 'http';
      readonly status: number;
      readonly ok: boolean;
      readonly resident: boolean | null;
    };

/** Outcome of `GET /api/tags` for one model. */
type TagsLookup =
  | { readonly kind: 'failed' }
  | { readonly kind: 'absent' }
  | { readonly kind: 'present'; readonly size: number | undefined };

type GuardedSelection = Extract<
  DecisionModelSelection,
  { readonly kind: 'ollama' | 'custom' }
>;

export class DecisionGuard {
  private readonly fetchImpl: SystemOneFetch;
  private readonly now: () => number;
  private readonly readFreeMemory: () => number | null;
  private readonly entries = new Map<string, GuardEntry>();
  private readonly psInFlight = new Map<string, Promise<PsProbe>>();

  constructor(
    private readonly logger: LaneRoutingLogger,
    seams: DecisionGuardSeams = {},
  ) {
    this.fetchImpl = seams.fetch ?? defaultFetch;
    this.now = seams.now ?? (() => performance.now());
    this.readFreeMemory = seams.freeMemoryBytes ?? (() => freemem());
  }

  /**
   * Whether a decision request may be sent now. Never throws: an internal
   * failure is a logged `skip`.
   */
  async admit(request: DecisionGuardRequest): Promise<DecisionGuardDecision> {
    const { selection, target } = request;
    if (!isGuarded(selection)) {
      return {
        kind: 'send',
        ticket: { key: guardKey(target.baseUrl, target.model), loads: false },
        budgetMs: request.warmMs,
      };
    }
    try {
      const decision = await this.admitGuarded(selection, request);
      if (decision.kind === 'skip') {
        this.logger.debug('[lane-routing] decision guard skipped a request', {
          model: target.model,
          cause: decision.cause,
          detail: decision.detail,
        });
      }
      return decision;
    } catch (error: unknown) {
      this.logger.warn('[lane-routing] decision guard failed', {
        model: target.model,
        name: loggableErrorName(error),
      });
      return { kind: 'skip', cause: 'unclassified', detail: 'guard failed' };
    }
  }

  /**
   * Releases the ticket's load reservation and records the outcome. A
   * success ends any backoff (R27); a failed or aborted load starts one. A
   * failed warm request starts none: no load happened.
   */
  settle(ticket: DecisionGuardTicket, outcome: DecisionGuardSettlement): void {
    const entry = this.entries.get(ticket.key);
    if (entry === undefined) return;
    if (ticket.loads) entry.loadInFlight = false;
    if (outcome === 'succeeded') {
      entry.backoffUntil = null;
      entry.lastResident = true;
      return;
    }
    if (ticket.loads) {
      entry.backoffUntil = this.now() + DECISION_GUARD_BACKOFF_MS;
    }
  }

  /**
   * Badge status (R18, R28). GET requests only; updates the shared
   * classification, clears backoff on a resident model, never reserves a
   * load.
   */
  async probeStatus(
    selection: DecisionModelSelection,
    target: DecisionEndpoint,
    signal?: AbortSignal,
  ): Promise<DecisionRoutingStatus> {
    if (!isGuarded(selection)) {
      return { kind: 'unknown', target: 'provider', backoffRemainingMs: null };
    }
    const key = guardKey(target.baseUrl, target.model);
    try {
      return await this.probeGuardedStatus(selection, target, key, signal);
    } catch (error: unknown) {
      this.logger.warn('[lane-routing] decision guard status failed', {
        model: target.model,
        name: loggableErrorName(error),
      });
      return {
        kind: 'unknown',
        target: 'unclassified',
        backoffRemainingMs: this.backoffRemaining(key),
      };
    }
  }

  private async admitGuarded(
    selection: GuardedSelection,
    request: DecisionGuardRequest,
  ): Promise<DecisionGuardDecision> {
    const { target } = request;
    const key = guardKey(target.baseUrl, target.model);
    const entry = this.entryFor(key, selection);

    // 1. One load per key at a time.
    if (entry.loadInFlight) return skip('model-cold', 'load in flight');

    // 2. A known non-Ollama endpoint: reachability only, never cold (R28).
    if (entry.classification === 'non-ollama') {
      return this.admitNonOllama(key, request);
    }

    // 3. Residency, also during backoff (R27: probes continue).
    const ps = await this.probePs(key, target);
    if (request.signal?.aborted === true) {
      return skip('unreachable', 'request aborted');
    }
    const current = this.entryFor(key, selection);
    this.classify(current, ps);
    if (current.classification === 'non-ollama') {
      return this.admitNonOllama(key, request);
    }
    const resident = residentOf(ps);
    current.lastResident = resident;
    if (resident === true) {
      current.backoffUntil = null;
      return {
        kind: 'send',
        ticket: { key, loads: false },
        budgetMs: request.warmMs,
      };
    }

    // 4. Backoff.
    if (this.backoffActive(current)) {
      return skip('backoff', 'load backoff active');
    }

    // 5. Residency unverifiable (R19, R26).
    if (resident === null) {
      this.startBackoff(current);
      return current.classification === 'unclassified'
        ? skip('unclassified', 'target not classified')
        : skip('model-cold', 'residency unverifiable');
    }

    // 6. Not loaded: the budget must cover a load (R26).
    const loadBudget = selectRequestBudgetMs({
      warmMs: request.warmMs,
      coldMs: request.coldMs,
      resident: false,
    });
    if (loadBudget < SYSTEM_ONE_LOAD_TIMEOUT_MS) {
      this.startBackoff(current);
      return skip(
        'model-cold',
        `budget ${loadBudget} ms is shorter than the ${SYSTEM_ONE_LOAD_TIMEOUT_MS} ms load budget`,
      );
    }

    // 7. Loopback daemon: memory must cover the model (R20, CE2-8).
    if (isLoopbackBase(target.baseUrl)) {
      const memory = await this.localMemoryVerdict(target, request.signal);
      if (memory !== null) {
        this.startBackoff(this.entryFor(key, selection));
        return skip('low-memory', memory);
      }
    }

    // 8. Re-check and reserve with no await in between (CE2-9).
    const latest = this.entryFor(key, selection);
    if (latest.loadInFlight) return skip('model-cold', 'load in flight');
    if (this.backoffActive(latest)) {
      return skip('backoff', 'backoff started meanwhile');
    }
    latest.loadInFlight = true;
    return { kind: 'send', ticket: { key, loads: true }, budgetMs: loadBudget };
  }

  private async admitNonOllama(
    key: string,
    request: DecisionGuardRequest,
  ): Promise<DecisionGuardDecision> {
    const reachable = await this.reachable(request.target, request.signal);
    if (!reachable) return skip('unreachable', 'endpoint did not answer');
    return {
      kind: 'send',
      ticket: { key, loads: false },
      budgetMs: request.warmMs,
    };
  }

  private async probeGuardedStatus(
    selection: GuardedSelection,
    target: DecisionEndpoint,
    key: string,
    signal: AbortSignal | undefined,
  ): Promise<DecisionRoutingStatus> {
    const entry = this.entryFor(key, selection);
    if (entry.classification === 'non-ollama') {
      return this.nonOllamaStatus(key, target, signal);
    }
    const ps = await this.probePs(key, target);
    const current = this.entryFor(key, selection);
    this.classify(current, ps);
    if (current.classification === 'non-ollama') {
      return this.nonOllamaStatus(key, target, signal);
    }
    const daemon: DecisionRoutingTarget =
      current.classification === 'ollama' ? 'ollama-daemon' : 'unclassified';
    const resident = residentOf(ps);
    current.lastResident = resident;
    if (resident === true) {
      current.backoffUntil = null;
      return { kind: 'loaded', target: daemon, backoffRemainingMs: null };
    }
    if (resident === null) {
      return {
        kind: 'unknown',
        target: daemon,
        backoffRemainingMs: this.backoffRemaining(key),
      };
    }
    const tags = await this.lookupTags(target, signal);
    const local = isLoopbackBase(target.baseUrl);
    const cannotLoad =
      tags.kind === 'absent' ||
      (local && memoryShortfall(tags, this.freeMemory()) !== null);
    return {
      kind: cannotLoad ? 'cannot-load' : 'cold',
      target: daemon,
      backoffRemainingMs: this.backoffRemaining(key),
    };
  }

  private async nonOllamaStatus(
    key: string,
    target: DecisionEndpoint,
    signal: AbortSignal | undefined,
  ): Promise<DecisionRoutingStatus> {
    const reachable = await this.reachable(target, signal);
    return {
      kind: reachable ? 'reachable' : 'unreachable',
      target: 'non-ollama',
      backoffRemainingMs: this.backoffRemaining(key),
    };
  }

  /**
   * `null` when the local memory rule allows a load, else why not. Missing
   * size or free-memory evidence forbids the load (R20).
   */
  private async localMemoryVerdict(
    target: DecisionEndpoint,
    signal: AbortSignal | undefined,
  ): Promise<string | null> {
    const tags = await this.lookupTags(target, signal);
    return memoryShortfall(tags, this.freeMemory());
  }

  /** Sticky classification of a custom target from its `/api/ps` answer (R19, CE2-5). */
  private classify(entry: GuardEntry, ps: PsProbe): void {
    if (entry.classification !== 'unclassified' || ps.kind !== 'http') return;
    if (ps.ok && ps.resident !== null) {
      entry.classification = 'ollama';
    } else if (ps.status === 404 || ps.ok) {
      entry.classification = 'non-ollama';
    }
    // 401, 5xx and other statuses leave it unclassified.
  }

  /** `GET /api/ps`, one request per key at a time (coalesced). */
  private probePs(key: string, target: DecisionEndpoint): Promise<PsProbe> {
    const pending = this.psInFlight.get(key);
    if (pending !== undefined) return pending;
    const probe = this.fetchPs(target).finally(() => {
      this.psInFlight.delete(key);
    });
    this.psInFlight.set(key, probe);
    return probe;
  }

  private async fetchPs(target: DecisionEndpoint): Promise<PsProbe> {
    const url = ollamaPsUrl(target.baseUrl);
    if (url === null) return { kind: 'transport' };
    try {
      // Shared by coalesced callers: only the probe timeout bounds it.
      const response = await this.fetchImpl(url, {
        method: 'GET',
        headers: authHeaders(target),
        signal: AbortSignal.timeout(SYSTEM_ONE_RESIDENCY_PROBE_TIMEOUT_MS),
      });
      if (!response.ok) {
        return {
          kind: 'http',
          status: response.status,
          ok: false,
          resident: null,
        };
      }
      const body = await response.text();
      return {
        kind: 'http',
        status: response.status,
        ok: true,
        resident: residentFromPsBody(body, target.model),
      };
    } catch (error: unknown) {
      this.logProbeFailure('/api/ps', error);
      return { kind: 'transport' };
    }
  }

  /** `GET /v1/models`: any HTTP answer is reachable (R19). */
  private async reachable(
    target: DecisionEndpoint,
    signal: AbortSignal | undefined,
  ): Promise<boolean> {
    try {
      await this.fetchImpl(systemOneUrl(target.baseUrl, OPENAI_MODELS_PATH), {
        method: 'GET',
        headers: authHeaders(target),
        signal: probeSignal(signal),
      });
      return true;
    } catch (error: unknown) {
      // degradation-audit: reported - a failed reachability probe is logged; the target counts as unreachable, so no request is sent.
      this.logProbeFailure(OPENAI_MODELS_PATH, error);
      return false;
    }
  }

  /** `GET /api/tags` and the entry of the target model. */
  private async lookupTags(
    target: DecisionEndpoint,
    signal: AbortSignal | undefined,
  ): Promise<TagsLookup> {
    let body: string;
    try {
      const response = await this.fetchImpl(
        systemOneUrl(target.baseUrl, OLLAMA_TAGS_PATH),
        {
          method: 'GET',
          headers: authHeaders(target),
          signal: probeSignal(signal),
        },
      );
      if (!response.ok) return { kind: 'failed' };
      body = await response.text();
    } catch (error: unknown) {
      this.logProbeFailure(OLLAMA_TAGS_PATH, error);
      return { kind: 'failed' };
    }
    return tagsLookupFromBody(body, target.model);
  }

  private freeMemory(): number | null {
    try {
      const value = this.readFreeMemory();
      return value !== null && Number.isFinite(value) && value >= 0
        ? value
        : null;
    } catch {
      // degradation-audit: optional-capability - missing free-memory evidence is null, which forbids a local model load (R20).
      return null;
    }
  }

  private backoffActive(entry: GuardEntry): boolean {
    return entry.backoffUntil !== null && this.now() < entry.backoffUntil;
  }

  private startBackoff(entry: GuardEntry): void {
    entry.backoffUntil = this.now() + DECISION_GUARD_BACKOFF_MS;
  }

  private backoffRemaining(key: string): number | null {
    const until = this.entries.get(key)?.backoffUntil ?? null;
    if (until === null) return null;
    const remaining = until - this.now();
    return remaining > 0 ? remaining : null;
  }

  /**
   * The entry of `key`, created when missing and marked most recently used.
   * An `ollama` selection always classifies its key as Ollama.
   */
  private entryFor(key: string, selection: GuardedSelection): GuardEntry {
    let entry = this.entries.get(key);
    if (entry === undefined) {
      entry = {
        classification: 'unclassified',
        backoffUntil: null,
        loadInFlight: false,
        lastResident: null,
      };
    } else {
      this.entries.delete(key);
    }
    this.entries.set(key, entry);
    if (selection.kind === 'ollama') entry.classification = 'ollama';
    this.evict();
    return entry;
  }

  /** Drops the least recently touched entries with no load in flight. */
  private evict(): void {
    for (const [key, entry] of this.entries) {
      if (this.entries.size <= DECISION_GUARD_MAX_ENTRIES) return;
      if (!entry.loadInFlight) this.entries.delete(key);
    }
  }

  private logProbeFailure(path: string, error: unknown): void {
    this.logger.debug('[lane-routing] decision guard probe failed', {
      path,
      name: loggableErrorName(error),
    });
  }
}

function isGuarded(
  selection: DecisionModelSelection,
): selection is GuardedSelection {
  return selection.kind === 'ollama' || selection.kind === 'custom';
}

function skip(
  cause: DecisionGuardSkipCause,
  detail: string,
): DecisionGuardDecision {
  return { kind: 'skip', cause, detail };
}

function residentOf(ps: PsProbe): boolean | null {
  return ps.kind === 'http' && ps.ok ? ps.resident : null;
}

/**
 * Normalised `(baseUrl, model)` key (R34, CE2-1). A tag-less model gets
 * `:latest`, the same rule as `labelMatches`.
 */
function guardKey(baseUrl: string, model: string): string {
  const parsed = parseEndpointBaseUrl(baseUrl);
  const base = parsed.ok ? parsed.baseUrl : baseUrl.trim();
  const trimmed = model.trim();
  const tagged = trimmed.includes(':') ? trimmed : `${trimmed}:latest`;
  return `${base}|${tagged}`;
}

function authHeaders(target: DecisionEndpoint): Record<string, string> {
  return target.apiKey === undefined || target.apiKey.length === 0
    ? {}
    : { authorization: `Bearer ${target.apiKey}` };
}

function probeSignal(signal: AbortSignal | undefined): AbortSignal {
  const timeout = AbortSignal.timeout(SYSTEM_ONE_RESIDENCY_PROBE_TIMEOUT_MS);
  return signal === undefined ? timeout : AbortSignal.any([signal, timeout]);
}

function tagsLookupFromBody(body: string, model: string): TagsLookup {
  let parsed: unknown;
  try {
    parsed = JSON.parse(body);
  } catch {
    return { kind: 'failed' };
  }
  const envelope = OllamaTagsResponseSchema.safeParse(parsed);
  if (!envelope.success) return { kind: 'failed' };
  for (const raw of envelope.data.models.slice(0, OLLAMA_CATALOG_MAX_MODELS)) {
    const entry = OllamaTagEntrySchema.safeParse(raw);
    if (!entry.success) continue;
    if (
      labelMatches(entry.data.name, model) ||
      labelMatches(entry.data.model, model)
    ) {
      return { kind: 'present', size: entry.data.size };
    }
  }
  return { kind: 'absent' };
}

/** `null` when free memory covers `ceil(size * 1.25)` bytes, else the reason (R20). */
function memoryShortfall(
  tags: TagsLookup,
  freeBytes: number | null,
): string | null {
  if (tags.kind === 'failed') return 'model size unknown';
  if (tags.kind === 'absent') return 'model not installed';
  if (tags.size === undefined) return 'model size unknown';
  if (freeBytes === null) return 'free memory unknown';
  const needed = Math.ceil(tags.size * LOAD_MEMORY_FACTOR);
  return freeBytes >= needed
    ? null
    : `free memory ${freeBytes} bytes is below the ${needed} bytes a load needs`;
}

const defaultFetch: SystemOneFetch = (url, init) => fetch(url, init);
