/**
 * Name lookups of the browser guard in a helper process.
 *
 * `dns.lookup` calls the system resolver (getaddrinfo) on a thread of the
 * libuv pool, which has four threads by default. A name whose DNS server does
 * not answer holds its thread until the system resolver gives up, often for
 * many seconds. In Ptah's own process, a few such names would delay file
 * access and the lookups of healthy names. The helper has its own, larger
 * pool. It calls the same system resolver, so the hosts file and split DNS
 * apply as before.
 *
 * The helper is Ptah's own executable in Node mode (`ELECTRON_RUN_AS_NODE`),
 * as for the code-execution sandbox. When it cannot start, lookups run in
 * Ptah's process with a small limit (see {@link limitConcurrency}).
 */

import {
  spawn,
  type ChildProcess,
  type SpawnOptions,
} from 'node:child_process';
import { promises as dnsPromises } from 'node:dns';
import { tmpdir } from 'node:os';
import { buildSandboxEnv } from '../mcp-core/sandbox-process';
import type { HostLookup } from './private-network';

type Addresses = ReadonlyArray<{ address: string }>;

/**
 * Threads of the helper's libuv pool. libuv lets getaddrinfo use at most half
 * of them, so 64 names that do not answer can wait at the same time.
 */
const HELPER_THREADS = 128;
/** Most names that wait for the helper. A lookup above this limit fails. */
const MAX_OUTSTANDING = 1_024;
/** The helper stops after this time without a lookup. */
const IDLE_STOP_MS = 60_000;
/** Starts that end before any answer, after which the helper pauses. */
const MAX_FAILED_STARTS = 3;
/** Time after the last failed start before the helper is tried again. */
const RETRY_AFTER_MS = 60_000;
/** A fallback lookup that waited longer than the caller's deadline is not run. */
const FALLBACK_MAX_WAIT_MS = 5_000;

/**
 * Variables that change how the system resolver (glibc getaddrinfo) answers.
 * No other variable of Ptah's environment reaches the helper.
 */
const RESOLVER_ENV_KEYS: readonly string[] = [
  'RES_OPTIONS',
  'LOCALDOMAIN',
  'HOSTALIASES',
];

/**
 * Environment of the helper: the sandbox environment (Node mode, and
 * SystemRoot on Windows), the size of its thread pool and the resolver
 * variables. Tokens and NODE_OPTIONS stay out.
 */
export function buildResolverHelperEnv(
  platform: NodeJS.Platform = process.platform,
  source: NodeJS.ProcessEnv = process.env,
): Record<string, string> {
  const env: Record<string, string> = {
    ...buildSandboxEnv(platform, source),
    UV_THREADPOOL_SIZE: String(HELPER_THREADS),
  };
  for (const key of RESOLVER_ENV_KEYS) {
    const value = source[key];
    if (typeof value === 'string' && value !== '') {
      env[key] = value;
    }
  }
  return env;
}

/** Source of the helper. It answers each `{ id, host }` message once. */
export const RESOLVER_HELPER_SOURCE = `
const dns = require('node:dns');
process.on('disconnect', () => process.exit(0));
const reply = (answer) => {
  if (!process.connected) {
    return;
  }
  try {
    process.send(answer, () => undefined);
  } catch {
    // The parent is gone; the disconnect handler ends this process.
  }
};
process.on('message', (message) => {
  if (!message || typeof message.id !== 'number' || typeof message.host !== 'string') {
    return;
  }
  const failed = (error) =>
    reply({ id: message.id, code: String((error && error.code) || 'EFAIL') });
  try {
    dns.lookup(message.host, { all: true }, (error, addresses) => {
      if (error) {
        failed(error);
        return;
      }
      reply({ id: message.id, addresses: addresses.map((entry) => entry.address) });
    });
  } catch (error) {
    failed(error);
  }
});
`;

export interface ResolverProcessOptions {
  /** Starts the helper. Specs replace it. */
  readonly spawnHelper?: () => ChildProcess;
  /** Used when the helper cannot start. */
  readonly fallback?: HostLookup;
  readonly idleStopMs?: number;
  /** Time after the last failed start before the helper is tried again. */
  readonly retryAfterMs?: number;
  readonly now?: () => number;
}

interface HelperAnswer {
  readonly id?: unknown;
  readonly code?: unknown;
  readonly addresses?: unknown;
}

/**
 * Start options of the helper. Its working folder is the temporary folder, as
 * for the sandbox, so it never holds a folder of the user open.
 */
export function buildResolverHelperSpawnOptions(): SpawnOptions {
  return {
    stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
    env: buildResolverHelperEnv(),
    cwd: tmpdir(),
    shell: false,
    windowsHide: true,
  };
}

