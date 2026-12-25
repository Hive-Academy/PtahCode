/**
 * Spaces (issue 2016): HTTP fetch wrapper for MCP App servers.
 *
 * Enforces `redirect: 'error'` on every request (both GET and POST, regardless
 * of what the caller or SDK passes) so an Authorization header is never leaked
 * to a redirect target, and creates a dedicated per-POST `AbortController`
 * wired to the request/Space `AbortSignal`.
 */
import { AsyncLocalStorage } from 'node:async_hooks';
import type { FetchLike } from '@modelcontextprotocol/sdk/shared/transport.js';
import {
  JSONRPCMessageSchema,
  isJSONRPCErrorResponse,
  isJSONRPCResultResponse,
} from '@modelcontextprotocol/sdk/types.js';

const REDIRECT_STATUS_CODES = new Set([300, 301, 302, 303, 307, 308]);

const activeRequestSignal = new AsyncLocalStorage<AbortSignal>();

export interface SpaceFetchOptions {
  readonly baseFetch?: FetchLike;
  readonly signal?: AbortSignal;
  readonly onPrematureSseEof?: () => void;
  readonly onExpectedErrorReconnect?: () => void;
  readonly onPostPending?: (statusPromise: Promise<number | null>) => void;
}

/** Runs `fn` with a per-request/Space `AbortSignal` bound to POSTs made inside it. */
export function runWithSpaceFetchSignal<T>(
  signal: AbortSignal,
  fn: () => T,
): T {
  return activeRequestSignal.run(signal, fn);
}

function collectSignals(
  signals: readonly (AbortSignal | null | undefined)[],
): AbortSignal[] {
  const seen = new Set<AbortSignal>();
  for (const signal of signals) {
    if (signal !== undefined && signal !== null) {
      seen.add(signal);
    }
  }
  return [...seen];
}

function combineSignals(
  signals: readonly AbortSignal[],
): AbortSignal | undefined {
  if (signals.length === 0) return undefined;
  if (signals.length === 1) return signals[0];
  return AbortSignal.any([...signals]);
}

interface LinkedController {
  readonly controller: AbortController;
  readonly unlink: () => void;
}

function linkPostController(
  parentSignals: readonly AbortSignal[],
): LinkedController {
  const postController = new AbortController();
  if (parentSignals.length === 0) {
    return { controller: postController, unlink: () => undefined };
  }

  for (const signal of parentSignals) {
    if (signal.aborted) {
      postController.abort(signal.reason);
      return { controller: postController, unlink: () => undefined };
    }
  }

  const cleanups: Array<() => void> = [];
  const unlink = () => {
    for (const remove of cleanups.splice(0)) {
      remove();
    }
  };

  for (const signal of parentSignals) {
    const onAbort = () => {
      unlink();
      postController.abort(signal.reason);
    };
    signal.addEventListener('abort', onAbort, { once: true });
    cleanups.push(() => signal.removeEventListener('abort', onAbort));
  }

  return { controller: postController, unlink };
}

function isEventStreamContentType(contentType: string | null): boolean {
  if (!contentType) return false;
  const essence = contentType.split(';', 1)[0]?.trim().toLowerCase();
  return essence === 'text/event-stream';
}

type JsonRpcId = string | number;

function extractExpectedRequestIds(body: RequestInit['body']): Set<JsonRpcId> {
  const ids = new Set<JsonRpcId>();
  if (body === undefined || body === null) return ids;
  let text: string;
  if (typeof body === 'string') {
    text = body;
  } else if (body instanceof ArrayBuffer) {
    text = new TextDecoder().decode(body);
  } else if (ArrayBuffer.isView(body)) {
    text = new TextDecoder().decode(body);
  } else {
    return ids;
  }
  try {
    const parsed: unknown = JSON.parse(text);
    const items = Array.isArray(parsed) ? parsed : [parsed];
    for (const item of items) {
      if (
        item !== null &&
        typeof item === 'object' &&
        'method' in item &&
        'id' in item
      ) {
        const id = (item as Record<string, unknown>)['id'];
        if (typeof id === 'string' || typeof id === 'number') {
          ids.add(id);
        }
      }
    }
  } catch {
    // Non-JSON body; no expected request IDs.
  }
  return ids;
}

