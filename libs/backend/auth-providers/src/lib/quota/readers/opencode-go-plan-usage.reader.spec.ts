import {
  createOpenCodeGoPlanUsageReader,
  OPENCODE_GO_USAGE_URL,
} from './opencode-go-plan-usage.reader';
import type { PlanOwnerTarget } from './plan-usage-reader.types';
import type { PlanSecret } from '../plan-credential.source';

const target = {
  providerId: 'opencode-go',
  ownerRef: { key: 'go', identityKind: 'credential' },
} as PlanOwnerTarget;
const request = {
  target,
  refresh: true,
  credential: { reveal: () => 'secret' } as PlanSecret,
};
const payload = {
  usage: {
    rolling: { percent: 20, resetsAt: '2030-01-01T00:00:00Z' },
    weekly: { percent: 40, resetsAt: '2030-01-02T00:00:00Z' },
    monthly: { percent: 60, resetsAt: '2030-01-03T00:00:00Z' },
  },
};

describe('OpenCode Go plan reader', () => {
  it.each([
    [
      {
        type: 'error',
        error: { type: 'EntitlementError', message: 'Go unavailable' },
      },
      'no-usage-source',
    ],
    [{ type: 'error', error: { type: 'OtherError' } }, 'no-usage-source'],
  ])('preserves the 403 status mapping for %j', async (body, status) => {
    const reader = createOpenCodeGoPlanUsageReader(
      () => 1,
      jest.fn(async () => new Response(JSON.stringify(body), { status: 403 })),
    );
    const result = await reader(request);
    expect(result.status).toBe(status);
    expect(result.windows).toEqual([]);
  });
  it('sends the stored key as the Bearer token to the inference usage endpoint', async () => {
    const fetcher = jest.fn(
      async (_url: RequestInfo | URL, _init?: RequestInit) =>
        new Response(JSON.stringify(payload)),
    );
    const result = await createOpenCodeGoPlanUsageReader(
      () => 1,
      fetcher,
    )(request);
    expect(result.status).toBe('available');
    expect(fetcher.mock.calls[0][0]).toBe(
      'https://opencode.ai/inference/go/v1/usage',
    );
    expect(OPENCODE_GO_USAGE_URL).toBe(
      'https://opencode.ai/inference/go/v1/usage',
    );
    expect(fetcher.mock.calls[0][1]).toMatchObject({
      headers: { Authorization: 'Bearer secret' },
    });
  });
  it('maps the three subscription windows', async () => {
    const fetcher = jest.fn(async () => new Response(JSON.stringify(payload)));
    const result = await createOpenCodeGoPlanUsageReader(
      () => 1,
      fetcher,
    )(request);
    expect(result.windows.map((window) => [window.kind, window.used])).toEqual([
      ['five_hour', { kind: 'percent', percent: 20 }],
      ['weekly', { kind: 'percent', percent: 40 }],
      ['monthly', { kind: 'percent', percent: 60 }],
    ]);
    expect(fetcher.mock.calls).toHaveLength(1);
    expect(JSON.stringify(result)).not.toContain('secret');
  });
  it('does not reuse an OpenCode CLI-store credential: no request for cli-store owners', async () => {
    const fetcher = jest.fn();
    const result = await createOpenCodeGoPlanUsageReader(
      () => 1,
      fetcher,
    )({
      ...request,
      target: {
        ...target,
        ownerRef: { ...target.ownerRef, identityKind: 'cli-store' },
      },
    });
    expect(result.status).toBe('no-usage-source');
    expect(fetcher).not.toHaveBeenCalled();
  });
  it('returns no plan on HTTP 403 with a stored credential', async () => {
    const forbidden = createOpenCodeGoPlanUsageReader(
      () => 1,
      jest.fn(async () => new Response('', { status: 403 })),
    );
    expect((await forbidden(request)).status).toBe('no-usage-source');
  });
  it('reports a blank stored credential as unsupported-config without a request', async () => {
    const fetcher = jest.fn();
    const result = await createOpenCodeGoPlanUsageReader(
      () => 1,
      fetcher,
    )({ ...request, credential: { reveal: () => '   ' } as PlanSecret });
    expect(result.status).toBe('unsupported-config');
    expect(fetcher).not.toHaveBeenCalled();
  });
  it('maps HTTP 401 to a sign-in-again state', async () => {
    const rejected = createOpenCodeGoPlanUsageReader(
      () => 1,
      jest.fn(async () => new Response('', { status: 401 })),
    );
    expect((await rejected(request)).status).toBe('unsupported-auth');
  });
  it('rejects malformed responses and times out', async () => {
    const malformed = createOpenCodeGoPlanUsageReader(
      () => 1,
      jest.fn(async () => new Response('{}')),
    );
    expect((await malformed(request)).status).toBe('service-unavailable');
    jest.useFakeTimers();
    try {
      const fetcher = jest.fn(
        (_url: string, init?: RequestInit) =>
          new Promise<Response>((_, reject) =>
            init?.signal?.addEventListener('abort', () =>
              reject(new Error('aborted')),
            ),
          ),
      );
      const pending = createOpenCodeGoPlanUsageReader(
        () => 1,
        fetcher as typeof fetch,
      )(request);
      await jest.advanceTimersByTimeAsync(5_000);
      expect((await pending).status).toBe('service-unavailable');
    } finally {
      jest.useRealTimers();
    }
  });
});
