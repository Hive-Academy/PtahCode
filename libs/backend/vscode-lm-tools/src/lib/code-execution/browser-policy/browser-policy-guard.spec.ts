import type { McpCallerBinding } from '@ptah-extension/platform-core';
import type { BrowserAuditEvent } from './browser-audit-log';
import type { BrowserPolicySnapshot } from './browser-policy.types';
import { BrowserPolicyEngine } from './browser-policy-engine';
import {
  BrowserPolicyGuard,
  type BrowserApprovalOutcome,
  type BrowserApprovalRequest,
  type BrowserAuthorizeRequest,
} from './browser-policy-guard';
import { policyFingerprint } from './browser-policy-settings';

const BASE: Record<string, unknown> = {
  'browser.realProfile.enabled': true,
  'browser.profiles': ['work', 'home'],
  'browser.profile.work.readOrigins': ['https://read.com'],
  'browser.profile.work.actOrigins': ['https://act.com', 'https://act2.com'],
  'browser.profile.work.evaluateOrigins': ['https://eval.com'],
  'browser.profile.home.actOrigins': ['https://act.com'],
  'browser.access.main.profile': 'work',
  'browser.access.main.maxCapability': 'act-evaluate',
  'browser.access.child.profile': 'work',
  'browser.access.unattended.profile': 'work',
};

const PERSON: McpCallerBinding = {
  kind: 'session',
  sessionId: 's1',
  capability: 'privileged',
  browserApproval: true,
};
const LANE: McpCallerBinding = {
  kind: 'agent',
  agentId: 'a1',
  sessionId: 's1',
  capability: 'privileged',
  browserApproval: true,
};
const CLICK = {
  tool: 'click',
  url: 'https://act.com/page?secret=1',
  detail: { selector: '#buy' },
} as const;

async function setup(
  changes: Record<string, unknown> = {},
  binding: McpCallerBinding | undefined = PERSON,
) {
  const settings = { ...BASE, ...changes };
  let stored: BrowserPolicySnapshot | undefined;
  const engine = new BrowserPolicyEngine({
    openSettings: () => (key) => settings[key],
    confirmationStore: {
      load: async () => stored,
      save: async (policy) => {
        stored = policy;
      },
    },
  });
  const confirm = async () => {
    const { file } = await engine.refresh();
    return engine.confirmCurrent(policyFingerprint(file));
  };
  await confirm();

  const caller: { binding: McpCallerBinding | undefined } = { binding };
  const audit = { append: jest.fn<void, [BrowserAuditEvent]>() };
  const approval = {
    prompt: jest.fn(
      async (
        _request: BrowserApprovalRequest,
      ): Promise<BrowserApprovalOutcome> => 'approved',
    ),
  };
  const logger = { warn: jest.fn() };
  const deps = {
    resolveBinding: () => caller.binding,
    isChildSession: (id: string) => id === 'child-1',
    engine,
    audit,
    logger,
  };
  return {
    settings,
    engine,
    confirm,
    caller,
    audit,
    approval,
    logger,
    guard: new BrowserPolicyGuard({ ...deps, approval }),
    guardWithoutPort: new BrowserPolicyGuard(deps),
  };
}

describe('BrowserPolicyGuard session kind', () => {
  it('derives the kind from the credential', async () => {
    const { guard } = await setup();
    const session = { kind: 'session', capability: 'privileged' } as const;
    expect(guard.sessionKindOf({ ...session, sessionId: 's1' })).toBe('main');
    expect(guard.sessionKindOf({ ...session, sessionId: 'child-1' })).toBe(
      'child',
    );
    expect(guard.sessionKindOf(session)).toBe('unattended');
    // A sender in a messaging app is not the person at this computer.
    expect(
      guard.sessionKindOf({
        ...session,
        sessionId: 'gw-42',
        browserApproval: true,
      }),
    ).toBe('unattended');
    expect(guard.sessionKindOf(undefined)).toBe('unattended');
    for (const kind of [
      'agent',
      'internal-query',
      'workspace',
      'home',
    ] as const) {
      expect(
        guard.sessionKindOf({
          kind,
          sessionId: 's1',
          capability: 'privileged',
        }),
      ).toBe('unattended');
    }
  });

  it('resolves the browser of the caller', async () => {
    const { guard } = await setup();
    await expect(guard.resolveSession()).resolves.toMatchObject({
      kind: 'main',
      access: { mode: 'profile', profileId: 'work' },
    });
  });
});