interface ParsedSseResponseInfo {
  readonly matchedIds: JsonRpcId[];
  readonly sawAnyResponse: boolean;
  readonly sawAnyResult: boolean;
}

function inspectJsonRpcResponsePayload(parsed: unknown): ParsedSseResponseInfo {
  const validated = JSONRPCMessageSchema.safeParse(parsed);
  if (!validated.success) {
    return { matchedIds: [], sawAnyResponse: false, sawAnyResult: false };
  }
  const message = validated.data;
  if (isJSONRPCResultResponse(message)) {
    return {
      matchedIds: [message.id],
      sawAnyResponse: true,
      sawAnyResult: true,
    };
  }
  if (isJSONRPCErrorResponse(message) && message.id !== undefined) {
    return {
      matchedIds: [message.id],
      sawAnyResponse: true,
      sawAnyResult: false,
    };
  }
  return { matchedIds: [], sawAnyResponse: false, sawAnyResult: false };
}

function wrapPostResponseBody(
  response: Response,
  postSignal: AbortSignal,
  unlink: () => void,
  expectedIds: ReadonlySet<JsonRpcId>,
  onPrematureSseEof: (() => void) | undefined,
  onExpectedErrorReconnect: (() => void) | undefined,
): Response {
  const body = response.body;
  if (!body || typeof body.getReader !== 'function') {
    unlink();
    return response;
  }

  const monitorSse =
    response.ok &&
    response.status !== 202 &&
    isEventStreamContentType(response.headers.get('content-type')) &&
    (onPrematureSseEof !== undefined || onExpectedErrorReconnect !== undefined);

  const reader = body.getReader();
  const decoder = monitorSse ? new TextDecoder() : null;
  const remainingIds = new Set<JsonRpcId>(expectedIds);
  let lineBuffer = '';
  let eventType = '';
  let eventId = '';
  let dataLines: string[] = [];
  let sawAnyResponse = false;
  let sawAnyResult = false;
  let sawEventId = false;

  const isSatisfied = () =>
    expectedIds.size > 0 ? remainingIds.size === 0 : sawAnyResponse;

  const processLine = (rawLine: string) => {
    const line = rawLine.endsWith('\r') ? rawLine.slice(0, -1) : rawLine;
    if (line === '') {
      if (eventId.length > 0) {
        sawEventId = true;
      }
      if (
        (eventType === '' || eventType === 'message') &&
        dataLines.length > 0
      ) {
        try {
          const info = inspectJsonRpcResponsePayload(
            JSON.parse(dataLines.join('\n')),
          );
          if (info.sawAnyResponse) {
            sawAnyResponse = true;
          }
          if (info.sawAnyResult) {
            sawAnyResult = true;
          }
          for (const id of info.matchedIds) {
            remainingIds.delete(id);
          }
        } catch {
          // Non-JSON payload; SDK parser handles errors.
        }
      }
      eventType = '';
      eventId = '';
      dataLines = [];
      return;
    }
    if (line.startsWith(':')) return;
    const colon = line.indexOf(':');
    const field = colon === -1 ? line : line.slice(0, colon);
    let value = colon === -1 ? '' : line.slice(colon + 1);
    if (value.startsWith(' ')) value = value.slice(1);
    if (field === 'event') {
      eventType = value;
    } else if (field === 'data') {
      dataLines.push(value);
    } else if (field === 'id' && !value.includes('\0')) {
      eventId = value;
    }
  };

  const inspectChunk = (chunk: Uint8Array) => {
    if (!decoder) return;
    lineBuffer += decoder.decode(chunk, { stream: true });
    let start = 0;
    for (let i = 0; i < lineBuffer.length; i++) {
      const ch = lineBuffer.charCodeAt(i);
      if (ch === 10 /* \n */) {
        processLine(lineBuffer.slice(start, i));
        start = i + 1;
      } else if (ch === 13 /* \r */) {
        if (i + 1 < lineBuffer.length && lineBuffer.charCodeAt(i + 1) === 10) {
          processLine(lineBuffer.slice(start, i));
          i++;
          start = i + 1;
        } else if (i + 1 < lineBuffer.length) {
          processLine(lineBuffer.slice(start, i));
          start = i + 1;
        }
      }
    }
    lineBuffer = lineBuffer.slice(start);
  };

  const wrappedBody = new ReadableStream<Uint8Array>({
    async pull(controller) {
      try {
        const { value, done } = await reader.read();
        if (done) {
          unlink();
          controller.close();
          if (monitorSse && !postSignal.aborted) {
            if (!isSatisfied()) {
              onPrematureSseEof?.();
            } else if (sawEventId && !sawAnyResult) {
              onExpectedErrorReconnect?.();
            }
          }
          return;
        }
        inspectChunk(value);
        controller.enqueue(value);
      } catch (error) {
        unlink();
        controller.error(error);
      }
    },
    async cancel(reason) {
      unlink();
      // degradation-audit: optional-capability - best-effort upstream reader cancel during stream teardown
      await reader.cancel(reason).catch(() => undefined);
    },
  });

  return new Response(wrappedBody, {
    status: response.status,
    statusText: response.statusText,
    headers: response.headers,
  });
}

