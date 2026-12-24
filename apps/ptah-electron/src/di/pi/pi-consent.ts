import type { PiModelBinding } from '@ptah-extension/auth-providers';
import {
  PiInferenceError,
  PiUsageObserver,
  preparePiRequest,
  type PiTokenCounts,
} from './pi-inference';

export { PiInferenceError, type PiInferenceFailure } from './pi-inference';

// The lease owns the calibration lifetime. Distinct chat/binding tuples never share samples.
const measurements = new WeakMap<AbortSignal, Map<string, number>>();

export interface PiGrant {
  readonly sourceId: PiModelBinding['sourceId'];
  readonly connectionId: string;
  readonly endpoint: string;
  readonly endpointRevision: number;
  readonly keyRevision: number;
  readonly consentRevision: number;
}

/** Main resolves the live per-chat selection and its reusable grant together.
 * Invalidation (including a model switch or key rotation) synchronously aborts the lease. */
export interface PiGrantStore {
  current(
    chatId: string,
    model: string,
  ): (PiGrant & { readonly signal: AbortSignal }) | undefined;
}
export interface PiSendHost {
  readonly grants: PiGrantStore;
  readonly keys: {
    getCredential(slot: 'apiKey'): Promise<string | undefined>;
    getProviderKey(connectionId: string): Promise<string | undefined>;
  };
  readonly fetch: typeof fetch;
}

function invalidResponse(): never {
  throw new PiInferenceError('response-invalid');
}
function requireGrant(
  host: PiSendHost,
  chatId: string,
  binding: PiModelBinding,
) {
  let grant;
  try {
    grant = host.grants.current(chatId, binding.model);
  } catch {
    throw new PiInferenceError('no-consent');
  }
  if (!grant) throw new PiInferenceError('no-consent');
  if (
    grant.signal.aborted ||
    grant.sourceId !== binding.sourceId ||
    grant.connectionId !== binding.connectionId ||
    grant.endpoint !== binding.endpoint ||
    grant.endpointRevision !== binding.endpointRevision ||
    grant.keyRevision !== binding.keyRevision ||
    grant.consentRevision !== binding.consentRevision
  )
    throw new PiInferenceError('source-changed');
  return grant.signal;
}

const MIN_ECHO_LENGTH = 16;
const MAX_RESPONSE = 16 * 1024 * 1024;
const MAX_EVENT = 1024 * 1024;

