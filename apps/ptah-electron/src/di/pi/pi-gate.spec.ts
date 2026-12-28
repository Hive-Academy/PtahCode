import type {
  ProviderApprovalDecision,
  ProviderApprovalSink,
  ProviderSessionPermission,
} from '@ptah-extension/provider-session-contracts';
import {
  PiGate,
  type PiGateAuthority,
  type PiHostOperation,
  type PiOperationKind,
} from './pi-gate';

function fixture(
  mode: ProviderSessionPermission,
  request = jest
    .fn<
      ReturnType<ProviderApprovalSink['request']>,
      Parameters<ProviderApprovalSink['request']>
    >()
    .mockResolvedValue('accept'),
) {
  const lifetime = new AbortController();
  const policy: PiGateAuthority = {
    mode,
    sessionId: 'chat',
    threadId: 'thread',
    generation: 1,
    revision: 3,
    turnId: 'turn',
    capability: 'privileged',
  };
  const gate = new PiGate(
    () => policy,
    lifetime.signal,
    { request },
    () => 'revoked',
  );
  const effect = jest.fn(async (check: () => void) => {
    check();
    return 1;
  });
  const prepare = jest.fn(async (input: unknown) => ({
    card: {
      input,
      action: 'spawn',
      target: 'cli',
      folder: '/work',
      instruction: 'test',
      effectiveMode: 'plan',
      proposedMode: 'plan',
      network: false,
      separateLaneSpending: true,
    },
    execute: effect,
  }));
  const call = (
    kind: PiOperationKind,
    id = 'id',
    input: unknown = { instruction: 'test' },
    name = 'resolved',
  ) =>
    gate.call(id, name, input, new AbortController().signal, () => ({
      kind,
      prepare: async (args) => {
        const op = await prepare(args);
        if (kind === 'session') op.card.action = 'start';
        return op;
      },
    }));
  return { lifetime, policy, gate, request, effect, prepare, call };
}