/**
 * Creates a `FetchLike` wrapper that always forces `redirect: 'error'` and
 * attaches a per-POST `AbortController` wired to request/Space signals.
 */
export function createSpaceFetch(options: SpaceFetchOptions = {}): FetchLike {
  const baseFetch: FetchLike =
    options.baseFetch ?? ((url, init) => fetch(url, init));

  return async (url, init) => {
    const method = (init?.method ?? 'GET').toUpperCase();
    const parentSignals = collectSignals([
      init?.signal,
      options.signal,
      activeRequestSignal.getStore(),
    ]);

    const linked = method === 'POST' ? linkPostController(parentSignals) : null;
    const expectedIds =
      method === 'POST'
        ? extractExpectedRequestIds(init?.body)
        : new Set<JsonRpcId>();
    const signal = linked
      ? linked.controller.signal
      : combineSignals(parentSignals);

    const nextInit: RequestInit = {
      ...init,
      redirect: 'error',
      ...(signal !== undefined ? { signal } : {}),
    };

    let resolvePostStatus: ((status: number | null) => void) | undefined;
    if (method === 'POST' && options.onPostPending) {
      const statusPromise = new Promise<number | null>((resolve) => {
        resolvePostStatus = resolve;
      });
      options.onPostPending(statusPromise);
    }

    let response: Response;
    try {
      response = await baseFetch(url, nextInit);
    } catch (error) {
      resolvePostStatus?.(null);
      linked?.unlink();
      throw error;
    }

    if (REDIRECT_STATUS_CODES.has(response.status)) {
      resolvePostStatus?.(null);
      linked?.unlink();
      // degradation-audit: reported - best-effort response body cancel before immediately throwing redirect refusal
      await response.body?.cancel().catch(() => undefined);
      throw new TypeError('Redirect not allowed');
    }

    resolvePostStatus?.(response.status);

    if (linked) {
      return wrapPostResponseBody(
        response,
        linked.controller.signal,
        linked.unlink,
        expectedIds,
        options.onPrematureSseEof,
        options.onExpectedErrorReconnect,
      );
    }
    return response;
  };
}

export const spaceFetch: FetchLike = createSpaceFetch();
