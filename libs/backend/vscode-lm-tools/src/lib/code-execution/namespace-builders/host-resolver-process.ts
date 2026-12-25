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

import { spawn, type ChildProcess } from 'node:child_process';
import { promises as dnsPromises } from 'node:dns';
import { buildSandboxEnv } from '../mcp-core/sandbox-process';
import type { HostLookup } from './private-network';

type Addresses = ReadonlyArray<{ address: string }>;

/** Threads of the helper's libuv pool: one name that does not answer holds one. */
const HELPER_THREADS = 64;
/** Most names that wait for the helper. A lookup above this limit fails. */
const MAX_OUTSTANDING = 1_024;
/** The helper stops after this time without a lookup. */
const IDLE_STOP_MS = 60_000;
/** Starts that end before any answer, after which the helper is not used. */
const MAX_FAILED_STARTS = 3;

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
process.on('message', (message) => {
  if (!message || typeof message.id !== 'number' || typeof message.host !== 'string') {
    return;
  }
  dns.lookup(message.host, { all: true }, (error, addresses) => {
    if (!process.connected) {
      return;
    }
    process.send(
      error
        ? { id: message.id, code: String(error.code || 'EFAIL') }
        : { id: message.id, addresses: addresses.map((entry) => entry.address) },
    );
  });
});
`;

export interface ResolverProcessOptions {
  /** Starts the helper. Specs replace it. */
  readonly spawnHelper?: () => ChildProcess;
  /** Used when the helper cannot start. */
  readonly fallback?: HostLookup;
  readonly idleStopMs?: number;
}

interface HelperAnswer {
  readonly id?: unknown;
  readonly code?: unknown;
  readonly addresses?: unknown;
}

function spawnResolverHelper(): ChildProcess {
  return spawn(
    process.execPath,
    ['--no-warnings', '-e', RESOLVER_HELPER_SOURCE],
    {
      stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
      env: buildResolverHelperEnv(),
      windowsHide: true,
    },
  );
}

/**
 * A {@link HostLookup} that runs at most `maxConcurrent` lookups at the same
 * time and queues up to `maxQueued` more. It keeps threads of Ptah's own pool
 * free when the helper process is not available.
 */
export function limitConcurrency(
  lookup: HostLookup,
  maxConcurrent: number,
  maxQueued: number,
): HostLookup {
  let running = 0;
  const queue: Array<() => void> = [];
  return (host, options) =>
    new Promise<Addresses>((resolve, reject) => {
      const start = (): void => {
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
  const fallback =
    options.fallback ??
    limitConcurrency(
      (host, lookupOptions) => dnsPromises.lookup(host, lookupOptions),
      2,
      256,
    );
  const idleStopMs = options.idleStopMs ?? IDLE_STOP_MS;
  const pending = new Map<
    number,
    {
      readonly child: ChildProcess;
      readonly resolve: (addresses: Addresses) => void;
      readonly reject: (error: Error) => void;
    }
  >();
  const outstanding = new Map<string, Promise<Addresses>>();
  let helper: ChildProcess | undefined;
  let answered = false;
  let failedStarts = 0;
  let nextId = 0;
  let idleTimer: NodeJS.Timeout | undefined;

  /** Fails the open questions of one helper only. */
  const rejectQuestionsOf = (child: ChildProcess, reason: string): void => {
    for (const [id, waiter] of pending) {
      if (waiter.child === child) {
        pending.delete(id);
        waiter.reject(new Error(reason));
      }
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

  const onMessage = (message: HelperAnswer): void => {
    if (typeof message?.id !== 'number') {
      return;
    }
    const waiter = pending.get(message.id);
    if (waiter === undefined) {
      return;
    }
    pending.delete(message.id);
    if (waiter.child === helper) {
      answered = true;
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
    scheduleIdleStop();
  };

  const startHelper = (): ChildProcess | undefined => {
    if (helper?.connected) {
      return helper;
    }
    if (failedStarts >= MAX_FAILED_STARTS) {
      return undefined;
    }
    let child: ChildProcess;
    try {
      child = spawnHelper();
    } catch {
      failedStarts++;
      return undefined;
    }
    helper = child;
    answered = false;
    const stopped = (): void => {
      // Fail closed: a question without an answer blocks its request.
      rejectQuestionsOf(child, 'The DNS helper stopped.');
      if (helper !== child) {
        return; // stopped when idle, or replaced
      }
      helper = undefined;
      if (!answered) {
        failedStarts++;
      }
    };
    child.on('message', onMessage);
    child.once('exit', stopped);
    child.once('error', stopped);
    child.unref();
    (child.channel as { unref?: () => void } | null | undefined)?.unref?.();
    return child;
  };

  const ask = (child: ChildProcess, host: string): Promise<Addresses> =>
    new Promise<Addresses>((resolve, reject) => {
      const id = ++nextId;
      pending.set(id, { child, resolve, reject });
      clearTimeout(idleTimer);
      try {
        child.send({ id, host }, (error) => {
          if (error && pending.delete(id)) {
            reject(error);
          }
        });
      } catch (error: unknown) {
        pending.delete(id);
        reject(error instanceof Error ? error : new Error(String(error)));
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
    if (child === undefined) {
      // degradation-audit: optional-capability - without the helper, lookups
      // run in Ptah's process with a small limit; results still fail closed.
      return fallback(host, lookupOptions);
    }
    const answer = ask(child, host);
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