describe('BrowserPolicyGuard.authorize', () => {
  it('allows the sandbox without an audit line', async () => {
    const { guard, audit } = await setup({
      'browser.realProfile.enabled': false,
    });
    await expect(
      guard.authorize({ tool: 'evaluate', url: 'https://any.com/' }),
    ).resolves.toEqual({
      allowed: true,
      access: { mode: 'sandbox' },
      origin: 'https://any.com',
    });
    expect(audit.append).not.toHaveBeenCalled();
  });

  it('audits an allowed read before it returns', async () => {
    const { guard, audit, approval } = await setup();
    const result = await guard.authorize({
      tool: 'navigate',
      url: 'https://read.com/',
    });
    expect(result).toMatchObject({
      allowed: true,
      access: { mode: 'profile', profileId: 'work' },
      origin: 'https://read.com',
    });
    expect(audit.append).toHaveBeenCalledTimes(1);
    expect(audit.append.mock.calls[0][0]).toMatchObject({
      sessionId: 's1',
      sessionKind: 'main',
      credentialKind: 'session',
      profileId: 'work',
      decision: 'allowed',
      rule: 'read-origin-listed',
    });
    expect(approval.prompt).not.toHaveBeenCalled();
  });

  it('denies with the rule, a hint and an audit line', async () => {
    const { guard, audit } = await setup();
    const result = await guard.authorize({
      tool: 'navigate',
      url: 'https://other.com/',
    });
    expect(result).toEqual({
      allowed: false,
      rule: 'origin-not-listed',
      message: expect.stringMatching(
        /^Blocked by browser policy: origin-not-listed\. .+/,
      ),
    });
    expect(audit.append.mock.calls[0][0]).toMatchObject({
      decision: 'denied',
      rule: 'origin-not-listed',
    });
  });

  it('denies a sign-in page without a prompt', async () => {
    const { guard, approval } = await setup();
    await expect(
      guard.authorize({ tool: 'click', url: 'https://accounts.google.com/' }),
    ).resolves.toMatchObject({ rule: 'sign-in-or-account-security-url' });
    expect(approval.prompt).not.toHaveBeenCalled();
  });

  it.each(['click', 'navigate'] as const)(
    'denies %s when the audit line cannot be written',
    async (tool) => {
      const { guard, audit, logger } = await setup();
      audit.append.mockImplementation(() => {
        throw new Error('disk full');
      });
      await expect(
        guard.authorize({ tool, url: 'https://act.com/' }),
      ).resolves.toMatchObject({
        allowed: false,
        rule: 'audit-log-unavailable',
      });
      expect(logger.warn).toHaveBeenCalled();
    },
  );

  it('keeps the denial reason when the denial cannot be audited', async () => {
    const { guard, audit } = await setup();
    audit.append.mockImplementation(() => {
      throw new Error('disk full');
    });
    await expect(
      guard.authorize({ tool: 'navigate', url: 'https://other.com/' }),
    ).resolves.toMatchObject({ allowed: false, rule: 'origin-not-listed' });
  });

  it('denies when the check itself fails', async () => {
    const { engine, audit } = await setup();
    const guard = new BrowserPolicyGuard({
      resolveBinding: () => PERSON,
      isChildSession: () => {
        throw new Error('registry broken');
      },
      engine,
      audit,
    });
    await expect(guard.authorize(CLICK)).resolves.toMatchObject({
      allowed: false,
      rule: 'policy-check-failed',
    });
  });
});

