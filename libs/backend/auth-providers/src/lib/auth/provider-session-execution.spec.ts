import 'reflect-metadata';
import { resolve } from 'node:path';
import { parseSessionRuntimeIdentity } from '@ptah-extension/shared/schemas';
import {
  resolveNativeSessionProvider,
  SessionId,
} from '@ptah-extension/shared';
import {
  providerSessionTargetOf,
  resolveProviderSessionExecution,
} from './provider-session-execution';
import type { ExecutionProfileRequest } from './workspace-provider-profile-resolver';

const workspacePath = resolve('/projects/session');
const input: ExecutionProfileRequest = {
  workspacePath,
  consumer: 'chat',
  requestedModel: 'gemini-test',
  hostCapabilities: {
    nativeCodex: true,
    providerSessions: ['antigravity', 'grok'],
  },
};

const binding = Object.freeze({
  runtime: 'provider-session',
  version: 1,
  sessionId: SessionId.from('12345678-1234-4234-8234-123456789abc'),
  workspaceId: workspacePath,
  providerId: 'antigravity-cli',
  providerSession: Object.freeze({ profile: 'antigravity' }),
} as const);

describe('provider-session execution', () => {
  it.each([
    ['antigravity-cli', 'cli-sign-in'],
    ['gemini-api', 'api-key'],
  ])(
    'records the credential kind on a new %s seed',
    (providerId, credentialKind) => {
      const { seed } = resolveProviderSessionExecution(
        input,
        { providerId, profile: 'antigravity' },
        () => null,
        () => providerId,
      );
      expect(seed.credentialKind).toBe(credentialKind);
      expect(seed.billingBasis).toBe(
        providerId === 'gemini-api' ? 'api-key' : undefined,
      );
    },
  );

  it('uses the projected identity twice without rewriting the original seed or binding', () => {
    const originalSeed = Object.freeze({
      providerId: binding.providerId,
      profile: binding.providerSession.profile,
      billingBasis: 'api-key',
    } as const);
    const before = JSON.stringify({ binding, originalSeed });
    for (const active of ['antigravity-cli', 'grok-cli']) {
      const restored = resolveNativeSessionProvider({
        identity: binding,
        originalSeed,
      });
      if (!restored.ok) throw new Error(restored.reason);
      const request = { ...input, existingIdentity: restored.identity };
      const current = jest.fn(() => active);
      const target = providerSessionTargetOf(request, current);
      if (!target) throw new Error('Expected a projected provider session');
      const { seed } = resolveProviderSessionExecution(
        request,
        target,
        () => null,
        current,
      );
      expect(seed.providerId).toBe('gemini-api');
      expect(seed.billingBasis).toBe('api-key');
      expect(seed.existingIdentity).toBe(restored.identity);
      expect(restored.writeBinding).toBe(binding);
      expect(current).not.toHaveBeenCalled();
      expect(JSON.stringify({ binding, originalSeed })).toBe(before);
    }
  });

  it('does not admit conflicting billing evidence', () => {
    const restored = resolveNativeSessionProvider({
      identity: binding,
      recordedBillingModes: ['subscription', 'api-key'],
    });
    expect(restored).toEqual({ ok: false, reason: 'contradictory-evidence' });
  });

  it.each([
    [{ ...binding, workspaceId: resolve('/other') }, 'workspaceId'],
    [
      {
        ...binding,
        providerSession: {
          ...binding.providerSession,
          normalizedHome: '/other',
        },
      },
      'normalizedHome',
    ],
    [
      { ...binding, runtime: 'claude-sdk', providerSession: undefined },
      'runtime',
    ],
  ] as const)(
    'refuses changed bindings before model lookup (%j)',
    (existingIdentity, field) => {
      const catalog = jest.fn();
      expect(() =>
        resolveProviderSessionExecution(
          { ...input, existingIdentity },
          { providerId: binding.providerId, profile: 'antigravity' },
          catalog,
          () => 'gemini-api',
        ),
      ).toThrow(`${field} changed`);
      expect(catalog).not.toHaveBeenCalled();
    },
  );

  it.each([
    ['gemini-api', 'antigravity-cli'],
    ['antigravity-cli', 'gemini-api'],
  ])(
    'preserves the stored %s id when the workspace switches to %s',
    (providerId, active) => {
      const request: ExecutionProfileRequest = {
        ...input,
        existingIdentity: { ...binding, providerId },
      };
      const current = () => active;
      const target = providerSessionTargetOf(request, current);
      if (!target) throw new Error('Expected a provider session');
      const catalog = jest.fn(() => [input.requestedModel]);
      const execute = (id: string) =>
        resolveProviderSessionExecution(
          request,
          { ...target, providerId: id },
          catalog,
          current,
        );
      const { seed } = execute(target.providerId);
      expect(catalog).toHaveBeenCalledWith(providerId);
      expect(seed).toMatchObject({
        providerId,
        profile: 'antigravity',
        model: input.requestedModel,
      });
      expect(seed.billingBasis).toBe(
        providerId === 'gemini-api' ? 'api-key' : undefined,
      );
      expect(() => execute(active)).toThrow(/providerId changed/);
    },
  );

  it('rejects an incompatible profile before model lookup', () => {
    const catalog = jest.fn();
    expect(() =>
      resolveProviderSessionExecution(
        input,
        { providerId: 'gemini-api', profile: 'grok' },
        catalog,
        () => 'gemini-api',
      ),
    ).toThrow(/profile changed/);
    expect(catalog).not.toHaveBeenCalled();
  });
});

it('requires Pi host admission and bypasses ACP catalog lookup', () => {
  const active = () => 'ptah-pi';
  const target = providerSessionTargetOf(input, active);
  expect(target).toEqual({ profile: 'pi', providerId: 'ptah-pi' });
  if (!target) throw new Error('missing Pi target');
  const catalog = jest.fn();
  expect(() =>
    resolveProviderSessionExecution(input, target, catalog, active),
  ).toThrow('Pi is not ready');
  const request = {
    ...input,
    hostCapabilities: { nativeCodex: false, providerSessions: ['pi'] as const },
  };
  expect(
    resolveProviderSessionExecution(request, target, catalog, active).seed
      .model,
  ).toBe(input.requestedModel);
  expect(
    resolveProviderSessionExecution(
      { ...request, requestedModelIsStored: true },
      target,
      catalog,
      active,
    ).seed.model,
  ).toBeUndefined();
  expect(catalog).not.toHaveBeenCalled();
});

it('parses only matching Pi provider and profile pairs', () => {
  const pi = {
    ...binding,
    providerId: 'ptah-pi',
    providerSession: { profile: 'pi' },
  };
  expect(parseSessionRuntimeIdentity(pi).ok).toBe(true);
  expect(
    parseSessionRuntimeIdentity({ ...pi, providerId: 'kimi-cli' }).ok,
  ).toBe(false);
  expect(
    parseSessionRuntimeIdentity({ ...pi, providerSession: { profile: 'kimi' } })
      .ok,
  ).toBe(false);
});
