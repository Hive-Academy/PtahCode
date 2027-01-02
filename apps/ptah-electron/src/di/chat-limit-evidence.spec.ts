import type { AcpPromptError } from '@ptah-extension/acp-runtime';
import type { CodexChatEventCallbacks } from '@ptah-extension/agent-sdk';
import {
  AUTH_PROVIDERS_TOKENS,
  quotaOwnerRefFromKey,
  unknownOwnerKey,
} from '@ptah-extension/auth-providers';
import {
  RECENT_FAILURE_RETRY_MS,
  type OwnerLimitEvidence,
  type QuotaOwnerRef,
} from '@ptah-extension/shared';
import { container } from 'tsyringe';
import {
  recordAntigravityPromptLimit,
  withCodexChatLimitEvidence,
  type CodexChatLimitEvidenceDeps,
} from './chat-limit-evidence';

const NOW = Date.UTC(2027, 0, 2, 12);
const CHATGPT = {
  normalizedHome: '/codex/a',
  providerId: 'openai-codex',
} as const;
const QUOTA: AcpPromptError = {
  code: -32603,
  message: 'Error 429 RESOURCE_EXHAUSTED: quota exceeded, reset after 2h0m0s.',
};

const owner = (providerId: string, material: string) =>
  quotaOwnerRefFromKey(unknownOwnerKey(providerId, material));

/** Keeps the newest mark per owner, like the ledger does. */
function setup() {
  const scope = container.createChildContainer();
  const marks = new Map<string, OwnerLimitEvidence>();
  const ledger = {
    recordOwnerEvidence: jest.fn(
      (ref: QuotaOwnerRef, evidence: OwnerLimitEvidence) =>
        void marks.set(ref.key, evidence),
    ),
    snapshotFor: jest.fn((key: string) => {
      const mark = marks.get(key);
      return mark && { windows: [], ownerEvidence: [mark] };
    }),
  };
  const owners = {
    ownerForCodexHome: jest.fn((home: string) => owner('openai-codex', home)),
    ownerForCodexApiHome: jest.fn((home: string) => owner('codex-api', home)),
    ownerForAntigravityAcpLaunch: jest.fn(() => owner('antigravity', 'store')),
  };
  scope.registerInstance(AUTH_PROVIDERS_TOKENS.PLAN_LIMIT_LEDGER, ledger);
  scope.registerInstance(AUTH_PROVIDERS_TOKENS.PROVIDER_OWNER_RESOLVER, owners);
  return { scope, marks, ledger, owners, logger: { error: jest.fn() } };
}

beforeEach(() => {
  jest.useFakeTimers({ now: NOW });
});
afterEach(() => {
  jest.useRealTimers();
});

describe('withCodexChatLimitEvidence', () => {
  function callbacks(
    h: ReturnType<typeof setup>,
    profile?: CodexChatLimitEvidenceDeps['profile'],
  ) {
    const result = jest.fn();
    const base = { result } as Partial<CodexChatEventCallbacks>;
    return {
      result,
      wrapped: withCodexChatLimitEvidence(base as CodexChatEventCallbacks, {
        container: h.scope,
        logger: h.logger,
        profile,
      }),
    };
  }
  const limited = (resetsAt?: number) => ({
    status: 'failed' as const,
    text: '',
    limitReached: {
      reachedType: 'usage_limit_exceeded',
      ...(resetsAt !== undefined && { resetsAt }),
    },
  });

  it('marks only the account home of the session, once for repeated errors', async () => {
    const h = setup();
    const { wrapped, result } = callbacks(h, {
      normalizedHome: '/codex/a',
      providerId: 'openai-codex',
    });
    await wrapped.result(limited(NOW + 60_000));
    await wrapped.result(limited(NOW + 60_000));

    expect(result).toHaveBeenCalledTimes(2);
    expect([...h.marks]).toEqual([
      [
        owner('openai-codex', '/codex/a').key,
        {
          observedAt: NOW,
          source: 'error-derived',
          resetsAt: NOW + 60_000,
          resetSource: 'error-derived',
        },
      ],
    ]);
  });

  it('files an API key chat under the API owner, not the subscription', async () => {
    const h = setup();
    const { wrapped } = callbacks(h, {
      normalizedHome: '/codex/a',
      providerId: 'codex-api',
    });
    await wrapped.result(limited(NOW + 60_000));
    expect([...h.marks.keys()]).toEqual([owner('codex-api', '/codex/a').key]);
  });

  it('bounds a limit without a reset and never shortens a known one', async () => {
    const h = setup();
    const { wrapped } = callbacks(h, CHATGPT);
    await wrapped.result(limited());
    const key = owner('openai-codex', '/codex/a').key;
    expect(h.marks.get(key)).toEqual({
      observedAt: NOW,
      source: 'error-derived',
      resetsAt: NOW + RECENT_FAILURE_RETRY_MS,
      resetSource: 'estimated',
    });

    await wrapped.result(limited(NOW + 86_400_000));
    await wrapped.result(limited());
    expect(h.marks.get(key)?.resetsAt).toBe(NOW + 86_400_000);
  });

  it('records nothing for other results or an unknown home', async () => {
    const h = setup();
    await callbacks(h, CHATGPT).wrapped.result({
      status: 'failed',
      text: '',
    });
    await callbacks(h).wrapped.result(limited());
    expect(h.ledger.recordOwnerEvidence).not.toHaveBeenCalled();
  });

  it('still settles the turn when the ledger fails', async () => {
    const h = setup();
    h.ledger.recordOwnerEvidence.mockImplementation(() => {
      throw new Error('ledger closed');
    });
    const { wrapped, result } = callbacks(h, CHATGPT);
    await wrapped.result(limited());
    expect(result).toHaveBeenCalledTimes(1);
    expect(h.logger.error).toHaveBeenCalledTimes(1);
  });
});

describe('recordAntigravityPromptLimit', () => {
  const session = {
    runId: 'chat-1',
    baseEnv: { HOME: '/home/u' },
    model: 'gemini-4-hydrogen',
  };

  it('marks the model pool of the launch owner', () => {
    const h = setup();
    recordAntigravityPromptLimit(h.scope, session, QUOTA);
    expect(h.owners.ownerForAntigravityAcpLaunch).toHaveBeenCalledWith(
      session.baseEnv,
      undefined,
      undefined,
      'chat-1',
    );
    expect([...h.marks]).toEqual([
      [
        owner('antigravity', 'store').key,
        {
          observedAt: NOW,
          source: 'error-derived',
          resetsAt: NOW + 7_200_000,
          resetSource: 'error-derived',
          modelScope: 'antigravity/gemini',
        },
      ],
    ]);
  });

  it('reads the quota wording from the error detail', () => {
    const h = setup();
    recordAntigravityPromptLimit(h.scope, session, {
      code: -32603,
      message: 'Internal error',
      data: { message: QUOTA.message },
    });
    expect(h.marks.size).toBe(1);
  });

  it.each([
    ['a Gemini API key chat', { credentialKind: 'api-key' as const }, QUOTA],
    ['an unknown model pool', { model: undefined }, QUOTA],
    ['another error', {}, { code: -32603, message: 'Connection lost' }],
  ])('records nothing for %s', (_name, overrides, error) => {
    const h = setup();
    recordAntigravityPromptLimit(h.scope, { ...session, ...overrides }, error);
    expect(h.ledger.recordOwnerEvidence).not.toHaveBeenCalled();
  });
});
