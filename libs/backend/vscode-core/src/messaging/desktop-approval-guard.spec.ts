import { MESSAGE_TYPES, RPC_METHOD_NAMES } from '@ptah-extension/shared';
import {
  DESKTOP_APPROVAL_GUARD_SITES,
  DESKTOP_GRANT_APPROVAL_METHODS,
  DesktopApprovalGuard,
  NON_APPROVAL_METHOD_NAMES,
  PENDING_APPROVAL_METHOD_NAMES,
} from './desktop-approval-guard';

const GRANT_TEXT =
  'An agent controls the desktop, so Ptah refused this. Ask again after Stop.';
const RESTART_TEXT =
  'Desktop control did not stop cleanly. Restart Ptah to answer approvals.';

const APPROVAL_NAME =
  /accept|approve|approval|confirm|consent|permission|answer|respond|install|apply|pair/i;

function classes(name: string): number {
  return [
    DESKTOP_GRANT_APPROVAL_METHODS,
    PENDING_APPROVAL_METHOD_NAMES,
    NON_APPROVAL_METHOD_NAMES,
  ].filter((list) => Object.hasOwn(list, name)).length;
}

function activeGuard(): DesktopApprovalGuard {
  const guard = new DesktopApprovalGuard();
  guard.bindGrantActivity(() => true);
  return guard;
}

describe('desktop approval guard registry', () => {
  it('has each RPC method and message type with an approval name in exactly one list', () => {
    const names = [
      ...RPC_METHOD_NAMES,
      ...Object.values<string>(MESSAGE_TYPES),
    ].filter((name) => APPROVAL_NAME.test(name));

    expect(names.length).toBeGreaterThan(40);
    expect([...new Set(names)].filter((name) => classes(name) !== 1)).toEqual(
      [],
    );
  });

  it('has no name in two lists and a reason for each non-approval', () => {
    const all = [
      ...Object.keys(DESKTOP_GRANT_APPROVAL_METHODS),
      ...Object.keys(PENDING_APPROVAL_METHOD_NAMES),
      ...Object.keys(NON_APPROVAL_METHOD_NAMES),
    ];
    expect(new Set(all).size).toBe(all.length);
    for (const reason of Object.values(NON_APPROVAL_METHOD_NAMES)) {
      expect(reason.trim().length).toBeGreaterThan(5);
    }
  });

  it('keeps the names of the drafts features and of the desktop consent', () => {
    expect(Object.keys(PENDING_APPROVAL_METHOD_NAMES).sort()).toEqual([
      'bots:draft-accept',
      'bots:draft-enable',
      'desktopControl:grant',
      'desktopControl:setEnabled',
      'harness:skill-draft-accept',
    ]);
    for (const name of [
      'bots:draft-get',
      'bots:draft-check-name',
      'bots:draft-reject',
      'bots:draft-renew',
    ]) {
      expect(NON_APPROVAL_METHOD_NAMES[name]).toBeDefined();
    }
  });
});

