/**
 * Code Execution Engine
 *
 * Runs AI-generated JavaScript for `execute_code` with timeout protection and
 * smart code wrapping.
 *
 * The code does not run in the host process. Each run starts a short-lived
 * execution process (see `sandbox-process.ts`) with no environment, no file
 * system access and no child-process access. Inside that process a `vm`
 * context holds the code and a mirror of the `ptah` API. The real `ptah` API
 * stays here in the host. The mirror asks for each call with a text frame; the
 * host checks the frame against the description of this run, runs the method
 * in the context of the caller, and answers with JSON text. Only text crosses
 * between the two sides, and the host reads the outcome as data.
 *
 * The code can only do what the scoped `ptah` API of its run allows. A run
 * that sends a broken frame, too much output, or does not end in time is
 * killed.
 */

import { AsyncLocalStorage } from 'node:async_hooks';

import { Logger } from '@ptah-extension/vscode-core';
import { PtahAPI } from '../types';
import { captureMcpRequestContext } from './mcp-request-context';
import { GatePinPolicyRefusal } from './gate-pin-policy-refusal';
import { SpawnRouteRefusal } from './spawn-route-resolver';
import {
  acquireSandboxSlot,
  launchSandboxProcess,
  runAsSandboxCall,
  runInSandbox,
  type SandboxProcess,
} from './sandbox-process';
import { isUnavailableNamespace } from '../unavailable-namespace';
import {
  invalidateSandboxRuntime,
  resolveSandboxExecutableWithin,
} from './sandbox-runtime';
import {
  MAX_PATH_CHARS,
  MAX_SHAPE_CHARS,
  MAX_SOURCE_CHARS,
  isApiKey,
  parseJsonText,
  type SandboxOutcome,
} from './sandbox-wire';

/**
 * Dependencies for code execution
 */
export interface CodeExecutionDependencies {
  ptahAPI: PtahAPI;
  logger: Logger;
  /**
   * Aborted when the caller stops waiting for the `execute_code` call. The
   * execution then ends with a cancellation error, and every `ptah.*` method
   * the code calls can read it through `getExecutionAbortSignal()`.
   */
  signal?: AbortSignal;
}

/**
 * The abort signal of the `execute_code` run that called the current `ptah.*`
 * method. The bridge binds it around each host method call, so it does not
 * depend on async context surviving the vm realm.
 */
const executionSignal = new AsyncLocalStorage<AbortSignal | undefined>();

/**
 * The abort signal of the in-flight `execute_code` run, or `undefined` outside
 * one (or when its caller supplied none). Long-running `ptah.*` methods stop on
 * it (TASK_2026_614 Batch 23).
 */
export function getExecutionAbortSignal(): AbortSignal | undefined {
  return executionSignal.getStore();
}

const executionEnded = new AsyncLocalStorage<AbortSignal>();

/**
 * Aborts when the in-flight `execute_code` run ends for any reason: a result,
 * an error, the timeout or a cancelled call. `undefined` outside a run. A call
 * that waits for a person must stop on it, because nobody waits for the call.
 */
export function getExecutionEndedSignal(): AbortSignal | undefined {
  return executionEnded.getStore();
}

/** Error message when the caller's abort signal ends an execution. */
export const EXECUTION_CANCELLED_MESSAGE =
  'Execution cancelled: the caller stopped waiting';

/** Max depth walked when describing the ptah API surface for the sandbox mirror. */
const MAX_API_SHAPE_DEPTH = 6;
/** Max entries of the described API surface. */
const MAX_API_SHAPE_NODES = 20_000;

/** Description of the ptah API: a JSON tree and the set of callable paths. */
export interface ApiDescription {
  readonly shapeJson: string;
  readonly scope: ReadonlySet<string>;
}

/** True for an object literal or a null-prototype object (a namespace). */
function isPlainObject(node: object): boolean {
  const proto: unknown = Object.getPrototypeOf(node);
  return proto === Object.prototype || proto === null;
}

/**
 * The public members of one node of the ptah API. This is the single rule for
 * both the description and the call path, so they cannot differ.
 *
 * The public surface is explicit: a namespace is an object literal, and its
 * own enumerable data properties are its members. An instance of a class has
 * no public members, because a class has no way to mark a method as private
 * at run time (its fields, its private methods and its dependencies would all
 * be public). A service that must be callable is wrapped in an object literal
 * that names its methods. A getter never runs on behalf of the code.
 */
