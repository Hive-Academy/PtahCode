import Ajv, { type ValidateFunction } from 'ajv';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import {
  sessionGatewayScope,
  type IMcpGateway,
  type McpGatewayCallResult,
  type McpGatewayScope,
} from '@ptah-extension/platform-core';
import {
  applyOutputBudget,
  reduceOutput,
} from '@ptah-extension/tool-output-reducers';
import { PiGateRefusal, PiModeChanged, type PiHostOperation } from './pi-gate';
import {
  PI_RECORD_BYTES,
  validPiCatalogEntry,
  type PiOpenMessage,
  type PiToolImage,
} from './pi-protocol';

const LIST_TIMEOUT_MS = 2_000;
const LIST_GRACE_MS = 250;
const TEXT_BUDGET = { tokens: 2_000, chars: 8_000 } as const;
const UNSAFE_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const jsonRecord = z.record(z.string(), z.json());
/** Leaves most of the open message for the chat history. */
const CATALOG_BYTES = PI_RECORD_BYTES / 4;

export type PiMcpGatewayPort = Pick<
  IMcpGateway,
  'listTools' | 'callTool' | 'isGatewayTool'
>;
export interface PiMcpToolResult {
  readonly output: string;
  readonly images?: readonly PiToolImage[];
}
export type PiMcpLoadStatus = 'ok' | 'disabled' | 'timed-out' | 'failed';
export interface PiMcpToolSet {
  readonly status: PiMcpLoadStatus;
  readonly entries: readonly (Omit<
    PiOpenMessage['catalog'][number],
    'deferred'
  > & { readonly deferred: true })[];
  resolve(name: string): PiHostOperation<PiMcpToolResult> | undefined;
}
type Logger = { warn(message: string, meta?: Record<string, unknown>): void };

function fail(message: string): never {
  throw new PiGateRefusal('failed', message);
}
const isRecord = (v: unknown): v is Record<string, unknown> =>
  Boolean(v) && typeof v === 'object' && !Array.isArray(v);
const line = (v: unknown): string =>
  typeof v === 'string'
    ? v.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\s]+/gu, ' ').trim()
    : '';
const hasUnsafeKey = (v: unknown): boolean =>
  Array.isArray(v)
    ? v.some(hasUnsafeKey)
    : isRecord(v) &&
      Object.entries(v).some(([k, x]) => UNSAFE_KEYS.has(k) || hasUnsafeKey(x));

function serverAndTool(name: string, desc: string) {
  const sep = name.indexOf('__');
  const match = /^\[([^\]]+) via Ptah\](?:\s|$)/.exec(desc);
  return {
    server: (match && line(match[1])) || (sep > 0 ? name.slice(0, sep) : 'mcp'),
    tool: sep > 0 && sep + 2 < name.length ? name.slice(sep + 2) : name,
  };
}

const schemaError = (validate: ValidateFunction): string =>
  validate.errors
    ?.slice(0, 3)
    .map((err) => {
      const p = err.params as Record<string, unknown>;
      const f = p['missingProperty'] ?? p['additionalProperty'];
      return `arguments${err.instancePath}${typeof f === 'string' ? '/' + f : ''} ${err.message ?? err.keyword}`;
    })
    .join('. ') || 'Arguments must match the tool schema.';

function raceAbort<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  signal.throwIfAborted();
  let onAbort = () => undefined as void;
  // degradation-audit: optional-capability — suppress late rejection after abort wins.
  void promise.catch(() => undefined);
  return Promise.race([
    promise,
    new Promise<never>((_, reject) => {
      onAbort = () => reject(signal.reason);
      signal.addEventListener('abort', onAbort, { once: true });
    }),
  ]).finally(() => signal.removeEventListener('abort', onAbort));
}