describe('BrowserPolicyGuard approval', () => {
  it('keeps an unattended session read-only by default', async () => {
    for (const binding of [LANE, undefined]) {
      const { guard, caller, approval } = await setup();
      caller.binding = binding;
      await expect(
        guard.authorize({ tool: 'content', url: 'https://read.com/' }),
      ).resolves.toMatchObject({ allowed: true });
      await expect(guard.authorize(CLICK)).resolves.toMatchObject({
        rule: 'session-kind-max-capability',
      });
      await expect(
        guard.authorize({ tool: 'evaluate', url: 'https://eval.com/' }),
      ).resolves.toMatchObject({ rule: 'session-kind-max-capability' });
      expect(approval.prompt).not.toHaveBeenCalled();
    }
  });

  it('denies an unattended session that needs an approval and never prompts', async () => {
    const { guard, approval } = await setup(
      {
        'browser.access.unattended.maxCapability': 'act',
        'browser.approval.unattended.clickType': 'always',
      },
      LANE,
    );
    await expect(guard.authorize(CLICK)).resolves.toMatchObject({
      allowed: false,
      rule: 'approval-required-no-person',
    });
    expect(approval.prompt).not.toHaveBeenCalled();
  });

  it('denies a session without browserApproval or without a prompt port', async () => {
    const { guard, guardWithoutPort, caller, approval } = await setup();
    await expect(guardWithoutPort.authorize(CLICK)).resolves.toMatchObject({
      rule: 'approval-required-no-person',
    });
    caller.binding = { ...PERSON, browserApproval: undefined };
    await expect(guard.authorize(CLICK)).resolves.toMatchObject({
      rule: 'approval-required-no-person',
    });
    expect(approval.prompt).not.toHaveBeenCalled();
  });

  it('asks each time with always, and audits after the answer', async () => {
    const { guard, approval, audit } = await setup();
    approval.prompt.mockImplementation(async () => {
      expect(audit.append).not.toHaveBeenCalled();
      return 'approved';
    });
    await expect(guard.authorize(CLICK)).resolves.toMatchObject({
      allowed: true,
    });
    expect(approval.prompt).toHaveBeenCalledWith({
      sessionId: 's1',
      tool: 'click',
      origin: 'https://act.com',
      summary:
        'The agent of a main chat (session s1) asks to use your browser profile "work" once.\nClick "#buy" on https://act.com',
      signal: undefined,
    });
    expect(audit.append.mock.calls[0][0]).toMatchObject({
      decision: 'approved',
      rule: 'act-origin-listed',
    });
    audit.append.mockClear();
    await guard.authorize(CLICK);
    expect(approval.prompt).toHaveBeenCalledTimes(2);
  });

  it('shows the complete expression in the prompt', async () => {
    const { guard, approval } = await setup();
    const expression = 'z'.repeat(3000);
    await guard.authorize({
      tool: 'evaluate',
      url: 'https://eval.com/',
      detail: { expression },
    });
    expect(approval.prompt.mock.calls[0][0].summary).toContain(expression);
  });

  it('denies a rejected, unanswered or failed prompt', async () => {
    const { guard, approval, audit } = await setup();
    approval.prompt.mockResolvedValueOnce('rejected');
    await expect(guard.authorize(CLICK)).resolves.toMatchObject({
      rule: 'approval-rejected',
    });
    expect(audit.append.mock.calls[0][0].decision).toBe('rejected');
    approval.prompt.mockResolvedValueOnce('unavailable');
    await expect(guard.authorize(CLICK)).resolves.toMatchObject({
      rule: 'approval-unavailable',
    });
    approval.prompt.mockRejectedValueOnce(new Error('tab closed'));
    await expect(guard.authorize(CLICK)).resolves.toMatchObject({
      rule: 'approval-unavailable',
    });
  });

  it('denies a cancelled call, before and during the prompt', async () => {
    const { guard, approval } = await setup();
    await expect(
      guard.authorize({ ...CLICK, signal: AbortSignal.abort() }),
    ).resolves.toMatchObject({ rule: 'cancelled' });
    expect(approval.prompt).not.toHaveBeenCalled();
    const controller = new AbortController();
    approval.prompt.mockImplementation(async () => {
      controller.abort();
      return 'approved';
    });
    await expect(
      guard.authorize({ ...CLICK, signal: controller.signal }),
    ).resolves.toMatchObject({ rule: 'cancelled' });
  });

  it('remembers first-per-origin per session, profile and origin', async () => {
    const { guard, approval, caller, settings, confirm, audit } = await setup({
      'browser.approval.main.clickType': 'first-per-origin',
    });
    const prompts = async (url: string) => {
      approval.prompt.mockClear();
      await expect(guard.authorize({ ...CLICK, url })).resolves.toMatchObject({
        allowed: true,
      });
      return approval.prompt.mock.calls.length;
    };
    expect(await prompts('https://act.com/a')).toBe(1);
    expect(await prompts('https://act.com/b')).toBe(0);
    expect(audit.append.mock.lastCall?.[0]).toMatchObject({
      decision: 'allowed',
      rule: 'approved-before-for-origin',
    });
    expect(await prompts('https://act2.com/')).toBe(1);
    caller.binding = { ...PERSON, sessionId: 's2' };
    expect(await prompts('https://act.com/')).toBe(1);

    caller.binding = PERSON;
    settings['browser.access.main.profile'] = 'home';
    await confirm();
    expect(await prompts('https://act.com/')).toBe(1);
  });

  it('does not remember a rejection, and the kill switch clears approvals', async () => {
    const { guard, approval, settings, confirm } = await setup({
      'browser.approval.main.clickType': 'first-per-origin',
    });
    approval.prompt.mockResolvedValueOnce('rejected');
    await guard.authorize(CLICK);
    expect(approval.prompt.mock.calls[0][0].summary).toContain(
      'If you allow it, Ptah does not ask again in this session',
    );
    await guard.authorize(CLICK);
    expect(approval.prompt).toHaveBeenCalledTimes(2);

    settings['browser.realProfile.enabled'] = false;
    await guard.authorize(CLICK);
    settings['browser.realProfile.enabled'] = true;
    await confirm();
    await guard.authorize(CLICK);
    expect(approval.prompt).toHaveBeenCalledTimes(3);
  });

  it.each<[string, Record<string, unknown>, string]>([
    [
      'kill switch',
      { 'browser.realProfile.enabled': false },
      'policy-changed-during-approval',
    ],
    [
      'removed profile',
      { 'browser.access.main.profile': '' },
      'policy-changed-during-approval',
    ],
    [
      'removed origin',
      { 'browser.profile.work.actOrigins': [] },
      'origin-not-listed',
    ],
    [
      'lower capability',
      { 'browser.access.main.maxCapability': 'read' },
      'session-kind-max-capability',
    ],
  ])(
    'checks the policy again after an approval: %s',
    async (_name, change, rule) => {
      const { guard, approval, settings } = await setup();
      approval.prompt.mockImplementation(async () => {
        Object.assign(settings, change);
        return 'approved';
      });
      await expect(guard.authorize(CLICK)).resolves.toMatchObject({
        allowed: false,
        rule,
      });
    },
  );
});