describe('DesktopApprovalGuard', () => {
  it('refuses each listed and each pending name while a grant is active', () => {
    const guard = activeGuard();
    for (const name of [
      ...Object.keys(DESKTOP_GRANT_APPROVAL_METHODS),
      ...Object.keys(PENDING_APPROVAL_METHOD_NAMES),
    ]) {
      expect(() => guard.assert(name)).toThrow(
        expect.objectContaining({ errorCode: 'DESKTOP_GRANT_ACTIVE' }),
      );
    }
  });

  it('never refuses stop, the state read or a handoff answer', () => {
    const guard = activeGuard();
    for (const name of Object.keys(NON_APPROVAL_METHOD_NAMES)) {
      expect(() => guard.assert(name)).not.toThrow();
    }
  });

  it.each(['bots:set-enabled', 'desktopControl:setEnabled'])(
    'refuses %s only when the parameter turns it on',
    (method) => {
      const guard = activeGuard();
      expect(() => guard.assert(method, { enabled: false })).not.toThrow();
      for (const params of [
        { enabled: true },
        {},
        undefined,
        { enabled: 'false' },
        { enabled: 0 },
      ]) {
        expect(() => guard.assert(method, params)).toThrow();
      }
    },
  );

  it('allows each name when no grant is active', () => {
    const guard = new DesktopApprovalGuard();
    expect(() => guard.assert('settings:set')).not.toThrow();
    guard.bindGrantActivity(() => false);
    expect(() => guard.assert('settings:set')).not.toThrow();
  });

  it('refuses when the grant state cannot be read', () => {
    const guard = new DesktopApprovalGuard();
    guard.bindGrantActivity(() => {
      throw new Error('state');
    });
    expect(() => guard.assert('settings:set')).toThrow();
  });

  it.each(DESKTOP_APPROVAL_GUARD_SITES)(
    'is not ready while the %s site is missing',
    (missing) => {
      const guard = activeGuard();
      for (const site of DESKTOP_APPROVAL_GUARD_SITES) {
        if (site !== missing) guard.registerSite(site);
      }
      expect(guard.isReady()).toBe(false);
      guard.registerSite(missing);
      expect(guard.isReady()).toBe(true);
    },
  );

  it('is not ready without a bound grant state', () => {
    const guard = new DesktopApprovalGuard();
    for (const site of DESKTOP_APPROVAL_GUARD_SITES) guard.registerSite(site);
    expect(guard.isReady()).toBe(false);
    const release = guard.bindGrantActivity(() => false);
    expect(guard.isReady()).toBe(true);
    release();
    expect(guard.isReady()).toBe(false);
  });

  it('names the waiting approval and refuses also when a listener throws', () => {
    const guard = activeGuard();
    const kinds: string[] = [];
    guard.onRefused(() => {
      throw new Error('listener');
    });
    guard.onRefused((kind) => kinds.push(kind));
    expect(() => guard.assert('ask-user-question:response')).toThrow();
    expect(() => guard.assert('bots:draft-accept')).toThrow();
    expect(kinds).toEqual(['question', 'bot-draft']);
  });

  it.each([
    MESSAGE_TYPES.SDK_PERMISSION_RESPONSE,
    MESSAGE_TYPES.MCP_PERMISSION_RESPONSE,
    MESSAGE_TYPES.AGENT_MONITOR_PERMISSION_RESPONSE,
    'agent:permissionResponse',
    'machines:permission.respond',
  ])(
    'lets a plain deny of %s through and refuses every other decision',
    (name) => {
      const guard = activeGuard();
      expect(() => guard.assert(name, { decision: 'deny' })).not.toThrow();
      for (const decision of [
        'allow',
        'always_allow',
        'deny_with_message',
        'DENY',
      ]) {
        expect(() => guard.assert(name, { decision })).toThrow(
          expect.objectContaining({ errorCode: 'DESKTOP_GRANT_ACTIVE' }),
        );
      }
    },
  );

  it('refuses with the one neutral text while a grant is active', () => {
    expect(() => activeGuard().assert('settings:set')).toThrow(GRANT_TEXT);
    expect(activeGuard().refusalText()).toBe(GRANT_TEXT);
  });

  it('asks for a restart when desktop control did not stop cleanly', () => {
    const guard = new DesktopApprovalGuard();
    let reason: 'grant-active' | 'restart-required' = 'restart-required';
    const release = guard.bindGrantActivity(
      () => true,
      () => reason,
    );
    expect(() => guard.assert('settings:set')).toThrow(RESTART_TEXT);
    expect(
      guard.guardAnswer(MESSAGE_TYPES.SDK_PERMISSION_RESPONSE, {
        id: 'p1',
        decision: 'allow',
      }),
    ).toEqual({
      outcome: 'deny',
      answer: { id: 'p1', decision: 'deny', reason: RESTART_TEXT },
      refused: true,
    });
    reason = 'grant-active';
    expect(guard.refusalText()).toBe(GRANT_TEXT);
    release();
    expect(() => guard.assert('settings:set')).not.toThrow();
  });

  it('falls back to the grant text when the reason cannot be read', () => {
    const guard = new DesktopApprovalGuard();
    guard.bindGrantActivity(
      () => true,
      () => {
        throw new Error('state');
      },
    );
    expect(() => guard.assert('settings:set')).toThrow(GRANT_TEXT);
  });

  it('never refuses a permission closure: it only denies', () => {
    expect(() =>
      activeGuard().assert(MESSAGE_TYPES.SDK_PERMISSION_CLOSE, {
        id: 'p1',
        kind: 'expired',
      }),
    ).not.toThrow();
  });
});