function publicMembers(node: object): Map<string, unknown> {
  const members = new Map<string, unknown>();
  if (!isPlainObject(node)) return members;
  for (const key of Object.keys(node)) {
    if (!isApiKey(key)) continue;
    const descriptor = Object.getOwnPropertyDescriptor(node, key);
    if (descriptor && 'value' in descriptor) {
      members.set(key, descriptor.value);
    }
  }
  return members;
}

/**
 * Describe the ptah API surface: `1` marks a callable method, a nested object
 * marks a sub-namespace, `2` a namespace that could not start. Only the public members of each node are listed (see
 * `publicMembers`), and a namespace without a callable method is left out.
 * Only this description (never the API itself) is sent to the execution
 * process, and its set of callable paths is the exact scope of the run.
 *
 * @internal Exported for the contract tests.
 */
export function describeApi(api: unknown): ApiDescription {
  const scope = new Set<string>();
  let nodes = 0;
  const walk = (
    node: unknown,
    prefix: string,
    depth: number,
    seen: WeakSet<object>,
  ): Record<string, unknown> => {
    const shape: Record<string, unknown> = {};
    if (
      node === null ||
      typeof node !== 'object' ||
      depth >= MAX_API_SHAPE_DEPTH ||
      seen.has(node)
    ) {
      return shape;
    }
    seen.add(node);
    for (const [key, value] of publicMembers(node)) {
      if (++nodes > MAX_API_SHAPE_NODES) {
        throw new Error(
          'The ptah API description is too large to execute code',
        );
      }
      const path = prefix ? `${prefix}.${key}` : key;
      // A path the wire format refuses is not listed.
      if (path.length > MAX_PATH_CHARS) continue;
      if (typeof value === 'function') {
        shape[key] = 1;
        scope.add(path);
      } else if (isUnavailableNamespace(value)) {
        // `2` marks a namespace that could not start: each member of it
        // reports that failure through its `unavailable` method.
        shape[key] = 2;
        scope.add(`${path}.unavailable`);
      } else if (value !== null && typeof value === 'object') {
        const child = walk(value, path, depth + 1, seen);
        if (Object.keys(child).length > 0) shape[key] = child;
      }
    }
    // Only the ancestors of a node count as visited: a second name for the
    // same namespace is listed too.
    seen.delete(node);
    return shape;
  };
  const shapeJson = JSON.stringify(walk(api, '', 0, new WeakSet()));
  if (shapeJson.length > MAX_SHAPE_CHARS) {
    throw new Error('The ptah API description is too large to execute code');
  }
  return { shapeJson, scope };
}

/**
 * Resolve a dotted path against the real ptah API through the same public
 * members as `describeApi` and return [receiver, method]. Returns [null, null]
 * when the path does not resolve to a callable.
 */
function resolvePtahMethod(
  api: PtahAPI,
  dottedPath: string,
): [unknown, ((...args: unknown[]) => unknown) | null] {
  let receiver: unknown = null;
  let current: unknown = api;
  for (const part of dottedPath.split('.')) {
    if (current === null || typeof current !== 'object') return [null, null];
    const members = publicMembers(current);
    if (!members.has(part)) return [null, null];
    receiver = current;
    current = members.get(part);
  }
  return [
    receiver,
    typeof current === 'function'
      ? (current as (...args: unknown[]) => unknown)
      : null,
  ];
}

/**
 * Host-side call handler for the execution process. Resolves to the JSON
 * envelope text of the outcome and NEVER rejects: success and failure both
 * travel as data.
 */
function createBridge(
  ptahAPI: PtahAPI,
  signal: AbortSignal | undefined,
  ended: AbortSignal,
): (dottedPath: string, args: unknown[]) => Promise<string> {
  // Like the abort signal: the caller identity must not depend on async context
  // surviving between the process pipes and the host, because permissions
  // follow from it. Every call runs in the async context of `executeCode`.
  const inCallerContext = captureMcpRequestContext();
  const inRunContext = AsyncLocalStorage.snapshot();
  return async (dottedPath: string, args: unknown[]): Promise<string> => {
    try {
      const [receiver, method] = resolvePtahMethod(ptahAPI, dottedPath);
      if (method === null) {
        return JSON.stringify({
          ok: false,
          error: `ptah.${dottedPath} is not a function`,
        });
      }
      const value = await inRunContext(() =>
        runAsSandboxCall(() =>
          inCallerContext(() =>
            executionEnded.run(ended, () =>
              executionSignal.run(signal, () => method.apply(receiver, args)),
            ),
          ),
        ),
      );
      return encodeHostValue(value);
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : String(error);
      const code =
        error instanceof SpawnRouteRefusal
          ? error.refusal.code
          : error instanceof GatePinPolicyRefusal
            ? error.code
            : undefined;
      return JSON.stringify({
        ok: false,
        error: message,
        ...(code !== undefined ? { code } : {}),
      });
    }
  };
}

