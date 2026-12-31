import 'reflect-metadata';
import type { Logger } from '@ptah-extension/vscode-core';
import type { IWorkspaceProvider } from '@ptah-extension/platform-core';
import type { IBackgroundTargetResolver } from '../auth/background-target-resolver.port';
import { BackgroundEligibilityService } from '../background-run/background-eligibility.service';
import { BackgroundModelRouter } from '../background-run/background-model-router';
import { BackgroundNativeRunnerRegistry } from '../background-run/background-native-runner-registry';
import { BackgroundRunError } from '../background-run/background-run.errors';
import type { BackgroundRunOwner } from '../background-run/background-run-owner';
import {
  toBackgroundRunResultTarget,
  type BackgroundRunRequest,
  type BackgroundRunResult,
  type BackgroundRunTarget,
} from '../background-run/background-run.types';
import { SdkInternalQueryCuratorLlm } from './sdk-internal-query.curator-llm';

const ROOT = '/workspaces/curated';
const PIN = 'antigravity-cli';
const FALLBACK = 'kimi-cli';
const TRANSCRIPT =
  'Release branches must pass integration tests before deployment.';
const DRAFT = {
  kind: 'fact' as const,
  content: TRANSCRIPT,
  subject: 'release-branch-policy',
  salienceHint: 0.7,
};

function nativeTarget(
  providerId: string,
  authSource: BackgroundRunTarget['authSource'],
): BackgroundRunTarget {
  return Object.freeze({
    runtime:
      providerId === 'openai-codex' ? 'codex-app-server' : 'provider-session',
    providerId,
    model: 'selected-model',
    modelSource: 'tier',
    authSource,
    scope: 'mainAgent',
  });
}

function harness({
  pin = PIN,
  available = true,
  fallbackFresh = true,
  fallbackAuthenticated = true,
}: {
  pin?: string;
  available?: boolean;
  fallbackFresh?: boolean;
  fallbackAuthenticated?: boolean;
} = {}) {
  const logger = {
    debug: jest.fn(),
    info: jest.fn(),
    warn: jest.fn(),
  } as unknown as Logger;
  const workspace = {
    getConfiguration: jest.fn((_section, key, fallback) =>
      key === 'memory.curatorProvider' ? pin : fallback,
    ),
    getWorkspaceRoot: jest.fn(() => '/workspaces/active'),
    updateConfiguration: jest.fn(),
  };
  const primary = nativeTarget(
    pin || PIN,
    pin ? 'pinned' : 'inherited-workspace',
  );
  const fallback = nativeTarget(FALLBACK, 'fallback-active');
  const resolver = {
    resolveTarget: jest.fn(async () => primary),
    resolveFallbackTarget: jest.fn(async () => fallback),
    resolveSetupTarget: jest.fn(),
    resolveWorkspaceTarget: jest.fn(),
    assertTargetDispatchable: jest.fn(),
  } satisfies IBackgroundTargetResolver;
  const registry = new BackgroundNativeRunnerRegistry(logger);
  const openJob = jest.spyOn(registry, 'openJob');
  const nativeRun = jest.fn(
    async (
      request: BackgroundRunRequest,
      target: BackgroundRunTarget,
      owner: BackgroundRunOwner,
    ): Promise<BackgroundRunResult> => ({
      text: JSON.stringify({
        memories: [
          request.prompt.includes('Existing:')
            ? { ...DRAFT, mergeTargetId: 'prior' }
            : DRAFT,
        ],
      }),
      jobId: owner.jobId,
      target: toBackgroundRunResultTarget(target),
      providerId: target.providerId,
      model: 'confirmed-model',
      modelConfirmation: 'base-only' as const,
      runtime: target.runtime,
      toolCalls: [],
    }),
  );
  if (available) {
    registry.register({
      kind:
        primary.runtime === 'codex-app-server'
          ? 'codex-app-server'
          : 'provider-session',
      availability: () => 'available',
      run: nativeRun,
      shutdown: jest.fn(),
    });
  }

  const readProviderFacts = jest.fn(
    async (ids: readonly string[]) =>
      new Map(
        ids.map((id) => [
          id,
          {
            connection: 'connected' as const,
            authenticated: id !== FALLBACK || fallbackAuthenticated,
            freshnessConfirmed: id !== FALLBACK || fallbackFresh,
            stale: false,
          },
        ]),
      ),
  );
  const eligibility = new BackgroundEligibilityService(
    registry,
    { readProviderFacts },
    { resolveInheritedTarget: jest.fn() },
  );
  const sdk = { run: jest.fn() };
  const router = new BackgroundModelRouter(
    registry,
    resolver,
    eligibility,
    sdk,
  );
  const adapter = new SdkInternalQueryCuratorLlm(
    logger,
    router,
    workspace as unknown as IWorkspaceProvider,
    resolver,
    eligibility,
  );
  return {
    adapter,
    fallback,
    logger,
    nativeRun,
    openJob,
    primary,
    readProviderFacts,
    resolver,
    sdk,
    workspace,
  };
}