describe('BrowserPolicyGuard.recordNavigation', () => {
  const navigation = {
    url: 'https://read.com/next',
    popup: true,
    profileId: 'work',
    caller: { binding: PERSON, kind: 'main' as const },
  };

  it('writes a line that names the session, and never throws', async () => {
    const { guard, audit, logger } = await setup();
    guard.recordNavigation(navigation);
    expect(audit.append).toHaveBeenCalledWith(
      expect.objectContaining({
        tool: 'navigation',
        decision: 'observed',
        profileId: 'work',
        sessionId: 's1',
        popup: true,
        url: 'https://read.com/next',
      }),
    );
    audit.append.mockImplementation(() => {
      throw new Error('disk full');
    });
    expect(() => guard.recordNavigation(navigation)).not.toThrow();
    expect(logger.warn).toHaveBeenCalled();
  });
});

describe('BrowserPolicyGuard.recordCredentialFieldRefused', () => {
  it('writes a denied line, and never throws', async () => {
    const { guard, audit, logger } = await setup();
    const refusal = {
      profileId: 'work',
      caller: { binding: PERSON, kind: 'main' as const },
    };
    guard.recordCredentialFieldRefused(refusal);
    expect(audit.append).toHaveBeenCalledWith(
      expect.objectContaining({
        tool: 'type',
        decision: 'denied',
        rule: 'credential-field',
        profileId: 'work',
        sessionId: 's1',
      }),
    );
    audit.append.mockImplementation(() => {
      throw new Error('disk full');
    });
    expect(() => guard.recordCredentialFieldRefused(refusal)).not.toThrow();
    expect(logger.warn).toHaveBeenCalled();
  });
});

