import { DecisionGuard, DECISION_GUARD_BACKOFF_MS } from './decision-guard';
import type { DecisionGuardRequest } from './decision-guard';
import type { DecisionEndpoint } from './decision-model.target';
import type { DecisionModelSelection } from './decision-model.types';
import type { SystemOneFetch } from './system-one.client';
import { SYSTEM_ONE_LOAD_TIMEOUT_MS } from './system-one.residency';
import { PassThroughDecisionGuard } from './__fixtures__/pass-through-guard';

type Route =
  { readonly status: number; readonly body?: string } | 'transport' | 'timeout';

interface Call {
  readonly url: string;
  readonly method: string;
  readonly body: string | undefined;
}

const LOCAL = 'http://localhost:11434';
const REMOTE = 'http://192.168.1.20:11434';
const MODEL = 'nimble';
const GIB = 1024 * 1024 * 1024;
/** The measured incident: a 5.8 GB model with 1.9 GB free. */
const MODEL_SIZE = Math.round(5.8 * GIB);

const PS_LOADED = {
  status: 200,
  body: JSON.stringify({ models: [{ name: 'nimble:latest' }] }),
};
const PS_EMPTY = { status: 200, body: JSON.stringify({ models: [] }) };
const tags = (size?: number, name = 'nimble:latest'): Route => ({
  status: 200,
  body: JSON.stringify({
    models: [size === undefined ? { name } : { name, size }],
  }),
});

/** Fake fetch routed by path; records every call. Unknown paths reject. */
function fakeFetch(routes: Record<string, Route | (() => Route)>): {
  readonly fetch: SystemOneFetch;
  readonly calls: Call[];
} {
  const calls: Call[] = [];
  const fetch: SystemOneFetch = async (url, init) => {
    calls.push({ url, method: init?.method ?? 'GET', body: init?.body });
    const path = new URL(url).pathname;
    const entry = routes[path];
    const route = typeof entry === 'function' ? entry() : entry;
    if (route === undefined || route === 'transport') {
      throw new TypeError('fetch failed');
    }
    if (route === 'timeout') {
      throw new DOMException(
        'The operation was aborted due to timeout',
        'TimeoutError',
      );
    }
    const { status, body = '' } = route;
    return {
      ok: status >= 200 && status < 300,
      status,
      text: async () => body,
    };
  };
  return { fetch, calls };
}

function logger() {
  return {
    debug: jest.fn(),
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
  };
}

function endpoint(
  baseUrl: string,
  overrides: Partial<DecisionEndpoint> = {},
): DecisionEndpoint {
  return {
    baseUrl,
    model: MODEL,
    probe: 'daemon',
    locality: baseUrl === LOCAL ? 'local' : 'remote',
    timeoutMs: 3000,
    timeoutExplicit: false,
    ...overrides,
  };
}

const ollama: DecisionModelSelection = { kind: 'ollama', model: MODEL };
const custom = (baseUrl: string): DecisionModelSelection => ({
  kind: 'custom',
  baseUrl,
  model: MODEL,
});

function request(
  selection: DecisionModelSelection,
  target: DecisionEndpoint,
  coldMs: number | undefined = undefined,
): DecisionGuardRequest {
  return { selection, target, warmMs: 3000, coldMs };
}

function setup(
  routes: Record<string, Route | (() => Route)>,
  freeBytes: number | null = 16 * GIB,
) {
  const clock = { t: 1000 };
  const { fetch, calls } = fakeFetch(routes);
  const guard = new DecisionGuard(logger(), {
    fetch,
    now: () => clock.t,
    freeMemoryBytes: () => freeBytes,
  });
  const posts = () => calls.filter((c) => c.method !== 'GET');
  const pathsCalled = () => calls.map((c) => new URL(c.url).pathname);
  return { guard, calls, clock, posts, pathsCalled };
}