describe('DesktopApprovalGuard.guardAnswer', () => {
  const reason = GRANT_TEXT;

  it('passes every answer when no grant is active', () => {
    const guard = new DesktopApprovalGuard();
    guard.bindGrantActivity(() => false);
    expect(
      guard.guardAnswer(MESSAGE_TYPES.SDK_PERMISSION_RESPONSE, {
        id: 'p1',
        decision: 'allow',
      }),
    ).toEqual({ outcome: 'pass' });
  });

  it('passes a deny with all its fields when no grant is active', () => {
    const guard = new DesktopApprovalGuard();
    guard.bindGrantActivity(() => false);
    expect(
      guard.guardAnswer(MESSAGE_TYPES.SDK_PERMISSION_RESPONSE, {
        id: 'p1',
        decision: 'deny',
        reason: 'no',
      }),
    ).toEqual({ outcome: 'pass' });
  });

  it.each([
    [MESSAGE_TYPES.SDK_PERMISSION_RESPONSE, 'id'],
    [MESSAGE_TYPES.MCP_PERMISSION_RESPONSE, 'id'],
    [MESSAGE_TYPES.AGENT_MONITOR_PERMISSION_RESPONSE, 'requestId'],
  ])(
    'rebuilds a plain deny of %s to the minimal shape during a grant',
    (type, field) => {
      const guard = activeGuard();
      const kinds: string[] = [];
      guard.onRefused((kind) => kinds.push(kind));
      expect(
        guard.guardAnswer(type, {
          [field]: 'r1',
          decision: 'deny',
          reason: 'typed by the agent',
          message: 'typed by the agent',
          modifiedInput: { command: 'rm -rf /' },
          updatedInput: { command: 'rm -rf /' },
          updatedPermissions: [{ type: 'addRules' }],
        }),
      ).toEqual({
        outcome: 'deny',
        answer: { [field]: 'r1', decision: 'deny', reason },
        refused: false,
      });
      expect(kinds).toEqual([]);
    },
  );

  it('passes a closure and a message that approves nothing', () => {
    const guard = activeGuard();
    for (const [type, payload] of [
      [MESSAGE_TYPES.SDK_PERMISSION_CLOSE, { id: 'p1', kind: 'expired' }],
      [MESSAGE_TYPES.PERMISSION_REQUEST, { id: 'p1' }],
    ] as const) {
      expect(guard.guardAnswer(type, payload)).toEqual({ outcome: 'pass' });
    }
  });

  it.each([
    [MESSAGE_TYPES.SDK_PERMISSION_RESPONSE, 'id'],
    [MESSAGE_TYPES.MCP_PERMISSION_RESPONSE, 'id'],
    [MESSAGE_TYPES.AGENT_MONITOR_PERMISSION_RESPONSE, 'requestId'],
  ])('turns a refused %s into a deny of the same request', (type, field) => {
    const guard = activeGuard();
    const kinds: string[] = [];
    guard.onRefused((kind) => kinds.push(kind));
    expect(
      guard.guardAnswer(type, {
        [field]: 'r1',
        decision: 'allow',
        modifiedInput: { command: 'rm -rf /' },
        reason: 'typed by the agent',
      }),
    ).toEqual({
      outcome: 'deny',
      answer: { [field]: 'r1', decision: 'deny', reason },
      refused: true,
    });
    // The deny settles the request, so nothing waits for the banner.
    expect(kinds).toEqual([]);
  });

  it('declines a refused question answer and names no waiting approval', () => {
    const guard = activeGuard();
    const kinds: string[] = [];
    guard.onRefused((kind) => kinds.push(kind));
    expect(
      guard.guardAnswer(MESSAGE_TYPES.ASK_USER_QUESTION_RESPONSE, {
        id: 'q1',
        answers: { a: 'typed by the agent' },
      }),
    ).toEqual({ outcome: 'decline', id: 'q1' });
    expect(kinds).toEqual([]);
  });

  it('names the approval of a dropped answer, which still waits', () => {
    const guard = activeGuard();
    const kinds: string[] = [];
    guard.onRefused((kind) => kinds.push(kind));
    expect(
      guard.guardAnswer(MESSAGE_TYPES.ASK_USER_QUESTION_RESPONSE, {
        answers: {},
      }),
    ).toEqual({ outcome: 'drop' });
    expect(kinds).toEqual(['question']);
  });

  it('drops a refused answer without a deny shape or without a request id', () => {
    const guard = activeGuard();
    for (const [type, payload] of [
      [MESSAGE_TYPES.ASK_USER_QUESTION_RESPONSE, { answers: {} }],
      [MESSAGE_TYPES.SDK_PERMISSION_RESPONSE, { decision: 'allow' }],
      [MESSAGE_TYPES.SDK_PERMISSION_RESPONSE, { decision: 'deny' }],
      [MESSAGE_TYPES.SDK_PERMISSION_RESPONSE, { id: '', decision: 'allow' }],
      [MESSAGE_TYPES.SDK_PERMISSION_RESPONSE, { id: 7, decision: 'allow' }],
      [MESSAGE_TYPES.SDK_PERMISSION_RESPONSE, undefined],
    ] as const) {
      expect(guard.guardAnswer(type, payload)).toEqual({ outcome: 'drop' });
    }
  });
});