describe('BrowserPolicyGuard.recheck', () => {
  const MAIN = { binding: PERSON, kind: 'main' as const };

  async function granted(
    changes: Record<string, unknown> = {},
    request: BrowserAuthorizeRequest = CLICK,
  ) {
    const context = await setup(changes);
    const grant = await context.guard.authorize(request);
    if (!grant.allowed || grant.access.mode !== 'profile') {
      throw new Error('expected a grant');
    }
    context.audit.append.mockClear();
    return {
      ...context,
      grant: {
        access: grant.access,
        origin: grant.origin,
        approvedUrl: grant.approvedUrl,
      },
    };
  }

  it('lets the action run while nothing changed', async () => {
    const { guard, grant } = await granted();
    expect(guard.recheck(CLICK, grant, MAIN)).toBeUndefined();
  });

  it.each([
    ['path', 'https://act.com/other'],
    ['query', 'https://act.com/page?secret=2'],
    ['fragment', 'https://act.com/page?secret=1#transfer'],
  ])(
    'ends an approval for one call when the %s changed',
    async (_name, url) => {
      const { guard, grant, audit } = await granted();
      expect(guard.recheck({ ...CLICK, url }, grant, MAIN)).toMatchObject({
        rule: 'page-changed-before-action',
      });
      expect(audit.append).toHaveBeenCalledTimes(1);
    },
  );

  it('ends an approval for a script in the same way', async () => {
    const script = {
      tool: 'evaluate',
      url: 'https://eval.com/read',
      detail: { expression: '1' },
    } as const;
    const { guard, grant } = await granted({}, script);
    expect(guard.recheck(script, grant, MAIN)).toBeUndefined();
    expect(
      guard.recheck({ ...script, url: 'https://eval.com/pay' }, grant, MAIN),
    ).toMatchObject({ rule: 'page-changed-before-action' });
  });

  it.each(['first-per-origin', 'never'])(
    'keeps the whole site for the "%s" approval that the user selected',
    async (clickType) => {
      const { guard, grant } = await granted({
        'browser.approval.main.clickType': clickType,
      });
      expect(grant.approvedUrl).toBeUndefined();
      expect(
        guard.recheck({ ...CLICK, url: 'https://act.com/other' }, grant, MAIN),
      ).toBeUndefined();
    },
  );

  it.each([
    [
      'another listed origin',
      'https://act2.com/',
      'page-changed-before-action',
    ],
    ['an origin that is not listed', 'https://evil.com/', 'origin-not-listed'],
    ['no page', undefined, 'no-current-origin'],
  ])('refuses %s and audits it', async (_name, url, rule) => {
    const { guard, grant, audit } = await granted();
    expect(guard.recheck({ ...CLICK, url }, grant, MAIN)).toMatchObject({
      allowed: false,
      rule,
    });
    expect(audit.append).toHaveBeenCalledWith(
      expect.objectContaining({ decision: 'denied', rule }),
    );
  });

  it('refuses after the kill switch and after a cancelled call', async () => {
    const { guard, grant, engine, settings } = await granted();
    const signal = AbortSignal.abort();
    expect(guard.recheck({ ...CLICK, signal }, grant, MAIN)).toMatchObject({
      rule: 'cancelled',
    });
    settings['browser.realProfile.enabled'] = false;
    await engine.refresh();
    expect(guard.recheck(CLICK, grant, MAIN)).toMatchObject({ allowed: false });
  });
});

describe('BrowserPolicyGuard failure paths', () => {
  it('always allows close, also for a cancelled call without an audit log', async () => {
    const { guard, audit, logger } = await setup();
    audit.append.mockImplementation(() => {
      throw new Error('disk full');
    });
    await expect(
      guard.authorize({
        tool: 'close',
        url: undefined,
        signal: AbortSignal.abort(),
      }),
    ).resolves.toMatchObject({ allowed: true });
    expect(logger.warn).toHaveBeenCalled();
  });

  it('refuses a real profile when nobody knows the kind of the session', async () => {
    const { engine, audit, approval } = await setup();
    const guard = new BrowserPolicyGuard({
      resolveBinding: () => PERSON,
      isChildSession: () => {
        throw new Error('no registry');
      },
      engine,
      audit,
      approval,
    });
    await expect(guard.resolveSession()).rejects.toThrow('no registry');
    await expect(guard.authorize(CLICK)).resolves.toMatchObject({
      allowed: false,
      rule: 'policy-check-failed',
    });
    expect(approval.prompt).not.toHaveBeenCalled();
  });
});
