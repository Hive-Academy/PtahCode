import { mcpAttachmentObserver } from './mcp-attachment-observer';

describe('MCP attachment attempt attribution', () => {
  afterEach(() => mcpAttachmentObserver.clear());

  it('waits past tools/list responses for initialize', async () => {
    const waiting = mcpAttachmentObserver.waitFor('lane-a', 4888, 1000);
    mcpAttachmentObserver.record({
      agentId: 'lane-a',
      port: 4888,
      method: 'tools/list',
      time: Date.now(),
    });
    expect(mcpAttachmentObserver.get('lane-a', 4888)).toBeUndefined();
    mcpAttachmentObserver.record({
      agentId: 'lane-a',
      port: 4888,
      method: 'tools/list',
      time: Date.now(),
    });
    expect(mcpAttachmentObserver.get('lane-a', 4888)).toBeUndefined();
    mcpAttachmentObserver.record({
      agentId: 'lane-a',
      port: 4888,
      method: 'initialize',
      time: Date.now(),
    });
    expect((await waiting)?.method).toBe('initialize');
  });

  it('releases catalog waiters only after a successful tools/list is recorded', async () => {
    let settled = false;
    const waiting = mcpAttachmentObserver.waitForCatalog('lane-a', 4888, 1000)
      .then((entry) => { settled = true; return entry; });
    mcpAttachmentObserver.record({
      agentId: 'lane-a', port: 4888, method: 'initialize', time: Date.now(),
    });
    await Promise.resolve();
    expect(settled).toBe(false);
    mcpAttachmentObserver.recordCatalog({
      agentId: 'lane-a', port: 4888, method: 'tools/list', time: Date.now(),
    });
    expect((await waiting)?.method).toBe('tools/list');
    expect(mcpAttachmentObserver.get('lane-a', 4888)?.method).toBe('initialize');
  });

  it('releases a pending catalog waiter when its caller aborts', async () => {
    const abort = new AbortController();
    const waiting = mcpAttachmentObserver.waitForCatalog('lane-a', 4888, 1000, abort.signal);
    abort.abort();
    expect(await waiting).toBeUndefined();
    mcpAttachmentObserver.recordCatalog({
      agentId: 'lane-a', port: 4888, method: 'tools/list', time: Date.now(),
    });
    expect((await mcpAttachmentObserver.waitForCatalog('lane-a', 4888, 1000))?.method)
      .toBe('tools/list');
  });

  it('releases catalog waiters when the MCP port closes', async () => {
    const waiting = mcpAttachmentObserver.waitForCatalog('lane-a', 4888, 1000);
    mcpAttachmentObserver.clearPort(4888);
    expect(await waiting).toBeUndefined();
  });

  it('ignores tools/list without a tool count but accepts initialize', () => {
    const time = Date.now();
    mcpAttachmentObserver.record({
      agentId: 'lane-b',
      port: 4888,
      method: 'tools/list',
      time,
    });
    expect(mcpAttachmentObserver.get('lane-b', 4888)).toBeUndefined();
    mcpAttachmentObserver.record({
      agentId: 'lane-b',
      port: 4888,
      method: 'initialize',
      time,
    });
    expect(mcpAttachmentObserver.get('lane-b', 4888)?.method).toBe(
      'initialize',
    );
  });

  it('keeps an authenticated lane observation when the same URL is rejected later', () => {
    mcpAttachmentObserver.recordAttempt({
      agentId: 'lane-a',
      port: 4888,
      reason: 'seen',
      method: 'initialize',
      time: Date.now(),
    });
    mcpAttachmentObserver.recordRejectedAttempt({
      agentId: 'lane-a',
      port: 4888,
      reason: 'forbidden',
      method: 'POST',
      time: Date.now(),
    });
    expect(mcpAttachmentObserver.getAttempt('lane-a', 4888)?.reason).toBe(
      'seen',
    );
  });

  it('retains only 512 rejected attempts', () => {
    for (let index = 0; index < 513; index++)
      mcpAttachmentObserver.recordRejectedAttempt({
        agentId: `lane-${index}`,
        port: 4888,
        reason: 'auth-required',
        method: 'POST',
        time: Date.now(),
      });
    expect(mcpAttachmentObserver.getAttempt('lane-0', 4888)).toBeUndefined();
    expect(mcpAttachmentObserver.getAttempt('lane-512', 4888)?.reason).toBe(
      'auth-required',
    );
  });

  it('falls back to a fresh rejected attempt after an authenticated attempt expires', () => {
    mcpAttachmentObserver.recordAttempt({
      agentId: 'lane-a',
      port: 4888,
      reason: 'seen',
      method: 'initialize',
      time: 0,
    });
    mcpAttachmentObserver.recordRejectedAttempt({
      agentId: 'lane-a',
      port: 4888,
      reason: 'forbidden',
      method: 'POST',
      time: Date.now(),
    });
    expect(mcpAttachmentObserver.getAttempt('lane-a', 4888)?.reason).toBe(
      'forbidden',
    );
  });
});

