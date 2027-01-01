import {
  MESSAGE_TYPES,
  RPC_METHOD_NAMES,
  isDesktopGrantActive,
  type RpcMethodName,
} from '@ptah-extension/shared';
import {
  DESKTOP_APPROVAL_GUARD_SITES,
  DESKTOP_GRANT_APPROVAL_METHODS,
  DESKTOP_GRANT_REFUSED_TOOLS,
  DESKTOP_GRANT_RPC_POLICY,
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

const WAITING_KINDS = [
  'permission',
  'question',
  'settings',
  'skill-draft',
  'bot-draft',
  'approval',
];

/** The non-RPC lists: messages, tools and names of pending features. */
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

function refusedNames(): string[] {
  return Object.entries(DESKTOP_GRANT_RPC_POLICY)
    .filter(([, rpcClass]) => rpcClass !== 'allowed')
    .map(([name]) => name);
}

describe('desktop grant RPC policy', () => {
  it('has exactly the known RPC methods as keys, each with a known class', () => {
    expect(Object.keys(DESKTOP_GRANT_RPC_POLICY).sort()).toEqual(
      [...RPC_METHOD_NAMES].sort(),
    );
    for (const rpcClass of Object.values(DESKTOP_GRANT_RPC_POLICY)) {
      expect(['allowed', ...WAITING_KINDS]).toContain(rpcClass);
    }
  });

  it('refuses each refused method with its kind, and nothing else', () => {
    for (const [name, rpcClass] of Object.entries(DESKTOP_GRANT_RPC_POLICY)) {
      expect(DESKTOP_GRANT_APPROVAL_METHODS[name]).toBe(
        rpcClass === 'allowed' ? undefined : rpcClass,
      );
    }
  });

  it.each([
    ['chat:start', 'approval'],
    ['chat:continue', 'approval'],
    ['chat:queued-steer', 'approval'],
    ['agent:sendMessage', 'approval'],
    ['bots:start', 'approval'],
    ['bots:message', 'approval'],
    ['command:execute', 'approval'],
    ['cron:create', 'approval'],
    ['cron:update', 'approval'],
    ['cron:runNow', 'approval'],
    ['workspace:addFolder', 'approval'],
    ['file:saveContent', 'approval'],
    ['machines:session.start', 'approval'],
    ['auth:setApiKey', 'settings'],
    ['llm:setProviderBaseUrl', 'settings'],
    ['gateway:setToken', 'settings'],
    ['config:model-switch', 'settings'],
    ['outputStyle:activate', 'settings'],
    ['memory:setTriggers', 'settings'],
    ['ptahCli:create', 'settings'],
    ['agent:permissionResponse', 'permission'],
    ['plugins:resolve-config-home', 'settings'],
    ['skillSynthesis:previewEnhancement', 'approval'],
    ['machines:session.attach', 'approval'],
    ['machines:session.replay', 'approval'],
    ['ptahCli:testConnection', 'approval'],
    ['provider:testCustomEntry', 'approval'],
    ['auth:checkConnection', 'approval'],
    ['wizard:preview-skills-for-consent', 'approval'],
  ] as const)('classes %s as %s', (name, kind) => {
    expect(DESKTOP_GRANT_RPC_POLICY[name]).toBe(kind);
  });

  it.each([
    'chat:abort',
    'agent:stop',
    'subagent:stop',
    'bots:stop',
    'cron:list',
    'cron:delete',
    'session:list',
    'settings:get',
    'git:log',
    'remoteAccess:disable',
    'setup-status:get-status',
    'space:navigateResult',
    'session:childTabsCloseResult',
    'session:handoffCloseResult',
    'machines:readiness',
    'machines:draft.create',
    'machines:storage.preflight',
    'update:check-now',
    'auth:testConnection',
  ] as const)('allows %s', (name) => {
    expect(DESKTOP_GRANT_RPC_POLICY[name]).toBe('allowed');
  });

  it('gives the grant state to code that cannot import the host, until released', () => {
    let active = false;
    const guard = new DesktopApprovalGuard();
    const release = guard.bindGrantActivity(() => active);
    expect(isDesktopGrantActive()).toBe(false);
    active = true;
    expect(isDesktopGrantActive()).toBe(true);
    release();
    expect(isDesktopGrantActive()).toBe(false);
  });

  it('refuses each refused method during a grant and allows it without one', () => {
    const idle = new DesktopApprovalGuard();
    idle.bindGrantActivity(() => false);
    const unbound = new DesktopApprovalGuard();
    const guard = activeGuard();
    const names = refusedNames();
    expect(names.length).toBeGreaterThan(150);
    for (const name of names) {
      expect(() => guard.guardRpcParams(name, { id: 'x' })).toThrow(
        expect.objectContaining({ errorCode: 'DESKTOP_GRANT_ACTIVE' }),
      );
      expect(() => idle.guardRpcParams(name, { id: 'x' })).not.toThrow();
      expect(() => unbound.guardRpcParams(name, { id: 'x' })).not.toThrow();
    }
  });

  it('passes each allowed method during a grant with its params unchanged', () => {
    const guard = activeGuard();
    const params = { id: 'x' };
    for (const [name, rpcClass] of Object.entries(DESKTOP_GRANT_RPC_POLICY)) {
      if (rpcClass !== 'allowed') continue;
      expect(guard.guardRpcParams(name, params)).toBe(params);
    }
  });

  it('refuses a method without a class only during a grant', () => {
    const params = { a: 1 };
    expect(() => activeGuard().guardRpcParams('newThing:run', params)).toThrow(
      expect.objectContaining({ errorCode: 'DESKTOP_GRANT_ACTIVE' }),
    );
    const idle = new DesktopApprovalGuard();
    idle.bindGrantActivity(() => false);
    expect(idle.guardRpcParams('newThing:run', params)).toBe(params);
    for (const name of Object.keys(NON_APPROVAL_METHOD_NAMES)) {
      expect(activeGuard().guardRpcParams(name, params)).toBe(params);
    }
  });

  it('passes plugins:resolve-config-home only for the dismiss action', () => {
    const method = 'plugins:resolve-config-home';
    const guard = activeGuard();
    const dismiss = { action: 'dismiss', folder: '/repo/a' };
    expect(guard.guardRpcParams(method, dismiss)).toBe(dismiss);
    const inherited = Object.create({ action: 'dismiss' }) as object;
    for (const params of [
      { action: 'adopt', folder: '/repo/a' },
      { action: 'Dismiss', folder: '/repo/a' },
      { action: ['dismiss'], folder: '/repo/a' },
      { folder: '/repo/a' },
      inherited,
      {},
      undefined,
    ]) {
      expect(() => guard.guardRpcParams(method, params)).toThrow(
        expect.objectContaining({ errorCode: 'DESKTOP_GRANT_ACTIVE' }),
      );
    }
    const idle = new DesktopApprovalGuard();
    idle.bindGrantActivity(() => false);
    const adopt = { action: 'adopt', folder: '/repo/a' };
    expect(idle.guardRpcParams(method, adopt)).toBe(adopt);
  });

  it('passes diagnostics:go-vet-consent-set only when it revokes the consent', () => {
    const method = 'diagnostics:go-vet-consent-set';
    const guard = activeGuard();
    const off = { enabled: false, workspaceRoot: '/repo', source: 'cli' };
    expect(guard.guardRpcParams(method, off)).toBe(off);
    for (const params of [
      {
        enabled: true,
        workspaceRoot: '/repo',
        confirmToken: 't',
        source: 'settings-ui',
      },
      { enabled: 'false', workspaceRoot: '/repo', source: 'cli' },
      { workspaceRoot: '/repo', source: 'cli' },
      Object.create({ enabled: false }) as object,
    ]) {
      expect(() => guard.guardRpcParams(method, params)).toThrow(
        expect.objectContaining({ errorCode: 'DESKTOP_GRANT_ACTIVE' }),
      );
    }
  });

  it('passes github:answerGitAccess only for the not-now answer', () => {
    const method = 'github:answerGitAccess';
    const guard = activeGuard();
    const notNow = { operationId: 'op-1', answer: 'not-now' };
    expect(guard.guardRpcParams(method, notNow)).toBe(notNow);
    for (const params of [
      { operationId: 'op-1', answer: 'allow' },
      { operationId: 'op-1', answer: 'Not-Now' },
      { operationId: 'op-1', answer: ['not-now'] },
      { operationId: 'op-1', action: 'not-now' },
      { operationId: 'op-1' },
      Object.create({ answer: 'not-now' }) as object,
      undefined,
    ]) {
      expect(() => guard.guardRpcParams(method, params)).toThrow(
        expect.objectContaining({ errorCode: 'DESKTOP_GRANT_ACTIVE' }),
      );
    }
  });

  it('passes gateway:blockBinding only with a blocking status', () => {
    const method = 'gateway:blockBinding';
    const guard = activeGuard();
    for (const status of ['rejected', 'revoked']) {
      const params = { bindingId: 'b1', status };
      expect(guard.guardRpcParams(method, params)).toBe(params);
    }
    for (const params of [
      { bindingId: 'b1', status: 'approved' },
      { bindingId: 'b1', status: 'pending' },
      { bindingId: 'b1' },
      Object.create({ status: 'rejected' }) as object,
    ]) {
      expect(() => guard.guardRpcParams(method, params)).toThrow(
        expect.objectContaining({ errorCode: 'DESKTOP_GRANT_ACTIVE' }),
      );
    }
  });

  it('passes cron:toggle only when it turns the job off', () => {
    const guard = activeGuard();
    const off = { id: 'j1', enabled: false };
    expect(guard.guardRpcParams('cron:toggle', off)).toBe(off);
    expect(() =>
      guard.guardRpcParams('cron:toggle', { id: 'j1', enabled: true }),
    ).toThrow(expect.objectContaining({ errorCode: 'DESKTOP_GRANT_ACTIVE' }));
  });
});

describe('desktop approval guard registry', () => {
  it('has each message type with an approval name in exactly one list', () => {
    const names = Object.values<string>(MESSAGE_TYPES).filter((name) =>
      APPROVAL_NAME.test(name),
    );

    expect(names.length).toBeGreaterThan(5);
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

  it('lists no RPC method outside the policy record', () => {
    for (const name of [
      ...Object.keys(PENDING_APPROVAL_METHOD_NAMES),
      ...Object.keys(NON_APPROVAL_METHOD_NAMES),
    ]) {
      expect(Object.hasOwn(DESKTOP_GRANT_RPC_POLICY, name)).toBe(false);
    }
  });

  it('keeps the names of the drafts features and of the desktop consent', () => {
    expect(Object.keys(PENDING_APPROVAL_METHOD_NAMES).sort()).toEqual([
      'desktopControl:grant',
      'desktopControl:setEnabled',
    ]);
    expect(DESKTOP_GRANT_RPC_POLICY['harness:skill-draft-accept']).toBe(
      'skill-draft',
    );
    expect(DESKTOP_GRANT_RPC_POLICY['harness:skill-draft-discard']).toBe(
      'allowed',
    );
    expect(DESKTOP_GRANT_RPC_POLICY['harness:skill-drafts-list']).toBe(
      'allowed',
    );
    for (const name of ['bots:draft-accept', 'bots:draft-enable']) {
      expect(DESKTOP_GRANT_RPC_POLICY[name as RpcMethodName]).toBe('bot-draft');
    }
    expect(DESKTOP_GRANT_RPC_POLICY['bots:open']).toBe('approval');
    expect(DESKTOP_GRANT_RPC_POLICY['mcpDirectory:importCliServers']).toBe(
      'approval',
    );
    expect(DESKTOP_GRANT_RPC_POLICY['mcpDirectory:scanImportSources']).toBe(
      'allowed',
    );
    expect(DESKTOP_GRANT_RPC_POLICY['outputStyle:setVisualReports']).toBe(
      'settings',
    );
    for (const name of [
      'bots:draft-get',
      'bots:draft-check-name',
      'bots:draft-reject',
      'bots:draft-renew',
    ]) {
      expect(DESKTOP_GRANT_RPC_POLICY[name as RpcMethodName]).toBe('allowed');
    }
  });

  it.each([
    'ptah_cron_create',
    'ptah_cron_update',
    'ptah_cron_run_now',
    'ptah_agent_spawn',
    'ptah_agent_message',
    'ptah_session_start',
    'ptah_session_send',
    'ptah_session_handoff',
    'ptah_git_worktree_add',
  ])('refuses the %s tool during a grant only', (tool) => {
    expect(() => activeGuard().assert(tool, {})).toThrow(
      expect.objectContaining({ errorCode: 'DESKTOP_GRANT_ACTIVE' }),
    );
    expect(() => new DesktopApprovalGuard().assert(tool, {})).not.toThrow();
  });

  it.each(['ptah_cron_list', 'ptah_cron_delete', 'ptah_agent_stop'])(
    'never refuses the %s tool',
    (tool) => {
      expect(() => activeGuard().assert(tool, {})).not.toThrow();
    },
  );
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

  it.each([
    'bots:set-enabled',
    'desktopControl:setEnabled',
    'cron:toggle',
    'ptah_cron_toggle',
  ])('refuses %s only when the parameter turns it on', (method) => {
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
  });

  it('refuses a message retry during a grant and passes a cancel', () => {
    const guard = activeGuard();
    const tool = 'ptah_agent_message_control';
    expect(() =>
      guard.assert(tool, { agentId: 'a', messageId: 'm', action: 'cancel' }),
    ).not.toThrow();
    for (const params of [
      { agentId: 'a', messageId: 'm', action: 'retry' },
      { action: 'Cancel' },
      { action: ['cancel'] },
      {},
      undefined,
    ]) {
      expect(() => guard.assert(tool, params)).toThrow(
        expect.objectContaining({ errorCode: 'DESKTOP_GRANT_ACTIVE' }),
      );
    }
    expect(() =>
      new DesktopApprovalGuard().assert(tool, { action: 'retry' }),
    ).not.toThrow();
  });

  it.each([
    'ptah_task_close_out',
    'ptah_task_cleanup_completed',
    'ptah_code_reindex',
    'ptah_git_worktree_remove',
  ])('refuses the tool %s during a grant only', (tool) => {
    expect(DESKTOP_GRANT_REFUSED_TOOLS).toHaveProperty(tool, 'approval');
    expect(() => activeGuard().assert(tool, {})).toThrow(
      expect.objectContaining({ errorCode: 'DESKTOP_GRANT_ACTIVE' }),
    );
    expect(() => new DesktopApprovalGuard().assert(tool, {})).not.toThrow();
  });

  it('keeps every refused tool in the approval list with its kind', () => {
    for (const [tool, kind] of Object.entries(DESKTOP_GRANT_REFUSED_TOOLS)) {
      expect(DESKTOP_GRANT_APPROVAL_METHODS[tool]).toBe(kind);
      expect(Object.hasOwn(DESKTOP_GRANT_RPC_POLICY, tool)).toBe(false);
    }
  });

  it('fails closed for a name without a class only during a grant', () => {
    const waiting: string[] = [];
    const guard = activeGuard();
    guard.onRefused((kind) => waiting.push(kind));
    expect(() => guard.assertClassified(false)).toThrow(
      expect.objectContaining({
        errorCode: 'DESKTOP_GRANT_ACTIVE',
        message: GRANT_TEXT,
      }),
    );
    expect(waiting).toEqual(['approval']);
    expect(() => guard.assertClassified(true)).not.toThrow();
    const idle = new DesktopApprovalGuard();
    idle.bindGrantActivity(() => false);
    expect(() => idle.assertClassified(false)).not.toThrow();
    expect(() =>
      new DesktopApprovalGuard().assertClassified(false),
    ).not.toThrow();
  });

  it('refuses a launch during a grant without notifying the refusal listeners', () => {
    const waiting: string[] = [];
    const guard = activeGuard();
    guard.onRefused((kind) => waiting.push(kind));
    expect(() => guard.assertAtLaunch('ptah_agent_spawn')).toThrow(
      expect.objectContaining({
        errorCode: 'DESKTOP_GRANT_ACTIVE',
        message: GRANT_TEXT,
      }),
    );
    expect(waiting).toEqual([]);
    expect(() => guard.assert('ptah_agent_spawn')).toThrow();
    expect(waiting).toEqual(['approval']);
    const idle = new DesktopApprovalGuard();
    idle.bindGrantActivity(() => false);
    expect(() => idle.assertAtLaunch('ptah_agent_spawn')).not.toThrow();
  });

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

describe('the end of a grant', () => {
  it('calls each listener once per notice, also after another one throws', () => {
    const guard = new DesktopApprovalGuard();
    const calls: string[] = [];
    guard.onGrantEnded(() => {
      calls.push('first');
      throw new Error('listener failure');
    });
    const release = guard.onGrantEnded(() => calls.push('second'));

    guard.notifyGrantEnded();
    expect(calls).toEqual(['first', 'second']);

    release();
    guard.notifyGrantEnded();
    expect(calls).toEqual(['first', 'second', 'first']);
  });
});
