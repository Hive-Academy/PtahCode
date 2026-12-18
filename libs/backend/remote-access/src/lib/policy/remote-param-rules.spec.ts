import { MESSAGE_TYPES } from '@ptah-extension/shared';
import {
  agentSetConfigRule,
  normalizeRemotePromptAnswer,
  permissionResponseRule,
} from './remote-param-rules';

describe('agentSetConfigRule', () => {
  it('accepts allowed fields with valid values', () => {
    const params = {
      preferredAgentOrder: ['claude', 'codex'],
      maxConcurrentAgents: 2,
      workflowsDisabled: false,
      claudeModel: 'sonnet',
    };
    expect(agentSetConfigRule(params)).toEqual({ allow: true, params });
  });

  const invalidConfigs: unknown[] = [
    null,
    [],
    'invalid',
    { maxConcurrentAgents: 0 },
    { preferredAgentOrder: [1] },
    { codexSandboxMode: 'unknown' },
    { workflowsDisabled: 'false' },
    { constructor: true },
    { cursorApiKey: 'key' },
    { enabledClaudeBuiltinTools: [] },
    { enabledClaudeBuiltinSkills: [] },
    { disabledMcpNamespaces: [] },
    { codexAutoApprove: false },
    { mcpExternalCallerAccess: 'read-only' },
    { browserAllowLocalhost: false },
    { mcpPort: 1234 },
    { claudeModel: 'sonnet', permissionLevel: 'yolo' },
  ];

  it.each(invalidConfigs.map((params) => ({ params })))(
    'refuses malformed or restricted config $params',
    ({ params }) => {
      expect(agentSetConfigRule(params)).toEqual({
        allow: false,
        error: 'This action is unavailable remotely.',
      });
    },
  );
});

describe('permissionResponseRule', () => {
  it('downgrades a standing approval on a shallow copy', () => {
    const params = Object.freeze({
      requestId: 'agent:1.a_b-c',
      decision: 'always_allow',
      details: { reason: 'approved' },
    });
    const result = permissionResponseRule(params);
    expect(result).toEqual({
      allow: true,
      params: { ...params, decision: 'allow' },
    });
    if (result.allow) {
      expect(result.params).not.toBe(params);
      expect((result.params as { details: unknown }).details).toBe(params.details);
    }
    expect(params.decision).toBe('always_allow');
  });

  it.each(['allow', 'deny'])('copies a valid %s unchanged', (decision) => {
    const params = { requestId: 'x'.repeat(128), decision };
    const result = permissionResponseRule(params);
    expect(result).toEqual({ allow: true, params });
    if (result.allow) expect(result.params).not.toBe(params);
  });

  it.each([
    null,
    {},
    { requestId: '' },
    { requestId: 1 },
    { requestId: 'bad/id' },
    { requestId: 'a'.repeat(129) },
  ])('rejects unsafe or missing IDs in %j', (params) => {
    expect(permissionResponseRule(params)).toEqual({
      allow: false,
      error: 'Invalid request.',
    });
  });
});

describe('normalizeRemotePromptAnswer', () => {
  const sdk = MESSAGE_TYPES.SDK_PERMISSION_RESPONSE;

  it.each(['response', 'payload'])('rewrites the SDK answer in %s', (key) => {
    const answer = Object.freeze({ id: 'prompt-1', decision: 'always_allow' });
    const frame = Object.freeze({ [key]: answer });
    const normalized = normalizeRemotePromptAnswer(sdk, frame);
    expect(normalized).toEqual({ id: 'prompt-1', decision: 'allow' });
    expect(normalized).not.toBe(answer);
    expect(frame[key]).toBe(answer);
    expect(answer.decision).toBe('always_allow');
  });

  it('prefers response over payload and only copies on rewrite', () => {
    const response = { decision: 'deny' };
    const payload = { decision: 'always_allow' };
    expect(normalizeRemotePromptAnswer(sdk, { response, payload })).toBe(response);
    expect(normalizeRemotePromptAnswer(sdk, { response: null, payload })).toEqual({
      decision: 'allow',
    });
  });

  it('passes other frame types through by identity', () => {
    const frame = { payload: { requestId: 'agent-1', decision: 'allow' } };
    const type = MESSAGE_TYPES.AGENT_MONITOR_PERMISSION_RESPONSE;
    expect(normalizeRemotePromptAnswer(type, frame)).toBe(frame);
  });
});