describe('curator native background routing', () => {
  const pins = [PIN, FALLBACK, 'copilot-cli', 'openai-codex', ''];
  it.each(pins)(
    'dispatches extract and resolve with separate schemas (pin %s)',
    async (pin) => {
      const h = harness({ pin });
      const options = { workspaceRoot: ROOT };
      await expect(
        h.adapter.extract(TRANSCRIPT, undefined, options),
      ).resolves.toMatchObject({
        status: 'extracted',
        drafts: [DRAFT],
      });
      await expect(
        h.adapter.resolve(
          [DRAFT],
          [{ id: 'prior', subject: DRAFT.subject, content: DRAFT.content }],
          undefined,
          options,
        ),
      ).resolves.toMatchObject([{ ...DRAFT, mergeTargetId: 'prior' }]);

      expect(h.resolver.resolveTarget).toHaveBeenCalledWith(
        expect.objectContaining({
          providerId: pin,
          workspaceRoot: ROOT,
          model: '',
        }),
        expect.any(AbortSignal),
      );
      expect(h.workspace.getWorkspaceRoot).not.toHaveBeenCalled();
      expect(h.sdk.run).not.toHaveBeenCalled();

      const [[extract, extractTarget], [resolve, resolveTarget]] =
        h.nativeRun.mock.calls;
      expect(extractTarget).toBe(h.primary);
      expect(resolveTarget).toBe(h.primary);
      expect(extract).toMatchObject({
        role: 'memory-curator',
        cwd: ROOT,
        lane: 'memory-curator',
        toolPolicy: 'none',
        ptahMcp: 'off',
        maxCorrections: 0,
      });
      expect(resolve).toMatchObject({ toolPolicy: 'none', ptahMcp: 'off' });
      expect(extract).not.toHaveProperty('decode');
      expect(resolve).not.toHaveProperty('decode');
      expect(extract.outputSchema).toHaveProperty(
        'properties.memories.items.properties.kind',
      );
      expect(extract.outputSchema).not.toHaveProperty(
        'properties.memories.items.properties.mergeTargetId',
      );
      expect(resolve.outputSchema).toHaveProperty(
        'properties.memories.items.properties.mergeTargetId',
      );
      expect(resolve.outputSchema).not.toEqual(extract.outputSchema);
      for (const callKind of ['extract', 'resolve']) {
        expect(h.logger.debug).toHaveBeenCalledWith(
          '[memory-curator] background query completed',
          expect.objectContaining({
            callKind,
            target: h.primary,
            confirmedProvider: h.primary.providerId,
            confirmedModel: 'confirmed-model',
          }),
        );
      }
    },
  );

  it('validates parsed native extraction and resolution with literal braces in content', async () => {
    const h = harness();
    const draft = { ...DRAFT, content: 'The delimiter is }' };
    const resolved = { ...draft, mergeTargetId: 'prior' };
    const reply = h.nativeRun.getMockImplementation();
    if (!reply) throw new Error('Expected a native runner fixture');
    h.nativeRun
      .mockImplementationOnce(async (...args) => ({
        ...(await reply(...args)),
        text: JSON.stringify({ memories: [draft] }),
        json: { memories: [draft] },
      }))
      .mockImplementationOnce(async (...args) => ({
        ...(await reply(...args)),
        text: '',
        json: { memories: [resolved] },
      }));
    await expect(h.adapter.extract(TRANSCRIPT)).resolves.toMatchObject({
      status: 'extracted',
      drafts: [draft],
    });
    await expect(
      h.adapter.resolve(
        [draft],
        [{ id: 'prior', subject: draft.subject, content: draft.content }],
      ),
    ).resolves.toMatchObject([resolved]);
  });

  const invalid = { ...DRAFT, kind: 'unknown' };
  it.each([
    {
      memories: [invalid],
      expected: { status: 'no-output', usedTools: false, toolNames: [] },
    },
    { memories: [], expected: { status: 'extracted', drafts: [] } },
    {
      memories: [invalid, DRAFT],
      expected: { status: 'extracted', drafts: [DRAFT] },
    },
  ])(
    'validates a native extraction array with $memories.length items',
    async ({ memories, expected }) => {
      const h = harness();
      const reply = h.nativeRun.getMockImplementation();
      if (!reply) throw new Error('Expected a native runner fixture');
      h.nativeRun.mockImplementationOnce(async (...args) => ({
        ...(await reply(...args)),
        text: JSON.stringify({ memories }),
        json: { memories },
      }));
      await expect(h.adapter.extract(TRANSCRIPT)).resolves.toMatchObject(
        expected,
      );
    },
  );

  it('does not fall back to another provider after a pinned ambient provider changes', async () => {
    const h = harness({ pin: 'anthropic' });
    h.resolver.resolveTarget.mockResolvedValueOnce({
      ...h.primary,
      runtime: 'claude-sdk',
      auth: null,
    });
    h.sdk.run.mockRejectedValueOnce(
      new BackgroundRunError('auth', {
        code: 'active-provider-changed',
        providerId: 'anthropic',
      }),
    );
    await expect(h.adapter.extract(TRANSCRIPT)).resolves.toMatchObject({
      status: 'stalled',
      reasonKey: 'auth',
      providerId: 'anthropic',
    });
    expect(h.sdk.run).toHaveBeenCalledTimes(1);
    expect(h.resolver.resolveFallbackTarget).not.toHaveBeenCalled();
  });

  it('reports unsupported-on-host for an empty runtime registry', async () => {
    const h = harness({ available: false });
    await expect(h.adapter.extract(TRANSCRIPT)).resolves.toMatchObject({
      status: 'stalled',
      reason: 'provider-unsupported',
      reasonKey: 'unsupported-on-host',
      providerId: PIN,
    });
    expect(h.sdk.run).not.toHaveBeenCalled();
    expect(h.nativeRun).not.toHaveBeenCalled();
  });

  it('opens the fallback owner before resolving and dispatches its exact authenticated target', async () => {
    const h = harness();
    h.resolver.resolveTarget.mockRejectedValueOnce(
      new BackgroundRunError('auth', { providerId: PIN }),
    );
    h.resolver.resolveFallbackTarget.mockImplementationOnce(async () => {
      expect(h.openJob).toHaveBeenCalledTimes(2);
      expect(h.resolver.resolveFallbackTarget).toHaveBeenCalledWith(
        'memory-curator',
        ROOT,
        h.openJob.mock.results[1].value.signal,
      );
      return h.fallback;
    });

    await expect(
      h.adapter.extract(TRANSCRIPT, undefined, { workspaceRoot: ROOT }),
    ).resolves.toMatchObject({
      status: 'extracted',
      drafts: [DRAFT],
    });
    expect(h.nativeRun.mock.calls[0][1]).toBe(h.fallback);
    expect(h.readProviderFacts).toHaveBeenCalledWith(
      [FALLBACK],
      ROOT,
      h.openJob.mock.results[1].value.signal,
    );
    expect(h.logger.debug).toHaveBeenCalledWith(
      '[memory-curator] background query completed',
      expect.objectContaining({
        callKind: 'extract',
        originalPin: PIN,
        target: h.fallback,
        confirmedProvider: FALLBACK,
        confirmedModel: 'confirmed-model',
      }),
    );
    expect(h.workspace.updateConfiguration).not.toHaveBeenCalled();
  });

  it.each([
    ['checked-on-open', { fallbackFresh: false }],
    ['signed-out', { fallbackAuthenticated: false }],
    ['unavailable runtime', { available: false }],
  ])(
    'preserves the auth stall and original pin when fallback is %s',
    async (_name, config) => {
      const h = harness(config);
      h.resolver.resolveTarget.mockRejectedValueOnce(
        new BackgroundRunError('auth', { providerId: PIN }),
      );
      await expect(h.adapter.extract(TRANSCRIPT)).resolves.toMatchObject({
        status: 'stalled',
        reasonKey: 'auth',
        providerId: PIN,
      });
      expect(h.nativeRun).not.toHaveBeenCalled();
      expect(h.workspace.updateConfiguration).not.toHaveBeenCalled();
    },
  );

  // D-12: a native connection has one credential; a failed pin never bills its sibling.
  it.each([
    ['antigravity-cli', 'gemini-api'],
    ['gemini-api', 'antigravity-cli'],
    ['openai-codex', 'codex-api'],
    ['codex-api', 'openai-codex'],
  ])(
    'never falls back from pinned %s to its sibling %s',
    async (pin, sibling) => {
      const h = harness({ pin });
      h.resolver.resolveTarget.mockRejectedValueOnce(
        new BackgroundRunError('auth', { providerId: pin }),
      );
      h.resolver.resolveFallbackTarget.mockResolvedValueOnce(
        nativeTarget(sibling, 'fallback-active'),
      );
      await expect(
        h.adapter.extract(TRANSCRIPT, undefined, { workspaceRoot: ROOT }),
      ).resolves.toMatchObject({
        status: 'stalled',
        reasonKey: 'auth',
        providerId: pin,
      });
      expect(h.resolver.resolveFallbackTarget).toHaveBeenCalledTimes(1);
      expect(h.readProviderFacts).not.toHaveBeenCalledWith(
        [sibling],
        expect.anything(),
        expect.anything(),
      );
      expect(h.nativeRun).not.toHaveBeenCalled();
      expect(h.workspace.updateConfiguration).not.toHaveBeenCalled();
    },
  );

  it('still falls back from a native pin to an unrelated active provider', async () => {
    const h = harness({ pin: 'gemini-api' });
    h.resolver.resolveTarget.mockRejectedValueOnce(
      new BackgroundRunError('auth', { providerId: 'gemini-api' }),
    );
    await expect(
      h.adapter.extract(TRANSCRIPT, undefined, { workspaceRoot: ROOT }),
    ).resolves.toMatchObject({
      status: 'extracted',
      drafts: [DRAFT],
    });
    expect(h.nativeRun.mock.calls[0][1]).toBe(h.fallback);
  });

  it('preserves the original auth stall if the admitted fallback fails', async () => {
    const h = harness();
    h.resolver.resolveTarget.mockRejectedValueOnce(
      new BackgroundRunError('auth', { providerId: PIN }),
    );
    h.nativeRun.mockRejectedValueOnce(
      new BackgroundRunError('unreachable', { providerId: FALLBACK }),
    );
    await expect(h.adapter.extract(TRANSCRIPT)).resolves.toMatchObject({
      status: 'stalled',
      reasonKey: 'auth',
      providerId: PIN,
    });
    expect(h.nativeRun.mock.calls[0][1]).toBe(h.fallback);
    expect(h.workspace.updateConfiguration).not.toHaveBeenCalled();
  });

  it('does not resolve fallback after inherited auth failure', async () => {
    const h = harness({ pin: '' });
    h.nativeRun.mockRejectedValueOnce(
      new BackgroundRunError('auth', { providerId: PIN }),
    );
    await expect(h.adapter.extract(TRANSCRIPT)).resolves.toMatchObject({
      status: 'stalled',
      reasonKey: 'auth',
      providerId: PIN,
    });
    expect(h.resolver.resolveFallbackTarget).not.toHaveBeenCalled();
  });

  it.each(['resolution', 'run'])(
    'carries retryAfterMs and never falls back on quota during %s',
    async (phase) => {
      const h = harness();
      const error = new BackgroundRunError('quota', {
        providerId: PIN,
        retryAfterMs: 1000,
      });
      if (phase === 'resolution')
        h.resolver.assertTargetDispatchable.mockRejectedValueOnce(error);
      else h.nativeRun.mockRejectedValueOnce(error);
      await expect(h.adapter.extract(TRANSCRIPT)).resolves.toMatchObject({
        status: 'stalled',
        reason: 'provider-cooling-down',
        reasonKey: 'quota',
        providerId: PIN,
        retryAfterMs: 1000,
      });
      expect(h.resolver.resolveFallbackTarget).not.toHaveBeenCalled();
    },
  );

  it.each([
    ['not-installed', 'provider-unsupported'],
    ['unsupported-on-host', 'provider-unsupported'],
    ['deferred-provider', 'provider-unsupported'],
    ['role-exception', 'provider-unsupported'],
    ['phase-not-shipped', 'provider-unsupported'],
    ['model-unavailable', 'provider-unsupported'],
    ['timeout', 'provider-unreachable'],
    ['unreachable', 'provider-unreachable'],
  ] as const)(
    'maps %s to a stall with the original reason key',
    async (cause, reason) => {
      const h = harness();
      h.nativeRun.mockRejectedValueOnce(
        new BackgroundRunError(cause, { providerId: PIN }),
      );
      await expect(h.adapter.extract(TRANSCRIPT)).resolves.toMatchObject({
        status: 'stalled',
        reason,
        reasonKey: cause,
        providerId: PIN,
      });
      expect(h.resolver.resolveFallbackTarget).not.toHaveBeenCalled();
    },
  );

  it('maps typed bad-output to no-output', async () => {
    const h = harness();
    h.nativeRun.mockRejectedValueOnce(
      new BackgroundRunError('bad-output', { providerId: PIN }),
    );
    await expect(h.adapter.extract(TRANSCRIPT)).resolves.toEqual({
      status: 'no-output',
      usedTools: false,
      toolNames: [],
    });
  });

  it('keeps raw runtime errors out of curator results and logs', async () => {
    const h = harness();
    const detail = 'private upstream detail';
    h.nativeRun.mockRejectedValueOnce(new Error(detail));
    const result = await h.adapter.extract(TRANSCRIPT);
    expect(result).toMatchObject({
      status: 'stalled',
      reasonKey: 'unreachable',
    });
    expect(
      JSON.stringify([result, (h.logger.warn as jest.Mock).mock.calls]),
    ).not.toContain(detail);
  });

  it('uses the abort path when cancelled during fallback resolution', async () => {
    const h = harness();
    const controller = new AbortController();
    h.resolver.resolveTarget.mockRejectedValueOnce(
      new BackgroundRunError('auth', { providerId: PIN }),
    );
    h.resolver.resolveFallbackTarget.mockImplementationOnce(async () => {
      controller.abort();
      return h.fallback;
    });
    await expect(
      h.adapter.extract(TRANSCRIPT, controller.signal),
    ).rejects.toMatchObject({ name: 'AbortError' });
    expect(h.nativeRun).not.toHaveBeenCalled();
    expect(h.logger.warn).not.toHaveBeenCalled();
  });
});