/**
 * Encode the value that a ptah method returned. `undefined` has its own
 * field, so it stays different from `null`. An Error keeps its name and
 * message. A value that JSON cannot hold gives a clear error.
 */
function encodeHostValue(value: unknown): string {
  if (value === undefined) return JSON.stringify({ ok: true, undef: true });
  if (typeof value === 'bigint') {
    return JSON.stringify({ ok: true, value: String(value) });
  }
  try {
    const envelope = { ok: true, value };
    const text = JSON.stringify(
      envelope,
      function (this: unknown, key: string, entry: unknown) {
        // A function, a symbol or a toJSON that gives nothing has no JSON
        // form. It must not look like a reply of undefined.
        if (
          this === envelope &&
          key === 'value' &&
          (entry === undefined ||
            typeof entry === 'function' ||
            typeof entry === 'symbol')
        ) {
          throw new TypeError('The reply has no JSON form');
        }
        return entry instanceof Error
          ? { name: entry.name, message: entry.message }
          : entry;
      },
    );
    if (typeof text === 'string') return text;
  } catch {
    // degradation-audit: reported - the code receives the error below.
  }
  return JSON.stringify({
    ok: false,
    error:
      'The result of the ptah call cannot be converted to JSON (for example a function, a symbol, a BigInt, a circular reference or a conversion method that failed)',
  });
}

/** Turn the outcome of the process into a host value, or throw its error. */
function outcomeToValue(outcome: SandboxOutcome): unknown {
  switch (outcome.k) {
    case 'u':
      return undefined;
    case 's':
    case 't':
      return outcome.v;
    case 'j':
      try {
        return parseJsonText(outcome.v);
      } catch {
        return outcome.v;
      }
    case 'e': {
      const error = new Error(outcome.m) as Error & { code?: string };
      if (outcome.n) error.name = outcome.n;
      if (outcome.c) error.code = outcome.c;
      throw error;
    }
  }
}

/**
 * Start the execution process with the chosen runtime. A runtime that cannot
 * start is forgotten, so the next run chooses again. This holds when the
 * start throws, when the process reports an error, and when the process ends
 * with an error before it sent any output and without a stop by the host. A
 * result, an abort, a time limit or a stop by the host never forgets it.
 */
export function launchChosenRuntime(
  executable: string,
  launch: (executable: string) => SandboxProcess = launchSandboxProcess,
): SandboxProcess {
  let child: SandboxProcess;
  try {
    child = launch(executable);
  } catch (error) {
    invalidateSandboxRuntime(executable);
    throw error;
  }
  let sentOutput = false;
  let stoppedByHost = false;
  child.stdout?.on('data', () => {
    sentOutput = true;
  });
  const stop = child.kill.bind(child);
  child.kill = (killSignal?: NodeJS.Signals): boolean => {
    stoppedByHost = true;
    return stop(killSignal);
  };
  child.on('error', () => {
    if (!sentOutput) invalidateSandboxRuntime(executable);
  });
  child.on('exit', (code, exitSignal) => {
    const failed = code !== 0 || exitSignal !== null;
    if (failed && !sentOutput && !stoppedByHost) {
      invalidateSandboxRuntime(executable);
    }
  });
  return child;
}

/**
 * Execute code in an execution process with the ptah membrane.
 * Timeout protection ends the process; the caller's signal does too.
 */