describe('PiGate', () => {
  it('lets a dispatched WebFetch read its response after a mode change', async () => {
    const f = fixture('ask');
    const mode = new AbortController();
    const result = await f.gate.call(
      'fetch',
      'WebFetch',
      {},
      f.lifetime.signal,
      () => ({
        kind: 'ordinary',
        async prepare() {
          return {
            card: {},
            async execute(check, signal) {
              check();
              f.policy.mode = 'plan';
              f.policy.revision++;
              mode.abort();
              signal.throwIfAborted();
              expect(check).toThrow();
              return 'response';
            },
          };
        },
      }),
      undefined,
      mode.signal,
    );
    expect(result).toBe('response');
    expect(f.request).toHaveBeenCalledTimes(1);
    await expect(f.call('ordinary', 'next', {}, 'WebFetch')).rejects.toThrow(
      'plan mode',
    );
  });

  it('refuses a pending WebFetch before dispatch when its approval mode changes', async () => {
    const f = fixture('ask');
    const mode = new AbortController();
    f.request.mockImplementationOnce(async () => {
      mode.abort();
      return 'accept';
    });
    await expect(
      f.gate.call(
        'fetch',
        'WebFetch',
        {},
        f.lifetime.signal,
        () => ({ kind: 'ordinary', prepare: f.prepare }),
        undefined,
        mode.signal,
      ),
    ).rejects.toThrow();
    expect(f.effect).not.toHaveBeenCalled();
  });

  const configuredAgent = {
    name: 'Reviewer\n',
    providerId: 'openai',
    credentialSource: 'instance',
    updatedAt: 1,
    model: 'agent default',
    modelTier: 'sonnet',
  };

  it.each([
    { target: 'ptah-cli', targetId: 'configured' },
    { target: 'ptah-cli', configuredAgent },
    { target: 'codex', configuredAgent },
  ])('rejects inconsistent configured-agent previews', async (fields) => {
    const f = fixture('ask');
    const prepared = await f.prepare({});
    Object.assign(prepared.card, fields);
    f.prepare.mockResolvedValue(prepared);
    await expect(f.call('lane')).rejects.toThrow();
    expect(f.request).not.toHaveBeenCalled();
  });

  it.each(['start', 'send'])(
    'shows the resolved child %s and keeps consent private',
    async (action) => {
      const f = fixture('auto-edit');
      const op = await f.prepare({});
      Object.assign(op.card, {
        action,
        target: 'ptah-pi',
        childConsent: 'host-only',
        ...(action === 'send' && {
          targetId: 'owned',
          options: { model: 'fixture' },
        }),
      });
      const invoke = () =>
        f.gate.call(
          'call',
          'ptah_session_' + action,
          {},
          f.lifetime.signal,
          () => ({ kind: 'session', prepare: async () => op }),
        );
      await invoke();
      const shown = f.request.mock.calls[0][0].input;
      expect(shown).toMatchObject({
        target: 'ptah-pi',
        folder: '/work',
        instruction: 'test',
        network: false,
        effectiveMode: 'plan',
        model: action === 'start' ? 'agent default' : 'fixture',
        ...(action === 'send' && { delivery: 'only when the child is idle' }),
      });
      expect(shown).not.toHaveProperty('childConsent');
      await expect(invoke()).rejects.toThrow();
      expect(f.effect).toHaveBeenCalledTimes(1);
    },
  );

  it('rejects a configured-agent description supplied by the worker', async () => {
    const f = fixture('ask');
    await expect(f.call('lane', 'id', { configuredAgent })).rejects.toThrow();
    expect(f.prepare).not.toHaveBeenCalled();
    expect(f.request).not.toHaveBeenCalled();
  });

  it('names the agent default model only for a spawn without a model', async () => {
    const f = fixture('ask');
    await f.call('lane', 'a');
    expect(f.request.mock.calls[0][0].input).toMatchObject({
      model: 'agent default',
    });
    const prepared = await f.prepare({});
    Object.assign(prepared.card, { options: { model: 'model-x' } });
    f.prepare.mockResolvedValue(prepared);
    await f.call('lane', 'b');
    expect(f.request.mock.calls[1][0].input).not.toHaveProperty('model');
  });

  it('presents the configured target and key source from the host preview', async () => {
    const f = fixture('ask');
    const prepared = await f.prepare({});
    Object.assign(prepared.card, {
      target: 'ptah-cli',
      targetId: 'configured',
      configuredAgent,
    });
    f.prepare.mockResolvedValue(prepared);
    await f.call('lane');
    expect(f.request.mock.calls[0][0].title).toContain(
      "Reviewer (openai, agent's own key)",
    );
  });

  it.each([
    ['valid', ''],
    ['stopped', 'user stopped the turn'],
    ['closed', 'chat closed'],
    ['mode-changed', 'permission mode changed'],
    ['capability-changed', 'capability changed'],
    ['disabled', 'Pi disabled'],
    ['revoked', 'approval revoked'],
  ] as const)(
    'checks a delayed lane lease after worker release: %s',
    async (state, reason) => {
      const f = fixture('ask');
      const current = jest.fn<PiGateAuthority | undefined, []>(() => f.policy);
      const laneState = jest.fn(() => state);
      const gate = new PiGate(
        current,
        f.lifetime.signal,
        { request: f.request },
        laneState,
      );
      const { check, lease } = await gate.call(
        'queued',
        'spawn',
        {},
        f.lifetime.signal,
        () => ({
          kind: 'lane',
          prepare: async () => ({
            card: {
              ...(await f.prepare({})).card,
              options: {
                model: 'm',
                role: 'reviewer',
                files: ['a'],
                deliverables: ['b'],
              },
            },
            execute: async (check, signal, lease) => ({ check, signal, lease }),
          }),
        }),
      );
      expect(f.request.mock.calls[0][0].input).toMatchObject({
        options: {
          model: 'm',
          role: 'reviewer',
          files: ['a'],
          deliverables: ['b'],
        },
      });
      current.mockReturnValue(undefined);
      f.lifetime.abort();
      expect(check).toThrow();
      if (reason) expect(lease).toThrow(reason);
      else expect(lease).not.toThrow();
      expect(laneState).toHaveBeenCalledWith(f.policy);
    },
  );

  it('fails closed with a revoked lease and rejects extra lane options', async () => {
    const f = fixture('yolo');
    const card = (await f.prepare({})).card;
    const invoke = (id: string, options: object) =>
      f.gate.call(id, 'spawn', {}, f.lifetime.signal, () => ({
        kind: 'lane',
        prepare: async () => ({
          card: { ...card, options },
          execute: async (_check, _signal, lease) => lease,
        }),
      }));
    await expect(
      invoke('forged', { accountSelection: 'other' }),
    ).rejects.toThrow();
    expect(await invoke('valid', {})).toThrow('approval revoked');
  });

  const rows: [PiOperationKind, string][] = [
    ['read', 'AAAA'],
    ['file', 'DPAA'],
    ['shell', 'DPPA'],
    ['ordinary', 'DPPA'],
    ['lane', 'DPPA'],
    ['session', 'DPPA'],
    ['schedule', 'DDDA'],
    ['forbidden', 'DDDD'],
  ];
  for (const [kind, cells] of rows) {
    (['plan', 'ask', 'auto-edit', 'yolo'] as const).forEach((mode, index) => {
      it(mode + ' decides once for ' + kind, async () => {
        const f = fixture(mode);
        const reply = f.call(kind);
        if (cells[index] === 'D') await expect(reply).rejects.toThrow();
        else await expect(reply).resolves.toBe(1);
        expect(f.prepare).toHaveBeenCalledTimes(cells[index] === 'D' ? 0 : 1);
        expect(f.effect).toHaveBeenCalledTimes(cells[index] === 'D' ? 0 : 1);
        expect(f.request).toHaveBeenCalledTimes(cells[index] === 'P' ? 1 : 0);
      });
    });
  }
  it('interrupts a pending approval without committing a late acceptance', async () => {
    const f = fixture('ask');
    f.request.mockImplementation(async () => {
      f.lifetime.abort();
      return 'accept' as const;
    });
    await expect(f.call('file')).rejects.toThrow();
    expect(f.effect).not.toHaveBeenCalled();
  });
  it.each(['decline', 'cancel'] as const)(
    'runs nothing after %s',
    async (reply) => {
      const f = fixture('ask');
      f.request.mockResolvedValue(reply);
      await expect(f.call('file')).rejects.toMatchObject({
        outcome: reply === 'cancel' ? 'cancelled' : 'denied',
      });
      expect(f.effect).not.toHaveBeenCalled();
    },
  );
  it.each([
    'revision',
    'mode',
    'close',
    'arguments',
    'fault',
    'session',
    'thread',
  ] as const)('rejects %s while pending', async (change) => {
    const f = fixture('ask');
    const args = { value: 'before' };
    f.request.mockImplementation(async () => {
      if (change === 'revision') f.policy.revision++;
      if (change === 'session') f.policy.sessionId = 'other';
      if (change === 'thread') f.policy.threadId = 'other';
      if (change === 'mode') f.policy.mode = 'yolo';
      if (change === 'close') f.lifetime.abort();
      if (change === 'arguments') args.value = 'after';
      if (change === 'fault') throw new Error('relay fault');
      return 'accept';
    });
    await expect(f.call('ordinary', 'id', args)).rejects.toThrow();
    expect(f.effect).not.toHaveBeenCalled();
  });
  it('times out and unregisters even when the relay never replies', async () => {
    jest.useFakeTimers();
    try {
      const f = fixture('ask');
      f.request.mockImplementation(() => new Promise(() => undefined));
      const result = expect(f.call('shell')).rejects.toThrow();
      await jest.advanceTimersByTimeAsync(120000);
      await result;
      expect(f.request.mock.calls[0][1].aborted).toBe(true);
      expect(f.effect).not.toHaveBeenCalled();
    } finally {
      jest.useRealTimers();
    }
  });
  it('correlates parallel calls, rejects replay, never remembers an approval', async () => {
    const f = fixture('ask');
    const replies = new Map<
      string,
      (reply: ProviderApprovalDecision) => void
    >();
    f.request.mockImplementation(
      (card) =>
        new Promise((resolve) => replies.set(card.toolCallId ?? '', resolve)),
    );
    const a = f.call('lane', 'a'),
      b = f.call('lane', 'b');
    await expect(f.call('lane', 'a')).rejects.toThrow();
    replies.get('b')?.('acceptForSession');
    replies.get('a')?.('decline');
    await expect(a).rejects.toThrow();
    await expect(b).resolves.toBe(1);
    f.request.mockResolvedValue('decline');
    await expect(f.call('lane', 'c')).rejects.toThrow();
    expect(f.request).toHaveBeenCalledTimes(3);
    expect(f.effect).toHaveBeenCalledTimes(1);
  });
  it.each([
    'approval_prompt',
    'ptah_approval_prompt',
    'browser',
    'browser_navigate',
    'ptah_execute_code',
  ])('denies forced %s', async (name) => {
    const f = fixture('yolo');
    await expect(f.call('read', 'id', {}, name)).rejects.toThrow();
    expect(f.prepare).not.toHaveBeenCalled();
  });
  it.each([
    ['execute_code', 'shell'],
    ['ptah_browser_navigate', 'ordinary'],
    ['browser__open', 'ordinary'],
    ['browser_tools__open', 'ordinary'],
  ] as const)('applies the permission mode to %s', async (name, kind) => {
    const plan = fixture('plan');
    await expect(plan.call(kind, 'id', {}, name)).rejects.toThrow('plan mode');
    expect(plan.prepare).not.toHaveBeenCalled();
    const ask = fixture('ask');
    ask.request.mockResolvedValue('decline');
    await expect(ask.call(kind, 'id', {}, name)).rejects.toThrow();
    expect(ask.request).toHaveBeenCalledTimes(1);
    expect(ask.effect).not.toHaveBeenCalled();
    const yolo = fixture('yolo');
    await yolo.call(kind, 'id', {}, name);
    expect(yolo.request).not.toHaveBeenCalled();
    expect(yolo.effect).toHaveBeenCalledTimes(1);
  });
  it('requires affirmative authority and a known target', async () => {
    const f = fixture('yolo');
    f.policy.capability = 'read-only';
    await expect(f.call('lane')).rejects.toThrow();
    await expect(
      f.gate.call('missing', 'unknown', {}, f.lifetime.signal, () => undefined),
    ).rejects.toThrow();
    expect(f.effect).not.toHaveBeenCalled();
  });
  it.each([
    ['ask', 'plan'],
    ['ask', 'auto-edit'],
    ['auto-edit', 'auto-edit'],
    ['auto-edit', 'yolo'],
    ['yolo', 'auto-edit'],
  ] as const)(
    'launches exactly the resolved mode for %s to %s',
    async (chatMode, effectiveMode) => {
      const f = fixture(chatMode);
      const resolved = {
        action: 'spawn',
        target: 'cli',
        instruction: 'inspect',
        folder: '/fixture',
        effectiveMode,
        proposedMode: effectiveMode,
        network: false,
        separateLaneSpending: true,
      };
      let launched: unknown;
      const operation: PiHostOperation<void> = {
        kind: 'lane',
        prepare: async () => ({
          card: resolved,
          execute: async (check) => {
            check();
            launched = resolved;
          },
        }),
      };
      await f.gate.call(
        'id',
        'ptah_agent_spawn',
        {},
        f.lifetime.signal,
        () => operation,
      );
      expect(launched).toEqual(resolved);
      if (chatMode !== 'yolo')
        expect(f.request.mock.calls[0][0].input).toEqual({
          ...resolved,
          model: 'agent default',
          chatMode,
        });
      else expect(f.request).not.toHaveBeenCalled();
    },
  );
  it.each([
    'hidden raise',
    'target drift',
    'broader session',
    'unowned target',
  ] as const)('rejects %s before simulated delegation', async (reason) => {
    const f = fixture('ask');
    const card = {
      action: 'spawn',
      target: 'cli',
      folder: '/work',
      instruction: 'do it',
      effectiveMode: 'auto-edit',
      proposedMode: 'auto-edit',
      network: false,
      separateLaneSpending: true,
    };
    if (reason === 'hidden raise') card.proposedMode = 'ask';
    if (reason === 'target drift')
      f.request.mockImplementation(async () => {
        card.folder = '/different';
        return 'accept';
      });
    if (reason === 'broader session') card.action = 'start';
    const resolve = () =>
      reason === 'unowned target'
        ? undefined
        : {
            kind:
              reason === 'broader session'
                ? ('session' as const)
                : ('lane' as const),
            prepare: async () => ({ card, execute: f.effect }),
          };
    await expect(
      f.gate.call('id', 'resolved', {}, f.lifetime.signal, resolve),
    ).rejects.toThrow();
    expect(f.effect).not.toHaveBeenCalled();
    expect(f.request).toHaveBeenCalledTimes(reason === 'target drift' ? 1 : 0);
  });
  it('denies a prompted operation with no relay', async () => {
    const f = fixture('ask');
    const gate = new PiGate(
      () => f.policy,
      f.lifetime.signal,
      undefined,
      () => 'valid',
    );
    await expect(
      gate.call('id', 'bash', {}, f.lifetime.signal, () => ({
        kind: 'shell',
        prepare: f.prepare,
      })),
    ).rejects.toThrow();
    expect(f.effect).not.toHaveBeenCalled();
  });
});