async function formatResult(
  result: McpGatewayCallResult,
  toolName: string,
  root: string,
  redact: (text: string) => string,
): Promise<PiMcpToolResult> {
  const texts: string[] = [];
  const images: PiToolImage[] = [];
  const mime = (v: unknown) => (line(v) ? ` (${line(v)})` : '');
  for (const item of Array.isArray(result.content) ? result.content : []) {
    if (!isRecord(item)) texts.push('[Unsupported MCP content omitted]');
    else if (item['type'] === 'text' && typeof item['text'] === 'string')
      texts.push(item['text']);
    else if (
      item['type'] === 'image' &&
      typeof item['mimeType'] === 'string' &&
      typeof item['data'] === 'string'
    )
      images.push({ mimeType: item['mimeType'], data: item['data'] });
    else if (item['type'] === 'resource' && isRecord(item['resource']))
      texts.push(
        typeof item['resource']['text'] === 'string'
          ? item['resource']['text']
          : `[Binary resource omitted${mime(item['resource']['mimeType'])}]`,
      );
    else if (item['type'] === 'resource_link') {
      const label = [line(item['name']), line(item['uri'])]
        .filter(Boolean)
        .join(' — ');
      texts.push(
        label ? `[Resource link: ${label}]` : '[Resource link omitted]',
      );
    } else if (item['type'] === 'audio')
      texts.push(`[Audio content omitted${mime(item['mimeType'])}]`);
    else texts.push('[Unsupported MCP content omitted]');
  }
  if (!texts.length && !images.length && result.structuredContent !== undefined)
    texts.push(JSON.stringify(result.structuredContent));
  // A long result is saved to a file and then cut, so remove stored keys first.
  const raw = redact(texts.join('\n'));
  if (!raw) return images.length ? { output: '', images } : { output: '' };
  const { text: output } = await applyOutputBudget({
    text: raw,
    budget: TEXT_BUDGET,
    requestId: randomUUID(),
    spoolRoot: root,
    reduce: ({ tokens, chars }) =>
      reduceOutput(raw, { budgetTokens: tokens, budgetChars: chars }),
    logLabel: `[pi-mcp] ${toolName}`,
  });
  return images.length ? { output, images } : { output };
}

type ListToolsOutcome =
  | {
      readonly status: 'ok';
      readonly tools: Awaited<ReturnType<PiMcpGatewayPort['listTools']>>;
    }
  | { readonly status: 'timed-out' | 'failed'; readonly tools: readonly [] };

async function listTools(
  gateway: PiMcpGatewayPort,
  scope: McpGatewayScope,
  logger?: Logger,
  signal?: AbortSignal,
): Promise<ListToolsOutcome> {
  signal?.throwIfAborted();
  const budget = new AbortController();
  let t1: ReturnType<typeof setTimeout> | undefined;
  let t2: ReturnType<typeof setTimeout> | undefined;
  try {
    const pending = gateway.listTools(
      scope,
      signal ? AbortSignal.any([signal, budget.signal]) : budget.signal,
    );
    // degradation-audit: optional-capability — suppress late rejection after short wait ends.
    void pending.catch(() => undefined);
    const timeout = new Promise<undefined>((resolve) => {
      t1 = setTimeout(() => budget.abort(), LIST_TIMEOUT_MS);
      t2 = setTimeout(
        () => resolve(undefined),
        LIST_TIMEOUT_MS + LIST_GRACE_MS,
      );
    });
    const raced = Promise.race([pending, timeout]);
    const listed = await (signal ? raceAbort(raced, signal) : raced);
    signal?.throwIfAborted();
    if (Array.isArray(listed)) return { status: 'ok', tools: listed };
    if (listed !== undefined) {
      logger?.warn('PI_MCP_LIST_FAILED');
      return { status: 'failed', tools: [] };
    }
    logger?.warn('PI_MCP_LIST_TIMED_OUT');
    return { status: 'timed-out', tools: [] };
  } catch {
    if (signal?.aborted) signal.throwIfAborted();
    if (budget.signal.aborted) {
      logger?.warn('PI_MCP_LIST_TIMED_OUT');
      return { status: 'timed-out', tools: [] };
    }
    // A broken gateway must not block chat open.
    logger?.warn('PI_MCP_LIST_FAILED');
    return { status: 'failed', tools: [] };
  } finally {
    clearTimeout(t1);
    clearTimeout(t2);
  }
}

/** Reconcile a retained MCP tool set against a fresh catalog's names and schema budget. */
export function reconcilePiMcpToolSet(
  previous: PiMcpToolSet,
  existingNames: ReadonlySet<string>,
): PiMcpToolSet {
  if (previous.status !== 'ok')
    return { status: previous.status, entries: [], resolve: () => undefined };
  const entries: PiMcpToolSet['entries'][number][] = [];
  const allowed = new Set<string>();
  let bytes = 0;
  for (const entry of previous.entries) {
    if (existingNames.has(entry.name) || allowed.has(entry.name)) continue;
    const size = Buffer.byteLength(JSON.stringify(entry.parameters));
    if (bytes + size > CATALOG_BYTES) continue;
    bytes += size;
    allowed.add(entry.name);
    entries.push(entry);
  }
  return {
    status: 'ok',
    entries,
    resolve: (name) => (allowed.has(name) ? previous.resolve(name) : undefined),
  };
}