export async function executeCode(
  code: string,
  timeout: number,
  deps: CodeExecutionDependencies,
): Promise<unknown> {
  const { ptahAPI, logger, signal } = deps;

  if (signal?.aborted) {
    throw new Error(EXECUTION_CANCELLED_MESSAGE);
  }

  logger.info(`Executing code (timeout: ${timeout}ms)`, 'CodeExecutionMCP', {
    codePreview: code.substring(0, 100),
  });

  const wrappedCode = wrapCodeForExecution(code);

  logger.debug('Wrapped code for execution', 'CodeExecutionMCP', {
    original: code.substring(0, 100),
    wrapped: wrappedCode.substring(0, 150),
  });

  if (wrappedCode.length > MAX_SOURCE_CHARS) {
    throw new Error('The code is too large to execute');
  }

  const api = describeApi(ptahAPI);
  const ended = new AbortController();
  const invoke = createBridge(ptahAPI, signal, ended.signal);
  // The first choice can take time. It runs before the slot is taken and
  // ends with the signal or the time limit of this run.
  const startedAt = Date.now();
  const executable = await resolveSandboxExecutableWithin({
    signal,
    timeoutMs: timeout,
    cancelledMessage: EXECUTION_CANCELLED_MESSAGE,
    timeoutMessage: `Execution timeout (${timeout}ms)`,
  });
  // One time limit covers the choice and the run: the run gets the time that is left.
  const remainingMs = timeout - (Date.now() - startedAt);
  if (remainingMs <= 0) {
    throw new Error(`Execution timeout (${timeout}ms)`);
  }
  const release = await acquireSandboxSlot(signal, EXECUTION_CANCELLED_MESSAGE);

  try {
    const outcome = await runInSandbox(
      {
        source: wrappedCode,
        shapeJson: api.shapeJson,
        scope: api.scope,
        timeoutMs: remainingMs,
        ...(signal ? { signal } : {}),
        timeoutMessage: `Execution timeout (${timeout}ms)`,
        cancelledMessage: EXECUTION_CANCELLED_MESSAGE,
        invoke,
        onLog: (level, message) => {
          logger.debug(
            `[sandbox console.${level}] ${message}`,
            'CodeExecutionMCP',
          );
        },
        onDiagnostic: (text) => {
          logger.warn(
            `Execution process reported: ${text.slice(0, 500)}`,
            'CodeExecutionMCP',
          );
        },
      },
      () => launchChosenRuntime(executable),
    );
    const result = outcomeToValue(outcome);

    logger.info('Code execution successful', 'CodeExecutionMCP', {
      resultType: typeof result,
    });

    return result;
  } catch (error: unknown) {
    logger.error(
      'Code execution failed',
      error instanceof Error ? error : new Error(String(error)),
    );
    throw error;
  } finally {
    ended.abort();
    release();
  }
}

/**
 * Smart code wrapping for execution
 *
 * Analyzes the code pattern and wraps it appropriately:
 * - Simple expressions -> add `return`
 * - Already has return -> use as-is
 * - IIFE expressions -> add `return` to capture result
 * - Multi-statement code -> wrap in async IIFE
 * - Variable declarations at top level -> wrap in async IIFE
 */
export function wrapCodeForExecution(code: string): string {
  const trimmed = code.trim();
  if (/^return\s/.test(trimmed)) {
    return code;
  }
  const iifePattern =
    /^\((?:async\s+)?(?:function\s*\(|(?:\([^)]*\)|[a-zA-Z_$][a-zA-Z0-9_$]*)\s*=>)/;
  if (iifePattern.test(trimmed)) {
    return `return ${code}`;
  }
  if (/^(const|let|var)\s/.test(trimmed)) {
    if (/\breturn\b/.test(trimmed)) {
      return `return (async function() { ${code} })()`;
    } else {
      const statements = trimmed
        .split(';')
        .map((s) => s.trim())
        .filter((s) => s);
      if (statements.length > 0) {
        const lastStatement = statements[statements.length - 1];
        if (/^[a-zA-Z_$][a-zA-Z0-9_$]*$/.test(lastStatement)) {
          return `return (async function() { ${trimmed}; return ${lastStatement}; })()`;
        }
      }
      return `return (async function() { ${code} })()`;
    }
  }
  if (/^await\s/.test(trimmed)) {
    return `return ${code}`;
  }
  const withoutStrings = trimmed.replace(/'[^']*'|"[^"]*"|`[^`]*`/g, ''); // Remove string literals
  if (withoutStrings.includes(';') && !withoutStrings.endsWith(';')) {
    return `return (async function() { ${code} })()`;
  }
  if ((withoutStrings.match(/;/g) || []).length > 1) {
    return `return (async function() { ${code} })()`;
  }
  return `return ${code}`;
}

/**
 * Serialize execution result for MCP response.
 *
 * The full text is returned, never cut here: the dispatcher's tool-result
 * budget (`tool-result-budget.ts`) bounds what the agent sees and spools
 * the whole text byte-equal, so the output stays recoverable. A cut here ran
 * before that layer and left an incomplete spool (Batch 30 r1 R30-01).
 */
export function serializeResult(result: unknown): string {
  if (result === undefined) {
    return 'undefined';
  }
  if (result === null) {
    return 'null';
  }
  if (typeof result === 'string') {
    return result;
  }
  try {
    // A function or symbol has no JSON form (JSON.stringify gives undefined).
    return JSON.stringify(result, null, 2) ?? String(result);
  } catch {
    return String(result);
  }
}
