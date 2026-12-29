import { randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type {
  PiProviderSessionOpenRequest as Request,
  ProviderSessionPermission,
} from '@ptah-extension/provider-session-contracts';
import { SessionId, TabId } from '@ptah-extension/shared';
import { PiGate, PiGateRefusal, type PiGateAuthority } from './pi-gate';
import { PiHistory } from './pi-history';
import {
  PI_PLAN_APPROVED_MODE,
  PI_PLAN_APPROVED_RESULT,
  PI_PLAN_MODE_INSTRUCTIONS,
  createPiPlanAsk,
  piPlanOperation,
  piPlanRequest,
  piPlanTool,
  type PiPlanApprovalDecision,
  type PiPlanPorts,
} from './pi-plan';
import { validPiCatalogEntry } from './pi-protocol';
import type { PiOperation } from './pi-runtime';

function countWords(text: string): number {
  return text.trim().split(/\s+/).filter(Boolean).length;
}

function gateHarness(initialMode: ProviderSessionPermission = 'plan') {
  const lifetime = new AbortController();
  let modeController = new AbortController();
  const authority: PiGateAuthority = {
    sessionId: SessionId.create(),
    threadId: 'thread-1',
    generation: 1,
    turnId: 'turn-1',
    revision: 1,
    mode: initialMode,
    capability: initialMode === 'plan' ? 'read-only' : 'privileged',
  };
  let closed = false;
  const gate = new PiGate(
    () => (closed ? undefined : { ...authority }),
    lifetime.signal,
    { request: jest.fn(async () => 'accept' as const) },
    () => 'valid',
  );
  const setMode = jest.fn((next: ProviderSessionPermission) => {
    if (next === authority.mode) return;
    authority.revision += 1;
    authority.mode = next;
    authority.capability = next === 'plan' ? 'read-only' : 'privileged';
    modeController.abort(
      new PiGateRefusal(
        'failed',
        'The permission mode changed. You can repeat this tool call under the new mode.',
      ),
    );
    modeController = new AbortController();
  });
  return {
    authority,
    gate,
    lifetime,
    setMode,
    get modeSignal() {
      return modeController.signal;
    },
    close() {
      closed = true;
      lifetime.abort();
    },
  };
}

describe('pi-plan', () => {
  it('defines a valid direct ExitPlanMode catalog entry and concise plan-mode instructions', () => {
    expect(piPlanTool.name).toBe('ExitPlanMode');
    expect(piPlanTool.deferred).toBe(false);
    expect(
      validPiCatalogEntry(piPlanTool.name, piPlanTool.parameters, new Set()),
    ).toBe(true);
    expect(PI_PLAN_APPROVED_MODE).toBe('ask');
    expect(countWords(PI_PLAN_MODE_INSTRUCTIONS)).toBeLessThanOrEqual(60);
    expect(PI_PLAN_MODE_INSTRUCTIONS).toMatch(/read-only/i);
    expect(PI_PLAN_MODE_INSTRUCTIONS).toContain('ExitPlanMode');
  });

  it('approves a plan in plan mode, switches the chat to ask mode, and still returns its result after modeController aborts', async () => {
    const h = gateHarness('plan');
    const askPlan = jest.fn<
      Promise<PiPlanApprovalDecision>,
      [Parameters<PiPlanPorts['askPlan']>[0], AbortSignal]
    >(async () => ({ behavior: 'allow' }));
    const operation = piPlanOperation({
      getMode: () => h.authority.mode,
      askPlan,
      setMode: h.setMode,
    });

    const oldModeSignal = h.modeSignal;
    const plan = '# Implementation Plan\n\n1. Add handler\n2. Add specs';
    const output = await h.gate.call(
      'call-approve',
      piPlanTool.name,
      { plan },
      new AbortController().signal,
      () => operation,
      undefined,
      oldModeSignal,
    );

    expect(askPlan).toHaveBeenCalledWith({ plan }, expect.any(AbortSignal));
    expect(h.setMode).toHaveBeenCalledTimes(1);
    expect(h.setMode).toHaveBeenCalledWith('ask');
    expect(h.authority.mode).toBe('ask');
    expect(h.authority.capability).toBe('privileged');
    expect(oldModeSignal.aborted).toBe(true);
    expect(output).toBe(PI_PLAN_APPROVED_RESULT);
    expect(output).toMatch(/approved/i);
    expect(output).toMatch(/begin implementing/i);

    // Calling ExitPlanMode again after leaving plan mode is refused.
    await expect(
      h.gate.call(
        'call-after-leave',
        piPlanTool.name,
        { plan },
        new AbortController().signal,
        () => operation,
        undefined,
        h.modeSignal,
      ),
    ).rejects.toThrow('ExitPlanMode is only available in plan mode.');
  });

  it.each(['ask', 'auto-edit', 'yolo'] as const)(
    'refuses ExitPlanMode in %s mode without asking or changing mode',
    async (mode) => {
      const h = gateHarness(mode);
      const askPlan = jest.fn();
      const operation = piPlanOperation({
        getMode: () => h.authority.mode,
        askPlan,
        setMode: h.setMode,
      });

      await expect(
        h.gate.call(
          `call-${mode}`,
          piPlanTool.name,
          { plan: '# Plan' },
          new AbortController().signal,
          () => operation,
          undefined,
          h.modeSignal,
        ),
      ).rejects.toMatchObject({
        outcome: 'failed',
        message: 'ExitPlanMode is only available in plan mode.',
      });

      expect(askPlan).not.toHaveBeenCalled();
      expect(h.setMode).not.toHaveBeenCalled();
      expect(h.authority.mode).toBe(mode);
    },
  );

  it.each([
    ['missing plan', {}],
    ['blank plan', { plan: '   \n  ' }],
    ['non-string plan', { plan: 42 }],
    ['forged extra field', { plan: '# Plan', tabId: TabId.create() }],
  ])('refuses invalid input (%s) without asking', async (_label, input) => {
    const h = gateHarness('plan');
    const askPlan = jest.fn();
    const operation = piPlanOperation({
      getMode: () => h.authority.mode,
      askPlan,
      setMode: h.setMode,
    });

    await expect(
      h.gate.call(
        'call-invalid',
        piPlanTool.name,
        input,
        new AbortController().signal,
        () => operation,
        undefined,
        h.modeSignal,
      ),
    ).rejects.toMatchObject({
      outcome: 'failed',
      message: 'Supply a non-empty Markdown plan in the plan field.',
    });

    expect(askPlan).not.toHaveBeenCalled();
    expect(h.setMode).not.toHaveBeenCalled();
  });

  it('keeps the chat in plan mode on rejection and forwards the user reason', async () => {
    const h = gateHarness('plan');
    const operation = piPlanOperation({
      getMode: () => h.authority.mode,
      askPlan: async () => ({
        behavior: 'deny',
        message: 'Split step 2 into smaller changes.',
      }),
      setMode: h.setMode,
    });

    await expect(
      h.gate.call(
        'call-reject-reason',
        piPlanTool.name,
        { plan: '# Plan' },
        new AbortController().signal,
        () => operation,
        undefined,
        h.modeSignal,
      ),
    ).rejects.toMatchObject({
      outcome: 'failed',
      message: expect.stringContaining('Split step 2 into smaller changes.'),
    });

    expect(h.setMode).not.toHaveBeenCalled();
    expect(h.authority.mode).toBe('plan');
  });

  it('keeps the chat in plan mode on rejection without a reason', async () => {
    const h = gateHarness('plan');
    const operation = piPlanOperation({
      getMode: () => h.authority.mode,
      askPlan: async () => ({ behavior: 'deny' }),
      setMode: h.setMode,
    });

    await expect(
      h.gate.call(
        'call-reject-plain',
        piPlanTool.name,
        { plan: '# Plan' },
        new AbortController().signal,
        () => operation,
        undefined,
        h.modeSignal,
      ),
    ).rejects.toMatchObject({
      outcome: 'failed',
      message: expect.stringContaining('Stay in plan mode'),
    });

    expect(h.setMode).not.toHaveBeenCalled();
    expect(h.authority.mode).toBe('plan');
  });

  it('cancels cleanly on turn stop without changing permission mode', async () => {
    const h = gateHarness('plan');
    const stop = new AbortController();
    let release!: (decision: PiPlanApprovalDecision) => void;
    const operation = piPlanOperation({
      getMode: () => h.authority.mode,
      askPlan: (_input, signal) =>
        new Promise((resolve) => {
          release = resolve;
          signal.addEventListener(
            'abort',
            () => resolve({ behavior: 'deny', message: 'aborted' }),
            { once: true },
          );
        }),
      setMode: h.setMode,
    });

    const pending = h.gate.call(
      'call-stop',
      piPlanTool.name,
      { plan: '# Plan' },
      stop.signal,
      () => operation,
      undefined,
      h.modeSignal,
    );
    await Promise.resolve();
    stop.abort();

    await expect(pending).rejects.toMatchObject({
      outcome: 'cancelled',
      message: 'Plan approval was cancelled.',
    });
    expect(h.setMode).not.toHaveBeenCalled();
    expect(h.authority.mode).toBe('plan');
    release({ behavior: 'deny' });
  });

  it('ends cleanly when the chat closes while waiting for approval', async () => {
    const h = gateHarness('plan');
    const operation = piPlanOperation({
      getMode: () => h.authority.mode,
      askPlan: (_input, signal) =>
        new Promise((resolve) => {
          signal.addEventListener(
            'abort',
            () => resolve({ behavior: 'deny', message: 'closed' }),
            { once: true },
          );
        }),
      setMode: h.setMode,
    });

    const pending = h.gate.call(
      'call-close',
      piPlanTool.name,
      { plan: '# Plan' },
      new AbortController().signal,
      () => operation,
      undefined,
      h.modeSignal,
    );
    await Promise.resolve();
    h.close();

    await expect(pending).rejects.toMatchObject({
      outcome: 'cancelled',
      message: 'Plan approval was cancelled.',
    });
    expect(h.setMode).not.toHaveBeenCalled();
  });

  it('does not claim approval succeeded if switching out of plan mode fails', async () => {
    const h = gateHarness('plan');
    const operation = piPlanOperation({
      getMode: () => h.authority.mode,
      askPlan: async () => ({ behavior: 'allow' }),
      setMode: async () => {
        throw new Error('mode switch failed');
      },
    });

    await expect(
      h.gate.call(
        'call-setmode-fail',
        piPlanTool.name,
        { plan: '# Plan' },
        new AbortController().signal,
        () => operation,
        undefined,
        h.modeSignal,
      ),
    ).rejects.toMatchObject({
      outcome: 'failed',
      message: expect.stringContaining('leaving plan mode failed'),
    });
    expect(h.authority.mode).toBe('plan');
  });

  it('does not overwrite a mode changed manually while the plan card was open', async () => {
    const h = gateHarness('plan');
    const operation = piPlanOperation({
      getMode: () => h.authority.mode,
      askPlan: async () => {
        h.setMode('yolo');
        return { behavior: 'allow' };
      },
      setMode: h.setMode,
    });

    await expect(
      h.gate.call(
        'call-manual-switch',
        piPlanTool.name,
        { plan: '# Plan' },
        new AbortController().signal,
        () => operation,
        undefined,
        h.modeSignal,
      ),
    ).rejects.toMatchObject({
      outcome: 'failed',
      message: 'ExitPlanMode is only available in plan mode.',
    });
    expect(h.authority.mode).toBe('yolo');
    expect(h.setMode).toHaveBeenCalledTimes(1);
    expect(h.setMode).toHaveBeenCalledWith('yolo');
  });

  describe('createPiPlanAsk', () => {
    const sessionId = SessionId.create();
    const tabId = TabId.create();

    it('refuses when there is no active tab, invalid session id, or missing waitForUser', async () => {
      const askPiPlan = jest.fn();
      const noTab = createPiPlanAsk({
        runId: sessionId,
        requestId: 'req-1',
        currentTab: () => undefined,
        waitForUser: (wait) => wait(),
        askPiPlan,
      });
      await expect(
        noTab({ plan: '# Plan' }, new AbortController().signal),
      ).rejects.toMatchObject({
        outcome: 'failed',
        message: 'No active chat tab for this plan approval.',
      });

      const invalidTab = createPiPlanAsk({
        runId: sessionId,
        requestId: 'req-2',
        currentTab: () => 'not-a-uuid',
        waitForUser: (wait) => wait(),
        askPiPlan,
      });
      await expect(
        invalidTab({ plan: '# Plan' }, new AbortController().signal),
      ).rejects.toMatchObject({
        outcome: 'failed',
        message: 'No active chat tab for this plan approval.',
      });

      const noWaiter = createPiPlanAsk({
        runId: sessionId,
        requestId: 'req-3',
        currentTab: () => tabId,
        askPiPlan,
      });
      await expect(
        noWaiter({ plan: '# Plan' }, new AbortController().signal),
      ).rejects.toMatchObject({
        outcome: 'failed',
        message: 'No active chat tab for this plan approval.',
      });

      expect(askPiPlan).not.toHaveBeenCalled();
    });

    it('routes through waitForUser using host-derived sessionId and tabId', async () => {
      let waitCalls = 0;
      const waitForUser: NonNullable<
        Parameters<typeof createPiPlanAsk>[0]['waitForUser']
      > = (wait) => {
        waitCalls += 1;
        return wait();
      };
      const askPiPlan = jest.fn(async () => ({ behavior: 'allow' as const }));
      const ask = createPiPlanAsk({
        runId: sessionId,
        requestId: 'req-ok',
        currentTab: (id) => (id === sessionId ? tabId : undefined),
        waitForUser,
        askPiPlan,
      });
      const signal = new AbortController().signal;

      await expect(ask({ plan: '# Plan' }, signal)).resolves.toEqual({
        behavior: 'allow',
      });
      expect(waitCalls).toBe(1);
      expect(askPiPlan).toHaveBeenCalledWith(
        { plan: '# Plan' },
        'req-ok',
        sessionId,
        signal,
        tabId,
      );
    });
  });

  describe('chat history persistence and reload', () => {
    let home: string;
    let store: PiHistory;
    let nativeId: string;

    beforeEach(() => {
      home = realpathSync(mkdtempSync(join(tmpdir(), 'pi-plan-history-')));
      const dir = join(home, 'journal');
      store = new PiHistory(dir, {
        workspaceId: () => 'workspace-plan',
        modelRevision: () => 'r1',
        redactText: (s) => s,
      });
    });

    afterEach(() => {
      if (nativeId) store.close(nativeId);
      rmSync(home, { recursive: true, force: true });
    });

    it('saves the ExitPlanMode plan in the chat journal and replays it on reload', async () => {
      const cwd = join(home, 'repo');
      mkdirSync(cwd);
      const session = SessionId.create();
      nativeId = randomUUID();
      const request: Request = {
        profile: 'pi',
        runId: session,
        consumer: 'chat',
        policy: { cwd, permission: 'plan' },
        source: {
          sourceId: 'unsloth-local',
          connectionId: 'local',
          keyRevision: 1,
          consentRevision: 1,
        },
        model: 'test-model',
        toolProfile: 'coding',
        approvals: { request: jest.fn() },
      };
      store.create(request, nativeId);
      const op: PiOperation = {
        request,
        nativeId,
        kind: 'prompt',
        turnId: 'turn-plan',
        requestId: 'call-1',
        processGeneration: 1,
        signal: new AbortController().signal,
      };
      const planMarkdown =
        '## Plan\n\n- Inspect read-only files\n- Implement `ExitPlanMode`';
      const ts = '2026-12-22T18:00:00.000Z';

      store.beginTurn(op);
      await store.append(op, {
        type: 'message',
        id: 'u1',
        parentId: null,
        timestamp: ts,
        message: { role: 'user', timestamp: 1, content: 'Make a plan' },
      });
      await store.append(op, {
        type: 'message',
        id: 'a1',
        parentId: 'u1',
        timestamp: ts,
        message: {
          role: 'assistant',
          timestamp: 2,
          api: 'openai-completions',
          provider: 'ptah-relay',
          model: 'test-model',
          stopReason: 'toolUse',
          usage: {
            input: 10,
            output: 20,
            cacheRead: 0,
            cacheWrite: 0,
            totalTokens: 30,
            cost: {
              input: 0,
              output: 0,
              cacheRead: 0,
              cacheWrite: 0,
              total: 0,
            },
          },
          content: [
            {
              type: 'toolCall',
              id: 'tool-exit-plan-1',
              name: piPlanTool.name,
              arguments: { plan: planMarkdown },
            },
          ],
        },
      });
      await store.append(op, {
        type: 'message',
        id: 't1',
        parentId: 'a1',
        timestamp: ts,
        message: {
          role: 'toolResult',
          timestamp: 3,
          toolCallId: 'tool-exit-plan-1',
          toolName: piPlanTool.name,
          isError: false,
          content: [{ type: 'text', text: PI_PLAN_APPROVED_RESULT }],
        },
      });
      store.endTurn(op, 'completed');
      store.close(nativeId);

      const reader = new PiHistory(join(home, 'journal'), 'read-only');
      const snapshot = reader.read({
        session,
        nativeId,
        root: cwd,
        workspace: 'workspace-plan',
      });
      const toolStart = snapshot.stream.find(
        (event) =>
          event.eventType === 'tool_start' && event.toolName === 'ExitPlanMode',
      );
      const toolResult = snapshot.stream.find(
        (event) =>
          event.eventType === 'tool_result' &&
          event.toolCallId === 'tool-exit-plan-1',
      );

      expect(toolStart).toMatchObject({
        eventType: 'tool_start',
        toolCallId: 'tool-exit-plan-1',
        toolName: 'ExitPlanMode',
        toolInput: { plan: planMarkdown },
      });
      expect(toolResult).toMatchObject({
        eventType: 'tool_result',
        toolCallId: 'tool-exit-plan-1',
        isError: false,
        output: PI_PLAN_APPROVED_RESULT,
      });
    });
  });
});

describe('piPlanRequest', () => {
  const other = { type: 'function', function: { name: 'read' } };
  const openTool = { type: 'function', function: { name: 'ExitPlanMode' } };
  const user = { role: 'user', content: 'hello' };

  it.each([
    ['text', 'base', 'base\n\n' + PI_PLAN_MODE_INSTRUCTIONS],
    [
      'blocks',
      [{ type: 'text', text: 'base' }],
      [
        { type: 'text', text: 'base' },
        { type: 'text', text: PI_PLAN_MODE_INSTRUCTIONS },
      ],
    ],
  ])('adds the plan rules to system %s', (_name, content, expected) => {
    const tools = [other, openTool];
    expect(
      piPlanRequest(
        { tools, messages: [{ role: 'developer', content }, user] },
        true,
      ),
    ).toEqual({
      tools,
      messages: [{ role: 'developer', content: expected }, user],
    });
    const anthropic = [{ name: 'read' }, { name: 'ExitPlanMode' }];
    expect(
      piPlanRequest(
        { tools: anthropic, system: content, messages: [user] },
        true,
      ),
    ).toEqual({ tools: anthropic, system: expected, messages: [user] });
  });

  it('removes the plan tool outside plan mode', () => {
    expect(
      piPlanRequest({ tools: [other, openTool], messages: [user] }, false),
    ).toEqual({ tools: [other], messages: [user] });
  });

  it('does not change a request without the plan tool', () => {
    const body = { tools: [other], messages: [user] };
    expect(piPlanRequest(body, true)).toBe(body);
    expect(piPlanRequest({ messages: [user] }, true)).toEqual({
      messages: [user],
    });
  });
});