function spawnResolverHelper(): ChildProcess {
  return spawn(
    process.execPath,
    ['--no-warnings', '-e', RESOLVER_HELPER_SOURCE],
    { ...buildResolverHelperSpawnOptions(), windowsHide: true },
  );
}

type ChannelHandle =
  { ref?: () => void; unref?: () => void } | null | undefined;

/** Keeps Ptah's event loop alive while the helper has open questions. */
function holdHelper(child: ChildProcess): void {
  child.ref();
  (child.channel as ChannelHandle)?.ref?.();
}

function releaseHelper(child: ChildProcess): void {
  child.unref();
  (child.channel as ChannelHandle)?.unref?.();
}

/**
 * A {@link HostLookup} that runs at most `maxConcurrent` lookups at the same
 * time and queues up to `maxQueued` more. A lookup that waited `maxWaitMs`
 * fails without a run. It keeps threads of Ptah's own pool free when the
 * helper process is not available.
 */
export function limitConcurrency(
  lookup: HostLookup,
  maxConcurrent: number,
  maxQueued: number,
  maxWaitMs = Number.POSITIVE_INFINITY,
  now: () => number = Date.now,
): HostLookup {
  let running = 0;
  const queue: Array<() => void> = [];
  return (host, options) =>
    new Promise<Addresses>((resolve, reject) => {
      const queuedAt = now();
      const start = (): void => {
        if (now() - queuedAt >= maxWaitMs) {
          reject(new Error('DNS lookup timed out'));
          queue.shift()?.();
          return;
        }
        running++;
        Promise.resolve()
          .then(() => lookup(host, options))
          .then(resolve, reject)
          .finally(() => {
            running--;
            queue.shift()?.();
          });
      };
      if (running < maxConcurrent) {
        start();
      } else if (queue.length < maxQueued) {
        queue.push(start);
      } else {
        reject(new Error('Too many DNS lookups are waiting.'));
      }
    });
}

/**
 * Creates a {@link HostLookup} that asks the helper process. One question per
 * name is open at a time: a caller for a name that is still open shares it.
 * An open question has no time limit here; the caller applies one.
 */