function object(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

// All fragments in the order the consumer receives them, whatever their channel.
const ARRIVAL = 'arrival';

/**
 * A provider can divide an echo across model deltas as well as TCP reads.
 * The arrival tail holds frames. A channel tail holds them only when it is long,
 * because interrupted normal text can leave a short one that never resolves.
 * Tails outlive the release of their frames, so the completing frame is always refused.
 */
class EchoGuard {
  /** `at` has the position in `observed` of each character of `text`. */
  private readonly tails = new Map<string, { text: string; at: number[] }>();
  /** First position that each holding tail covers. */
  private readonly holds = new Map<string, number>();
  private readonly held: { frame: string; bytes: number; end: number }[] = [];
  private heldBytes = 0;
  private observed = 0;
  constructor(private readonly key: string | undefined) {}
  private delta(value: unknown, ...channels: string[]) {
    if (!this.key || typeof value !== 'string' || !value) return;
    for (const channel of [ARRIVAL, ...channels])
      this.append(this.key, channel, value);
    this.observed += value.length;
  }
  private append(key: string, channel: string, value: string) {
    const previous = this.tails.get(channel) ?? { text: '', at: [] };
    const joined = previous.text + value;
    if (joined.includes(key)) throw new PiInferenceError('key-echo');
    // Only a suffix starting with the first key byte can complete a later echo.
    const tail = joined.slice(-key.length + 1);
    let start = tail.indexOf(key[0]);
    while (start !== -1) {
      const candidate = tail.slice(start);
      if (key.startsWith(candidate)) {
        const first = joined.length - candidate.length;
        const at = Array.from(
          candidate,
          (_, i) =>
            previous.at[first + i] ??
            this.observed + first + i - previous.text.length,
        );
        this.tails.set(channel, { text: candidate, at });
        const long = Math.min(16, Math.ceil(key.length / 2));
        if (channel === ARRIVAL || candidate.length >= long)
          this.holds.set(channel, at[0]);
        else this.holds.delete(channel);
        return;
      }
      start = tail.indexOf(key[0], start + 1);
    }
    this.tails.delete(channel);
    this.holds.delete(channel);
  }
  observe(value: unknown) {
    const event = object(value);
    if (Array.isArray(event['choices']))
      for (const item of event['choices']) {
        const choice = object(item),
          d = object(choice['delta']);
        const index = typeof choice['index'] === 'number' ? choice['index'] : 0;
        this.delta(d['content'], 'content' + index);
        for (const field of [
          'reasoning_content',
          'reasoning',
          'reasoning_text',
        ])
          // Some servers mirror one text in two of these fields.
          this.delta(d[field], 'reasoning' + index, field + '/' + index);
        if (Array.isArray(d['tool_calls']))
          for (const tool of d['tool_calls']) {
            const call = object(tool),
              fn = object(call['function']);
            this.delta(
              fn['arguments'],
              'arguments' + index + '/' + call['index'],
            );
          }
      }
    const block = object(
      event['type'] === 'content_block_start'
        ? event['content_block']
        : event['delta'],
    );
    for (const field of [
      'text',
      'partial_json',
      'thinking',
      'signature',
      'data',
    ]) {
      this.delta(block[field], 'stream', field + '/' + event['index']);
    }
  }
  async release(
    frame: string,
    complete: boolean,
    signal: AbortSignal,
    sink: (chunk: string) => void | Promise<void>,
  ) {
    const bytes = Buffer.byteLength(frame);
    if (bytes > MAX_EVENT + 2) throw new PiInferenceError('response-too-large');
    this.held.push({ frame, bytes, end: this.observed });
    this.heldBytes += bytes;
    // Past the memory limit, deliver a partial match instead of failing the answer.
    if (complete || this.heldBytes > MAX_EVENT + 2) this.holds.clear();
    let safeEnd = this.observed;
    for (const start of this.holds.values()) safeEnd = Math.min(safeEnd, start);
    const pending = this.held.findIndex((entry) => entry.end > safeEnd);
    const safe = this.held.splice(
      0,
      pending === -1 ? this.held.length : pending,
    );
    for (const entry of safe) {
      this.heldBytes -= entry.bytes;
      signal.throwIfAborted();
      try {
        await sink(entry.frame);
      } catch {
        throw new PiInferenceError('aborted');
      }
    }
  }
}

async function consume(
  response: Response,
  key: string | undefined,
  binding: PiModelBinding,
  signal: AbortSignal,
  activity: () => void,
  onChunk: (chunk: string) => void | Promise<void>,
): Promise<PiTokenCounts | undefined> {
  if (response.status === 401 || response.status === 403)
    throw new PiInferenceError('key-rejected');
  if (response.status === 429) throw new PiInferenceError('rate-limited');
  if (response.status !== 200)
    throw new PiInferenceError('server-error', response.status);
  if (
    response.redirected ||
    !response.body ||
    response.headers
      .get('content-type')
      ?.split(';')[0]
      ?.trim()
      .toLowerCase() !== 'text/event-stream'
  )
    return invalidResponse();
  const usage = new PiUsageObserver(binding.protocol);
  const reader = response.body.getReader();
  const decoder = new TextDecoder('utf-8', { fatal: true });
  const frameBuffer = Buffer.allocUnsafe(MAX_EVENT);
  let frameBytes = 0;
  let lineBytes = 0;
  let bytes = 0;
  let complete = false;
  const guard = new EchoGuard(key);
  async function release(frame: string) {
    if (frame.length > MAX_EVENT)
      throw new PiInferenceError('response-too-large');
    if (key && frame.includes(key)) throw new PiInferenceError('key-echo');
    let event = '';
    const lines: string[] = [];
    for (const line of frame.split(/\r?\n/)) {
      if (!line || line.startsWith(':')) continue;
      if (line.startsWith('event:')) {
        event = line.slice(6).trim();
        if (!/^[a-zA-Z0-9_-]{1,64}$/.test(event)) invalidResponse();
      } else if (line.startsWith('data:'))
        lines.push(line.slice(5).trimStart());
      else invalidResponse();
    }
    if (!lines.length) return;
    if (complete) invalidResponse();
    if (event === 'error')
      throw new PiInferenceError('server-error', response.status);
    const data = lines.join('\n');
    let safeData = data;
    if (data === '[DONE]') {
      if (binding.protocol !== 'openai-completions') invalidResponse();
      complete = true;
    } else {
      const value: unknown = JSON.parse(data);
      safeData = JSON.stringify(value);
      if (!value || typeof value !== 'object' || Array.isArray(value))
        invalidResponse();
      if (key && safeData.includes(key)) throw new PiInferenceError('key-echo');
      if ('error' in value || ('type' in value && value.type === 'error'))
        throw new PiInferenceError('server-error', response.status);
      complete =
        binding.protocol === 'anthropic-messages' &&
        'type' in value &&
        value.type === 'message_stop';
      if (binding.protocol === 'openai-completions') {
        if (!('choices' in value) || !Array.isArray(value.choices))
          invalidResponse();
      } else if (
        !('type' in value) ||
        typeof value.type !== 'string' ||
        (event && event !== value.type) ||
        ![
          'message_start',
          'message_delta',
          'message_stop',
          'content_block_start',
          'content_block_delta',
          'content_block_stop',
          'ping',
        ].includes(value.type)
      )
        invalidResponse();
      guard.observe(value);
      usage.observe(value);
    }
    signal.throwIfAborted();
    const safeFrame =
      (event ? 'event: ' + event + '\n' : '') + 'data: ' + safeData + '\n\n';
    if (key && safeFrame.includes(key)) throw new PiInferenceError('key-echo');
    await guard.release(safeFrame, complete, signal, onChunk);
  }
  try {
    for (;;) {
      signal.throwIfAborted();
      const part = await reader.read().catch(() => {
        throw new PiInferenceError('server-unreachable');
      });
      signal.throwIfAborted();
      if (part.done) break;
      activity();
      bytes += part.value.byteLength;
      if (bytes > MAX_RESPONSE)
        throw new PiInferenceError('response-too-large');
      let offset = 0;
      while (offset < part.value.length) {
        const newline = part.value.indexOf(10, offset);
        const end = newline === -1 ? part.value.length : newline + 1;
        const size = end - offset;
        if (frameBytes + size > MAX_EVENT)
          throw new PiInferenceError('response-too-large');
        frameBuffer.set(part.value.subarray(offset, end), frameBytes);
        frameBytes += size;
        lineBytes += size;
        offset = end;
        if (newline === -1) continue;
        const blank =
          lineBytes === 1 ||
          (lineBytes === 2 && frameBuffer[frameBytes - 2] === 13);
        if (blank) {
          await release(
            decoder
              .decode(frameBuffer.subarray(0, frameBytes - lineBytes))
              .trimEnd(),
          );
          frameBytes = 0;
        }
        lineBytes = 0;
      }
    }
    if (frameBytes || !complete) invalidResponse();
    return usage.counts();
  } finally {
    reader.releaseLock();
  }
}

/** Use for every request purpose, including every summary and continuation. */
export async function sendWithConsent(
  host: PiSendHost,
  chatId: string,
  binding: PiModelBinding,
  payload: unknown,
  onChunk: (safeSse: string) => void | Promise<void>,
  signal: AbortSignal,
  effort?: string,
): Promise<PiTokenCounts | undefined> {
  const request = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  function timeout(ms: number) {
    clearTimeout(timer);
    timer = setTimeout(() => request.abort(), ms);
  }
  let lease: AbortSignal | undefined;
  const deadline = setTimeout(() => request.abort(), binding.record.totalMs);
  function stopReason(): PiInferenceError | undefined {
    if (signal.aborted) return new PiInferenceError('aborted');
    if (lease?.aborted) return new PiInferenceError('source-changed');
    if (request.signal.aborted) return new PiInferenceError('timeout');
    return undefined;
  }
  try {
    const granted = requireGrant(host, chatId, binding);
    lease = granted;
    const selection = JSON.stringify([
      chatId,
      binding.model,
      binding.sourceId,
      binding.connectionId,
      binding.endpoint,
      binding.endpointRevision,
      binding.keyRevision,
      binding.consentRevision,
      binding.contextWindow,
      binding.maxOutput,
    ]);
    const body = preparePiRequest(
      binding,
      payload,
      measurements.get(granted)?.get(selection),
      effort,
    );
    const active = AbortSignal.any([signal, lease, request.signal]);
    active.throwIfAborted();
    timeout(30000);
    const run = async () => {
      let key;
      try {
        key = await (binding.record.slot === 'direct'
          ? host.keys.getCredential('apiKey')
          : host.keys.getProviderKey(binding.connectionId));
      } catch {
        throw new PiInferenceError('key-missing');
      }
      active.throwIfAborted();
      if (!key || key.length > 8192 || !/^[\x21-\x7e]+$/.test(key))
        throw new PiInferenceError('key-missing');
      const echoKey = key.length >= MIN_ECHO_LENGTH ? key : undefined;
      if (!echoKey && binding.sourceId === 'anthropic')
        throw new PiInferenceError('key-too-short');
      if (requireGrant(host, chatId, binding) !== granted)
        throw new PiInferenceError('source-changed');
      const headers: Record<string, string> = {
        'content-type': 'application/json',
        accept: 'text/event-stream',
      };
      if (binding.record.header === 'bearer')
        headers['authorization'] = 'Bearer ' + key;
      else {
        headers['x-api-key'] = key;
        headers['anthropic-version'] = '2023-06-01';
      }
      timeout(binding.record.firstByteMs);
      let response: Response;
      try {
        response = await host.fetch(binding.endpoint, {
          method: 'POST',
          headers,
          body,
          signal: active,
          redirect: 'error',
          credentials: 'omit',
        });
      } catch {
        throw new PiInferenceError('server-unreachable');
      }
      active.throwIfAborted();
      timeout(binding.record.idleMs);
      const usage = await consume(
        response,
        echoKey,
        binding,
        active,
        () => timeout(binding.record.idleMs),
        onChunk,
      );
      active.throwIfAborted();
      if (usage) {
        const tokens = usage.input + usage.cacheRead + usage.cacheWrite;
        if (Number.isSafeInteger(tokens) && tokens > 0) {
          const samples =
            measurements.get(granted) ?? new Map<string, number>();
          samples.set(selection, Buffer.byteLength(body) / tokens);
          measurements.set(granted, samples);
        }
      }
      return usage;
    };
    let aborted!: () => void;
    const stopped = new Promise<never>((_, reject) => {
      aborted = () => reject(stopReason());
      active.addEventListener('abort', aborted, { once: true });
    });
    try {
      return await Promise.race([run(), stopped]);
    } finally {
      active.removeEventListener('abort', aborted);
    }
  } catch (error) {
    throw (
      stopReason() ??
      (error instanceof PiInferenceError
        ? error
        : new PiInferenceError('response-invalid'))
    );
  } finally {
    clearTimeout(timer);
    clearTimeout(deadline);
    request.abort();
  }
}
