import 'reflect-metadata';
import { resolve } from 'node:path';
import { SessionId } from '@ptah-extension/shared';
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
  hostCapabilities: { nativeCodex: true, providerSessions: ['antigravity', 'grok'] },
};

describe('provider-session execution', () => {
  it.each([
    ['gemini-api', 'antigravity-cli'],
    ['antigravity-cli', 'gemini-api'],
  ])('preserves the stored %s id when the workspace switches to %s', (providerId, active) => {
    const request: ExecutionProfileRequest = {
      ...input,
      existingIdentity: {
        runtime: 'provider-session',
        version: 1,
        sessionId: SessionId.from('12345678-1234-4234-8234-123456789abc'),
        workspaceId: workspacePath,
        providerId,
        providerSession: { profile: 'antigravity' },
      },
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
  });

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