export function createResolverProcessLookup(
  options: ResolverProcessOptions = {},
): HostLookup {
  const spawnHelper = options.spawnHelper ?? spawnResolverHelper;
  const now = options.now ?? Date.now;
  const fallback =
    options.fallback ??
    limitConcurrency(
      (host, lookupOptions) => dnsPromises.lookup(host, lookupOptions),
      2,
      256,
      FALLBACK_MAX_WAIT_MS,
      now,
    );
  const idleStopMs = options.idleStopMs ?? IDLE_STOP_MS;
  const retryAfterMs = options.retryAfterMs ?? RETRY_AFTER_MS;
  const pending = new Map<
    number,
    {
      readonly child: ChildProcess;
      readonly host: string;
      readonly lookupOptions: { all: true };
      readonly resolve: (addresses: Addresses) => void;
      readonly reject: (error: Error) => void;
    }
  >();
  const outstanding = new Map<string, Promise<Addresses>>();
  let helper: ChildProcess | undefined;
  /** Helpers that gave at least one answer. */
  const answeredHelpers = new WeakSet<ChildProcess>();
  let failedStarts = 0;
  let startsPausedUntil = 0;
  let nextId = 0;
  let idleTimer: NodeJS.Timeout | undefined;

  const hasQuestions = (child: ChildProcess): boolean => {
    for (const waiter of pending.values()) {
      if (waiter.child === child) {
        return true;
      }
    }
    return false;
  };

  /** Lets Ptah's event loop end when the helper has no open question. */
  const releaseIfIdle = (child: ChildProcess): void => {
    if (!hasQuestions(child)) {
      releaseHelper(child);
    }
  };

  /** Fails the open questions of one helper only. */
  const rejectQuestionsOf = (child: ChildProcess, reason: string): void => {
    for (const [id, waiter] of pending) {
      if (waiter.child === child) {
        pending.delete(id);
        waiter.reject(new Error(reason));
      }
    }
    releaseHelper(child);
  };

  /** Asks the fallback the open questions of a helper that never answered. */
  const moveQuestionsToFallback = (child: ChildProcess): void => {
    for (const [id, waiter] of pending) {
      if (waiter.child === child) {
        pending.delete(id);
        fallback(waiter.host, waiter.lookupOptions).then(
          waiter.resolve,
          waiter.reject,
        );
      }
    }
  };

  const noteFailedStart = (): void => {
    failedStarts++;
    if (failedStarts >= MAX_FAILED_STARTS) {
      startsPausedUntil = now() + retryAfterMs;
    }
  };

  const scheduleIdleStop = (): void => {
    clearTimeout(idleTimer);
    if (pending.size > 0) {
      return;
    }
    idleTimer = setTimeout(() => {
      const child = helper;
      if (pending.size === 0 && child !== undefined) {
        // Forget it first: a lookup before its exit event starts a new helper.
        helper = undefined;
        child.kill();
      }
    }, idleStopMs);
    idleTimer.unref?.();
  };

  const onMessage = (child: ChildProcess, message: HelperAnswer): void => {
    if (typeof message?.id !== 'number') {
      return;
    }
    const waiter = pending.get(message.id);
    if (waiter === undefined || waiter.child !== child) {
      return;
    }
    pending.delete(message.id);
    answeredHelpers.add(child);
    if (child === helper) {
      failedStarts = 0;
    }
    if (Array.isArray(message.addresses)) {
      waiter.resolve(
        message.addresses
          .filter((address): address is string => typeof address === 'string')
          .map((address) => ({ address })),
      );
    } else {
      const code = typeof message.code === 'string' ? message.code : 'EFAIL';
      waiter.reject(
        Object.assign(new Error(`DNS lookup failed: ${code}`), { code }),
      );
    }
    releaseIfIdle(child);
    scheduleIdleStop();
  };

  const startHelper = (): ChildProcess | undefined => {
    if (helper?.connected) {
      return helper;
    }
    if (failedStarts >= MAX_FAILED_STARTS) {
      if (now() < startsPausedUntil) {
        return undefined;
      }
      failedStarts = 0; // the pause is over: try the helper again
    }
    let child: ChildProcess;
    try {
      child = spawnHelper();
    } catch {
      // degradation-audit: optional-capability - without the helper, lookups
      // run in Ptah's process with a small limit; results still fail closed.
      noteFailedStart();
      return undefined;
    }
    // A spawn that fails for lack of file handles (EMFILE, ENFILE) returns a
    // child without a channel. Its error event comes later.
    if (typeof child.send !== 'function') {
      child.once('error', () => undefined);
      noteFailedStart();
      return undefined;
    }
    helper = child;
    let closed = false;
    const stopped = (): void => {
      if (closed) {
        return;
      }
      closed = true;
      if (!answeredHelpers.has(child)) {
        // The helper did not start: its questions go to the fallback.
        moveQuestionsToFallback(child);
      }
      // Fail closed: a question without an answer blocks its request.
      rejectQuestionsOf(child, 'The DNS helper stopped.');
      try {
        child.kill();
      } catch {
        // degradation-audit: optional-capability - the helper is gone already.
      }
      if (helper !== child) {
        return; // stopped when idle, or replaced
      }
      helper = undefined;
      clearTimeout(idleTimer);
      if (!answeredHelpers.has(child)) {
        noteFailedStart();
      }
    };
    child.on('message', (message: HelperAnswer) => onMessage(child, message));
    child.once('exit', stopped);
    child.once('error', stopped);
    child.once('disconnect', stopped);
    releaseHelper(child);
    return child;
  };

  const ask = (
    child: ChildProcess,
    host: string,
    lookupOptions: { all: true },
  ): Promise<Addresses> =>
    new Promise<Addresses>((resolve, reject) => {
      const id = ++nextId;
      pending.set(id, { child, host, lookupOptions, resolve, reject });
      clearTimeout(idleTimer);
      holdHelper(child);
      const sendFailed = (error: unknown): void => {
        if (!pending.delete(id)) {
          return;
        }
        reject(error instanceof Error ? error : new Error(String(error)));
        releaseIfIdle(child);
        scheduleIdleStop();
      };
      try {
        child.send({ id, host }, (error) => {
          if (error) {
            sendFailed(error);
          }
        });
      } catch (error: unknown) {
        sendFailed(error);
      }
    });

  return (host, lookupOptions) => {
    const open = outstanding.get(host);
    if (open !== undefined) {
      return open;
    }
    if (outstanding.size >= MAX_OUTSTANDING) {
      return Promise.reject(new Error('Too many DNS lookups are waiting.'));
    }
    const child = startHelper();
    // Without a helper, the fallback answers in Ptah's process.
    const answer =
      child === undefined
        ? fallback(host, lookupOptions)
        : ask(child, host, lookupOptions);
    outstanding.set(host, answer);
    const forget = (): void => {
      if (outstanding.get(host) === answer) {
        outstanding.delete(host);
      }
    };
    answer.then(forget, forget);
    return answer;
  };
}

let sharedLookup: HostLookup | undefined;

/** The helper-process lookup that all browser sessions share. */
export const resolverProcessLookup: HostLookup = (host, options) => {
  sharedLookup ??= createResolverProcessLookup();
  return sharedLookup(host, options);
};