describe('authenticated main-chat session evidence', () => {
  afterEach(() => mcpAttachmentObserver.clear());

  const key = {
    port: 4888,
    sessionId: 'tab-a',
    workspaceRoot: '/Projects/Ptah/',
    toolProfile: 'coding' as const,
  };

  it('waits for a served catalog for the exact authenticated session', async () => {
    let settled = false;
    const waiting = mcpAttachmentObserver.waitForSessionCatalog(key, 1000)
      .then((evidence) => { settled = true; return evidence; });
    mcpAttachmentObserver.recordSessionEvidence(key, { kind: 'initialize', time: Date.now() });
    mcpAttachmentObserver.recordSessionEvidence(
      { ...key, sessionId: 'other-tab' },
      { kind: 'catalog-served', time: Date.now(), requestedAt: Date.now() },
    );
    await Promise.resolve();
    expect(settled).toBe(false);
    const time = Date.now();
    mcpAttachmentObserver.recordSessionEvidence(key, { kind: 'catalog-served', time, requestedAt: time });
    expect((await waiting)?.catalogServedAt).toBe(time);
    expect((await mcpAttachmentObserver.waitForSessionCatalog(key, 1000))?.catalogServedAt)
      .toBe(time);
  });

  it('releases session catalog waiters on abort, timeout and port close', async () => {
    const abort = new AbortController();
    const aborted = mcpAttachmentObserver.waitForSessionCatalog(key, 1000, abort.signal);
    abort.abort();
    expect(await aborted).toBeUndefined();
    expect(await mcpAttachmentObserver.waitForSessionCatalog(key, 1)).toBeUndefined();
    const closed = mcpAttachmentObserver.waitForSessionCatalog(key, 1000);
    mcpAttachmentObserver.clearPort(key.port);
    expect(await closed).toBeUndefined();
  });

  it.each(['clearPort', 'clear'] as const)(
    'settles session catalog waiters immediately on %s, not at the timeout',
    async (teardown) => {
      jest.useFakeTimers();
      try {
        let settled = false;
        const waiting = mcpAttachmentObserver
          .waitForSessionCatalog({ ...key, credentialSubject: 'codex-chat:a' }, 15_000)
          .then((evidence) => { settled = true; return evidence; });
        if (teardown === 'clearPort') mcpAttachmentObserver.clearPort(key.port);
        else mcpAttachmentObserver.clear();
        await Promise.resolve();
        await Promise.resolve();
        expect(settled).toBe(true);
        expect(await waiting).toBeUndefined();
        expect(jest.getTimerCount()).toBe(0);
      } finally {
        jest.useRealTimers();
      }
    },
  );

  it('does not reuse a catalog from an older attachment to the same tab', async () => {
    const oldTime = Date.now() - 100;
    mcpAttachmentObserver.recordSessionEvidence(key, {
      kind: 'catalog-served', time: oldTime, requestedAt: oldTime,
    });
    let settled = false;
    const waiting = mcpAttachmentObserver.waitForSessionCatalog(key, 1000, undefined, oldTime + 1)
      .then((evidence) => { settled = true; return evidence; });
    await Promise.resolve();
    expect(settled).toBe(false);
    const newTime = Date.now();
    mcpAttachmentObserver.recordSessionEvidence(key, {
      kind: 'catalog-served', time: newTime, requestedAt: oldTime,
    });
    await Promise.resolve();
    expect(settled).toBe(false);
    mcpAttachmentObserver.recordSessionEvidence(key, {
      kind: 'catalog-served', time: newTime + 1, requestedAt: newTime,
    });
    expect((await waiting)?.catalogServedAt).toBe(newTime + 1);
    expect((await mcpAttachmentObserver.waitForSessionCatalog(key, 1000, undefined, oldTime + 1))?.catalogRequestedAt)
      .toBe(newTime);
  });

  it('isolates two openings of the same tab even when request timestamps are equal', async () => {
    const time = Date.now();
    const oldOpening = { ...key, credentialSubject: 'codex-chat:old' };
    const newOpening = { ...key, credentialSubject: 'codex-chat:new' };
    let settled = false;
    const waiting = mcpAttachmentObserver.waitForSessionCatalog(newOpening, 1000, undefined, time + 100)
      .then((evidence) => { settled = true; return evidence; });

    mcpAttachmentObserver.recordSessionEvidence(oldOpening, {
      kind: 'catalog-served', time, requestedAt: time,
    });
    await Promise.resolve();
    expect(settled).toBe(false);
    expect(mcpAttachmentObserver.getSessionEvidence(newOpening)).toBeUndefined();

    mcpAttachmentObserver.recordSessionEvidence(newOpening, {
      kind: 'catalog-served', time, requestedAt: time,
    });
    expect((await waiting)?.credentialSubject).toBe('codex-chat:new');
  });

  it('keeps handshake, catalog served, and tool-call outcomes separate', () => {
    const time = Date.now();
    mcpAttachmentObserver.recordSessionEvidence(key, { kind: 'initialize', time });
    expect(mcpAttachmentObserver.getSessionEvidence(key)).toMatchObject({
      initializedAt: time,
      workspaceRoot: '/projects/ptah',
    });
    expect(mcpAttachmentObserver.getSessionEvidence(key)?.catalogServedAt).toBeUndefined();
    mcpAttachmentObserver.recordSessionEvidence(key, {
      kind: 'catalog-served', time: time + 1, requestedAt: time,
    });
    mcpAttachmentObserver.recordSessionEvidence(key, {
      kind: 'tool-call', time: time + 2, outcome: 'denied', category: 'ptah',
    });
    expect(mcpAttachmentObserver.getSessionEvidence(key)).toMatchObject({
      initializedAt: time,
      catalogServedAt: time + 1,
      catalogRequestedAt: time,
      lastToolCall: { time: time + 2, outcome: 'denied' },
    });
  });

  it('isolates port, session, workspace, and profile and clears a closed port', () => {
    const time = Date.now();
    mcpAttachmentObserver.recordSessionEvidence(key, { kind: 'initialize', time });
    expect(mcpAttachmentObserver.getSessionEvidence({ ...key, port: 4889 })).toBeUndefined();
    expect(mcpAttachmentObserver.getSessionEvidence({ ...key, sessionId: 'tab-b' })).toBeUndefined();
    expect(mcpAttachmentObserver.getSessionEvidence({ ...key, workspaceRoot: '/projects/other' })).toBeUndefined();
    expect(mcpAttachmentObserver.getSessionEvidence({ ...key, toolProfile: 'apps' })).toBeUndefined();
    expect(mcpAttachmentObserver.getSessionEvidence({ ...key, workspaceRoot: '/projects/ptah' })?.initializedAt).toBe(time);
    mcpAttachmentObserver.recordSessionEvidence({ ...key, port: 4889 }, { kind: 'initialize', time });
    mcpAttachmentObserver.clearPort(4888);
    expect(mcpAttachmentObserver.getSessionEvidence(key)).toBeUndefined();
    expect(mcpAttachmentObserver.getSessionEvidence({ ...key, port: 4889 })).toBeDefined();
  });

  it('expires evidence and caps independent sessions at 512', () => {
    mcpAttachmentObserver.recordSessionEvidence(key, { kind: 'initialize', time: 0 });
    expect(mcpAttachmentObserver.getSessionEvidence(key)).toBeUndefined();
    const time = Date.now();
    for (let index = 0; index < 513; index++) {
      mcpAttachmentObserver.recordSessionEvidence(
        { ...key, sessionId: `tab-${index}` },
        { kind: 'initialize', time },
      );
    }
    expect(mcpAttachmentObserver.getSessionEvidence({ ...key, sessionId: 'tab-0' })).toBeUndefined();
    expect(mcpAttachmentObserver.getSessionEvidence({ ...key, sessionId: 'tab-512' })).toBeDefined();
  });
});