/** List workspace-enabled MCP gateway tools as deferred Pi catalog entries and host operations. */
export async function loadPiMcpTools(options: {
  readonly gateway?: PiMcpGatewayPort;
  readonly workspaceRoot: string;
  /** Removes stored keys from tool output. */
  readonly redact: (text: string) => string;
  readonly toolProfile: 'coding' | 'apps' | 'disabled';
  readonly existingNames?: ReadonlySet<string>;
  readonly logger?: Logger;
  readonly signal?: AbortSignal;
}): Promise<PiMcpToolSet> {
  const root = options.workspaceRoot.trim();
  const { gateway, logger } = options;
  if (options.toolProfile === 'disabled' || !gateway || !root)
    return { status: 'disabled', entries: [], resolve: () => undefined };
  const scope = sessionGatewayScope(root);
  const outcome = await listTools(gateway, scope, logger, options.signal);
  if (outcome.status !== 'ok')
    return { status: outcome.status, entries: [], resolve: () => undefined };
  const listed = outcome.tools;
  // Ajv keeps each schema that it compiles, so it must go away with the chat.
  const ajv = new Ajv({
    strict: false,
    allErrors: true,
    ownProperties: true,
    addUsedSchema: false,
  });
  let bytes = 0;
  const seen = new Set(options.existingNames ?? []);
  const entries: PiMcpToolSet['entries'][number][] = [];
  const skipped: string[] = [];
  const ops = new Map<string, PiHostOperation<PiMcpToolResult>>();

  for (const raw of listed) {
    try {
      const name = typeof raw?.name === 'string' ? raw.name : '';
      if (!name) throw new Error();
      if (!gateway.isGatewayTool(name)) continue;
      if (!isRecord(raw.inputSchema)) throw new Error();
      const normalized = { type: 'object', properties: {}, ...raw.inputSchema };
      if (!validPiCatalogEntry(name, normalized, seen)) throw new Error();
      const parameters = jsonRecord.parse(normalized);
      const size = Buffer.byteLength(JSON.stringify(parameters));
      if (parameters['$async'] || bytes + size > CATALOG_BYTES)
        throw new Error();
      const validate = ajv.compile(parameters);
      const desc = typeof raw.description === 'string' ? raw.description : '';
      const { server, tool } = serverAndTool(name, desc);
      seen.add(name);
      entries.push({
        name,
        description: line(desc).slice(0, 320) || `[${server} via Ptah] ${tool}`,
        parameters,
        deferred: true,
      });
      // Never trust upstream readOnlyHint: every MCP tool is ordinary.
      ops.set(name, {
        kind: 'ordinary',
        async prepare(input, check) {
          check();
          if (!isRecord(input) || hasUnsafeKey(input))
            fail('Tool arguments must be a JSON object.');
          if (!validate(input)) fail(schemaError(validate));
          const args = structuredClone(input);
          return {
            card: { server, tool, arguments: args },
            async execute(recheck, signal) {
              signal.throwIfAborted();
              recheck();
              let result: McpGatewayCallResult;
              try {
                result = await raceAbort(
                  gateway.callTool(scope, name, args, signal),
                  signal,
                );
              } catch (error: unknown) {
                if (signal.aborted && signal.reason instanceof PiModeChanged)
                  fail(
                    'The permission mode changed after dispatch. Check the remote state before retrying.',
                  );
                if (signal.aborted) signal.throwIfAborted();
                if (error instanceof PiGateRefusal) throw error;
                // Log only server and tool name; never leak secrets.
                logger?.warn('PI_MCP_TOOL_CALL_FAILED', { server, tool });
                fail('The MCP tool call failed.');
              }
              const formatted = await formatResult(
                result,
                name,
                root,
                options.redact,
              );
              if (!(signal.reason instanceof PiModeChanged)) {
                signal.throwIfAborted();
                recheck();
              }
              if (result.isError === true)
                fail(formatted.output || 'The MCP tool returned an error.');
              if (signal.reason instanceof PiModeChanged)
                return {
                  ...formatted,
                  output: [
                    formatted.output,
                    'The MCP tool completed. The permission mode changed after dispatch.',
                  ]
                    .filter(Boolean)
                    .join('\n'),
                };
              return formatted;
            },
          };
        },
      });
      bytes += size;
    } catch {
      // degradation-audit: reported — log only skipped tool names without schema or server details.
      skipped.push(line(raw?.name).slice(0, 128) || '<unnamed>');
    }
  }
  if (skipped.length)
    logger?.warn('Skipped invalid Pi MCP tool declarations', {
      tools: skipped,
    });
  return { status: 'ok', entries, resolve: (name) => ops.get(name) };
}