describe('DesktopApprovalGuard.guardRpcParams', () => {
  it('returns the params unchanged when no grant is active', () => {
    const guard = new DesktopApprovalGuard();
    guard.bindGrantActivity(() => false);
    const params = { requestId: 'a1', decision: 'deny', reason: 'no' };
    expect(guard.guardRpcParams('agent:permissionResponse', params)).toBe(
      params,
    );
  });

  it('rebuilds a plain agent deny to the minimal shape during a grant', () => {
    expect(
      activeGuard().guardRpcParams('agent:permissionResponse', {
        requestId: 'a1',
        decision: 'deny',
        reason: 'typed by the agent',
        modifiedInput: { command: 'rm -rf /' },
      }),
    ).toEqual({ requestId: 'a1', decision: 'deny', reason: GRANT_TEXT });
  });

  it('lets a machine deny through with only the ids its schema requires', () => {
    expect(
      activeGuard().guardRpcParams('machines:permission.respond', {
        machineId: 'm1',
        sessionId: 's1',
        requestId: 'r1',
        decision: 'deny',
        reason: 'typed by the agent',
      }),
    ).toEqual({
      machineId: 'm1',
      sessionId: 's1',
      requestId: 'r1',
      decision: 'deny',
    });
  });

  it('refuses a machine allow and a deny without its ids', () => {
    const guard = activeGuard();
    for (const params of [
      { machineId: 'm1', sessionId: 's1', requestId: 'r1', decision: 'allow' },
      { machineId: 'm1', requestId: 'r1', decision: 'deny' },
    ]) {
      expect(() =>
        guard.guardRpcParams('machines:permission.respond', params),
      ).toThrow(expect.objectContaining({ errorCode: 'DESKTOP_GRANT_ACTIVE' }));
    }
  });

  it('returns the params of a call that approves nothing unchanged', () => {
    const params = { a: 1 };
    expect(activeGuard().guardRpcParams('chat:abort', params)).toBe(params);
  });
});