describe('DecisionGuard', () => {
  it('sends providers that load no Ollama model at once, without probing', async () => {
    const { guard, calls } = setup({});
    const decision = await guard.admit(
      request(
        { kind: 'jev', model: 'jev-1.13.0' },
        endpoint('https://api.typesafe.ai'),
      ),
    );
    expect(decision).toMatchObject({
      kind: 'send',
      budgetMs: 3000,
      ticket: { loads: false },
    });
    expect(calls).toHaveLength(0);
  });

  it('R26: local cold model with a short budget is skipped and sends zero POST requests', async () => {
    const { guard, posts, pathsCalled } = setup({
      '/api/ps': PS_EMPTY,
      '/api/tags': tags(MODEL_SIZE),
    });
    const decision = await guard.admit(request(ollama, endpoint(LOCAL)));
    expect(decision).toMatchObject({ kind: 'skip', cause: 'model-cold' });
    expect(posts()).toHaveLength(0);
    expect(pathsCalled()).not.toContain('/v1/systemone');
  });

  it('a resident model gets the warm budget and no load ticket', async () => {
    const { guard } = setup({ '/api/ps': PS_LOADED });
    const decision = await guard.admit(
      request(ollama, endpoint(LOCAL), SYSTEM_ONE_LOAD_TIMEOUT_MS),
    );
    expect(decision).toEqual({
      kind: 'send',
      ticket: { key: `${LOCAL}|nimble:latest`, loads: false },
      budgetMs: 3000,
    });
  });

  it.each([
    ['local, HTTP 500', LOCAL, { status: 500 } as Route],
    ['local, transport failure', LOCAL, 'transport' as Route],
    ['remote, timeout', REMOTE, 'timeout' as Route],
    [
      'remote, not a ps list',
      REMOTE,
      { status: 200, body: '{"x":1}' } as Route,
    ],
  ])(
    'R19/R26: resident === null (%s) forbids the POST',
    async (_name, base, ps) => {
      const { guard, posts } = setup({
        '/api/ps': ps,
        '/api/tags': tags(MODEL_SIZE),
      });
      const decision = await guard.admit(
        request(ollama, endpoint(base), SYSTEM_ONE_LOAD_TIMEOUT_MS),
      );
      expect(decision).toMatchObject({ kind: 'skip', cause: 'model-cold' });
      expect(posts()).toHaveLength(0);
    },
  );

  it('R20: local load is allowed when free memory covers ceil(size * 1.25)', async () => {
    const needed = Math.ceil(MODEL_SIZE * 1.25);
    const { guard } = setup(
      { '/api/ps': PS_EMPTY, '/api/tags': tags(MODEL_SIZE) },
      needed,
    );
    const decision = await guard.admit(
      request(ollama, endpoint(LOCAL), SYSTEM_ONE_LOAD_TIMEOUT_MS),
    );
    expect(decision).toMatchObject({
      kind: 'send',
      ticket: { loads: true },
      budgetMs: SYSTEM_ONE_LOAD_TIMEOUT_MS,
    });
  });

  it('R20: low local memory (the 5.8 GB / 1.9 GB incident) skips with low-memory', async () => {
    const { guard, posts } = setup(
      { '/api/ps': PS_EMPTY, '/api/tags': tags(MODEL_SIZE) },
      Math.round(1.9 * GIB),
    );
    const decision = await guard.admit(
      request(ollama, endpoint(LOCAL), SYSTEM_ONE_LOAD_TIMEOUT_MS),
    );
    expect(decision).toMatchObject({ kind: 'skip', cause: 'low-memory' });
    expect(posts()).toHaveLength(0);
  });

  it.each([
    ['free memory unknown', tags(MODEL_SIZE), null],
    ['size missing', tags(undefined), 16 * GIB],
    ['tags unreachable', 'transport' as Route, 16 * GIB],
    ['model not installed', tags(MODEL_SIZE, 'other:latest'), 16 * GIB],
  ])(
    'R20: missing memory evidence (%s) forbids a local load',
    async (_name, tagsRoute, free) => {
      const { guard } = setup(
        { '/api/ps': PS_EMPTY, '/api/tags': tagsRoute },
        free,
      );
      const decision = await guard.admit(
        request(ollama, endpoint(LOCAL), SYSTEM_ONE_LOAD_TIMEOUT_MS),
      );
      expect(decision).toMatchObject({ kind: 'skip', cause: 'low-memory' });
    },
  );

  it('R20: a throwing or non-finite free-memory seam counts as unknown', async () => {
    for (const read of [
      () => {
        throw new Error('no os');
      },
      () => Number.NaN,
    ]) {
      const { fetch } = fakeFetch({
        '/api/ps': PS_EMPTY,
        '/api/tags': tags(MODEL_SIZE),
      });
      const guard = new DecisionGuard(logger(), {
        fetch,
        now: () => 0,
        freeMemoryBytes: read,
      });
      const decision = await guard.admit(
        request(ollama, endpoint(LOCAL), SYSTEM_ONE_LOAD_TIMEOUT_MS),
      );
      expect(decision).toMatchObject({ kind: 'skip', cause: 'low-memory' });
    }
  });

  it('CE2-8: a loopback cloud-tagged target (locality remote) uses the local memory rule', async () => {
    const target = endpoint('http://127.0.0.1:11434', {
      model: 'gpt-oss:120b-cloud',
      locality: 'remote',
    });
    const { guard, pathsCalled } = setup(
      {
        '/api/ps': PS_EMPTY,
        '/api/tags': {
          status: 200,
          body: JSON.stringify({
            models: [{ name: 'gpt-oss:120b-cloud', size: MODEL_SIZE }],
          }),
        },
      },
      GIB,
    );
    const decision = await guard.admit(
      request(
        { kind: 'ollama', model: 'gpt-oss:120b-cloud' },
        target,
        SYSTEM_ONE_LOAD_TIMEOUT_MS,
      ),
    );
    expect(decision).toMatchObject({ kind: 'skip', cause: 'low-memory' });
    expect(pathsCalled()).toContain('/api/tags');
  });

  it('R26/R28: remote cold model with a short budget is skipped with zero POST requests', async () => {
    const { guard, posts } = setup({ '/api/ps': PS_EMPTY });
    const decision = await guard.admit(request(ollama, endpoint(REMOTE)));
    expect(decision).toMatchObject({ kind: 'skip', cause: 'model-cold' });
    expect(posts()).toHaveLength(0);
  });

  it('R20: a remote cold model with a load budget loads without a memory check', async () => {
    const { guard, pathsCalled } = setup({ '/api/ps': PS_EMPTY }, null);
    const decision = await guard.admit(
      request(ollama, endpoint(REMOTE), SYSTEM_ONE_LOAD_TIMEOUT_MS),
    );
    expect(decision).toMatchObject({ kind: 'send', ticket: { loads: true } });
    expect(pathsCalled()).not.toContain('/api/tags');
  });

  describe('custom target classification (R19, CE2-5)', () => {
    const base = 'https://gw.example.com/api';
    const target = endpoint(base, { probe: 'endpoint', apiKey: 'k' });

    it('HTTP 404 on /api/ps classifies non-Ollama; it sends after /v1/models answers', async () => {
      const { guard, pathsCalled, calls } = setup({
        '/api/api/ps': { status: 404 },
        '/api/v1/models': { status: 401 },
      });
      const first = await guard.admit(request(custom(base), target));
      expect(first).toMatchObject({
        kind: 'send',
        budgetMs: 3000,
        ticket: { loads: false },
      });
      expect(calls[0]?.url).toBe(`${base}/api/ps`);
      const second = await guard.admit(request(custom(base), target));
      expect(second.kind).toBe('send');
      // Sticky: the second admit probes reachability only.
      expect(pathsCalled()).toEqual([
        '/api/api/ps',
        '/api/v1/models',
        '/api/v1/models',
      ]);
      expect(await guard.probeStatus(custom(base), target)).toEqual({
        kind: 'reachable',
        target: 'non-ollama',
        backoffRemainingMs: null,
      });
    });

    it('a 2xx non-ps answer classifies non-Ollama', async () => {
      const { guard } = setup({
        '/api/api/ps': { status: 200, body: '<html>' },
        '/api/v1/models': { status: 200 },
      });
      expect((await guard.admit(request(custom(base), target))).kind).toBe(
        'send',
      );
    });

    it('non-Ollama with an unreachable /v1/models is skipped unreachable, never cold', async () => {
      const { guard } = setup({
        '/api/api/ps': { status: 404 },
        '/api/v1/models': 'transport',
      });
      expect(await guard.admit(request(custom(base), target))).toMatchObject({
        kind: 'skip',
        cause: 'unreachable',
      });
      expect(await guard.probeStatus(custom(base), target)).toMatchObject({
        kind: 'unreachable',
        target: 'non-ollama',
      });
    });

    it.each([
      ['timeout', 'timeout' as Route],
      ['transport failure', 'transport' as Route],
      ['HTTP 401', { status: 401 } as Route],
      ['HTTP 503', { status: 503 } as Route],
    ])('%s leaves the target unclassified and skips', async (_name, ps) => {
      let psRoute: Route = ps;
      const { guard, posts, clock } = setup({
        '/api/api/ps': () => psRoute,
        '/api/v1/models': { status: 200 },
      });
      expect(await guard.admit(request(custom(base), target))).toMatchObject({
        kind: 'skip',
        cause: 'unclassified',
      });
      expect(posts()).toHaveLength(0);
      expect(await guard.probeStatus(custom(base), target)).toMatchObject({
        kind: 'unknown',
        target: 'unclassified',
      });
      // Still unclassified: a later ps list classifies it as an Ollama daemon.
      psRoute = PS_LOADED;
      clock.t += 1;
      expect(await guard.admit(request(custom(base), target))).toMatchObject({
        kind: 'send',
        ticket: { loads: false },
      });
      expect(await guard.probeStatus(custom(base), target)).toMatchObject({
        kind: 'loaded',
        target: 'ollama-daemon',
      });
    });

    it('sends the bearer header only when a key is set', async () => {
      const seen: (Record<string, string> | undefined)[] = [];
      const fetch: SystemOneFetch = async (_url, init) => {
        seen.push(init?.headers);
        return { ok: false, status: 404, text: async () => '' };
      };
      const guard = new DecisionGuard(logger(), { fetch, now: () => 0 });
      await guard.admit(request(custom(base), target));
      await guard.admit(request(custom(LOCAL), endpoint(LOCAL)));
      expect(seen[0]).toEqual({ authorization: 'Bearer k' });
      expect(seen.at(-1)).toEqual({});
    });
  });

  describe('backoff (R27, R34)', () => {
    it('blocks a second load attempt inside 5 minutes and allows it after', async () => {
      const { guard, clock } = setup({
        '/api/ps': PS_EMPTY,
        '/api/tags': tags(MODEL_SIZE),
      });
      expect(await guard.admit(request(ollama, endpoint(LOCAL)))).toMatchObject(
        { cause: 'model-cold' },
      );
      clock.t += DECISION_GUARD_BACKOFF_MS - 1;
      expect(
        await guard.admit(
          request(ollama, endpoint(LOCAL), SYSTEM_ONE_LOAD_TIMEOUT_MS),
        ),
      ).toMatchObject({ kind: 'skip', cause: 'backoff' });
      clock.t += 1;
      expect(
        await guard.admit(
          request(ollama, endpoint(LOCAL), SYSTEM_ONE_LOAD_TIMEOUT_MS),
        ),
      ).toMatchObject({ kind: 'send', ticket: { loads: true } });
    });

    it('is shared by the normalised (baseUrl, model) key across selections and callers', async () => {
      const { guard } = setup({
        '/api/ps': PS_EMPTY,
        '/api/tags': tags(MODEL_SIZE),
      });
      await guard.admit(request(ollama, endpoint(LOCAL)));
      const other = await guard.admit(
        request(
          custom(`${LOCAL}/`),
          endpoint(`${LOCAL}/`, { model: 'nimble:latest' }),
          SYSTEM_ONE_LOAD_TIMEOUT_MS,
        ),
      );
      expect(other).toMatchObject({ kind: 'skip', cause: 'backoff' });
    });

    it('a failed or aborted load starts backoff; a failed warm request does not', async () => {
      const { guard, clock } = setup({
        '/api/ps': PS_EMPTY,
        '/api/tags': tags(MODEL_SIZE),
      });
      for (const outcome of ['failed', 'aborted'] as const) {
        const load = await guard.admit(
          request(ollama, endpoint(LOCAL), SYSTEM_ONE_LOAD_TIMEOUT_MS),
        );
        if (load.kind !== 'send') throw new Error('expected a load ticket');
        guard.settle(load.ticket, outcome);
        expect(
          await guard.admit(
            request(ollama, endpoint(LOCAL), SYSTEM_ONE_LOAD_TIMEOUT_MS),
          ),
        ).toMatchObject({
          cause: 'backoff',
        });
        clock.t += DECISION_GUARD_BACKOFF_MS;
      }
      guard.settle({ key: `${LOCAL}|nimble:latest`, loads: false }, 'failed');
      expect(
        (
          await guard.admit(
            request(ollama, endpoint(LOCAL), SYSTEM_ONE_LOAD_TIMEOUT_MS),
          )
        ).kind,
      ).toBe('send');
    });

    it('resets early on a positive residency probe or a successful request', async () => {
      let ps: Route = PS_EMPTY;
      const { guard, clock } = setup({
        '/api/ps': () => ps,
        '/api/tags': tags(MODEL_SIZE),
      });
      // Positive residency probe ends backoff.
      await guard.admit(request(ollama, endpoint(LOCAL)));
      ps = PS_LOADED;
      clock.t += 10;
      expect(await guard.admit(request(ollama, endpoint(LOCAL)))).toMatchObject(
        { kind: 'send' },
      );
      ps = PS_EMPTY;
      expect(
        await guard.admit(
          request(ollama, endpoint(LOCAL), SYSTEM_ONE_LOAD_TIMEOUT_MS),
        ),
      ).toMatchObject({ kind: 'send', ticket: { loads: true } });

      // Successful request ends backoff.
      const { guard: g2 } = setup({
        '/api/ps': PS_EMPTY,
        '/api/tags': tags(MODEL_SIZE),
      });
      await g2.admit(request(ollama, endpoint(LOCAL)));
      g2.settle({ key: `${LOCAL}|nimble:latest`, loads: false }, 'succeeded');
      expect(
        await g2.admit(
          request(ollama, endpoint(LOCAL), SYSTEM_ONE_LOAD_TIMEOUT_MS),
        ),
      ).toMatchObject({ kind: 'send', ticket: { loads: true } });
    });

    it('a later attempt after backoff must pass the guards again', async () => {
      const { guard, clock } = setup({
        '/api/ps': PS_EMPTY,
        '/api/tags': tags(MODEL_SIZE),
      });
      await guard.admit(request(ollama, endpoint(LOCAL)));
      clock.t += DECISION_GUARD_BACKOFF_MS;
      expect(await guard.admit(request(ollama, endpoint(LOCAL)))).toMatchObject(
        { cause: 'model-cold' },
      );
    });
  });

  it('CE2-9: two concurrent admits for a cold key receive at most one load ticket', async () => {
    const { guard } = setup({
      '/api/ps': PS_EMPTY,
      '/api/tags': tags(MODEL_SIZE),
    });
    const r = request(ollama, endpoint(LOCAL), SYSTEM_ONE_LOAD_TIMEOUT_MS);
    const decisions = await Promise.all([
      guard.admit(r),
      guard.admit(r),
      guard.admit(r),
    ]);
    const loads = decisions.filter((d) => d.kind === 'send' && d.ticket.loads);
    expect(loads).toHaveLength(1);
    expect(
      decisions
        .filter((d) => d.kind === 'skip')
        .every((d) => d.cause === 'model-cold'),
    ).toBe(true);
    // In-flight probes are coalesced per key; the reservation holds until settle.
    const ticket = loads[0];
    if (ticket?.kind !== 'send') throw new Error('expected a load ticket');
    expect(await guard.admit(r)).toMatchObject({
      cause: 'model-cold',
      detail: 'load in flight',
    });
    guard.settle(ticket.ticket, 'succeeded');
    expect(await guard.admit(r)).toMatchObject({
      kind: 'send',
      ticket: { loads: true },
    });
  });

  it('never throws: an internal failure is a logged skip', async () => {
    const { fetch } = fakeFetch({ '/api/ps': PS_EMPTY });
    const log = logger();
    const guard = new DecisionGuard(log, {
      fetch,
      now: () => {
        throw new Error('clock broke');
      },
    });
    const decision = await guard.admit(
      request(ollama, endpoint(LOCAL), SYSTEM_ONE_LOAD_TIMEOUT_MS),
    );
    expect(decision).toMatchObject({ kind: 'skip', cause: 'unclassified' });
    expect(log.warn).toHaveBeenCalled();
  });

  describe('probeStatus (GET only)', () => {
    it.each([
      ['loaded', LOCAL, PS_LOADED, tags(MODEL_SIZE), 16 * GIB, 'loaded'],
      ['cold local', LOCAL, PS_EMPTY, tags(MODEL_SIZE), 16 * GIB, 'cold'],
      ['cold remote', REMOTE, PS_EMPTY, 'transport' as Route, null, 'cold'],
      [
        'local memory too low',
        LOCAL,
        PS_EMPTY,
        tags(MODEL_SIZE),
        GIB,
        'cannot-load',
      ],
      [
        'model not installed',
        REMOTE,
        PS_EMPTY,
        tags(MODEL_SIZE, 'x:latest'),
        null,
        'cannot-load',
      ],
      [
        'probe failed',
        LOCAL,
        'transport' as Route,
        tags(MODEL_SIZE),
        16 * GIB,
        'unknown',
      ],
    ])('%s', async (_name, base, ps, tagsRoute, free, kind) => {
      const { guard, posts } = setup(
        { '/api/ps': ps, '/api/tags': tagsRoute },
        free,
      );
      const status = await guard.probeStatus(ollama, endpoint(base));
      expect(status).toEqual({
        kind,
        target: 'ollama-daemon',
        backoffRemainingMs: null,
      });
      expect(posts()).toHaveLength(0);
    });

    it('reports remaining backoff, never reserves a load, and clears backoff on resident', async () => {
      let ps: Route = PS_EMPTY;
      const { guard, clock, calls } = setup({
        '/api/ps': () => ps,
        '/api/tags': tags(MODEL_SIZE),
      });
      await guard.admit(request(ollama, endpoint(LOCAL)));
      clock.t += 1000;
      expect(await guard.probeStatus(ollama, endpoint(LOCAL))).toMatchObject({
        kind: 'cold',
        backoffRemainingMs: DECISION_GUARD_BACKOFF_MS - 1000,
      });
      ps = PS_LOADED;
      expect(await guard.probeStatus(ollama, endpoint(LOCAL))).toEqual({
        kind: 'loaded',
        target: 'ollama-daemon',
        backoffRemainingMs: null,
      });
      ps = PS_EMPTY;
      expect(
        await guard.admit(
          request(ollama, endpoint(LOCAL), SYSTEM_ONE_LOAD_TIMEOUT_MS),
        ),
      ).toMatchObject({ kind: 'send', ticket: { loads: true } });
      expect(
        calls.every((c) => c.method === 'GET' && c.body === undefined),
      ).toBe(true);
    });

    it('returns unknown/provider for selections the guard does not own', async () => {
      const { guard, calls } = setup({});
      expect(
        await guard.probeStatus({ kind: 'unset' }, endpoint(LOCAL)),
      ).toEqual({
        kind: 'unknown',
        target: 'provider',
        backoffRemainingMs: null,
      });
      expect(calls).toHaveLength(0);
    });
  });

  it('pass-through fixture guard always sends and records settlements', async () => {
    const guard = new PassThroughDecisionGuard();
    const decision = await guard.admit(request(ollama, endpoint(LOCAL)));
    expect(decision).toMatchObject({
      kind: 'send',
      budgetMs: 3000,
      ticket: { loads: false },
    });
    if (decision.kind !== 'send') throw new Error('expected send');
    guard.settle(decision.ticket, 'failed');
    expect(guard.settlements).toEqual([
      { ticket: decision.ticket, outcome: 'failed' },
    ]);
  });
});
