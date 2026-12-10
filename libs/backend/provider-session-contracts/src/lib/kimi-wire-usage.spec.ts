import { parseKimiWireUsage } from './kimi-wire-usage';

const header = { type: 'metadata', protocol_version: '1.5' };
const usage = { inputOther: 1, inputCacheRead: 2, inputCacheCreation: 0, output: 3 };
const record = (turnId: number) => [
  { type: 'turn.prompt', agentId: 'main', turnId, promptId: `msg_${turnId}`, time: 100 },
  { type: 'usage.record', agentId: 'main', usageScope: 'turn', time: 101, model: 'm', usage },
  { type: 'turn.ended', agentId: 'main', turnId, time: 103, reason: 'completed' },
  { type: 'prompt.completed', agentId: 'main', promptId: `msg_${turnId}`, time: 104 },
];
const parse = (rows: object[], appended = true) =>
  parseKimiWireUsage(rows.map((row) => JSON.stringify(row)), undefined, appended);

/**
 * The 5-hour quota failure sequence of a real `wire.jsonl` (3 independent
 * turns observed 2026-12-04), with prompt, trace and request ids replaced.
 */
const QUOTA_MESSAGE =
  "429 You've reached your 5-hour usage limit. Your quota will reset when the current 5-hour window ends.";
const QUOTA_WIRE = [
  JSON.stringify({ type: 'metadata', protocol_version: '1.5' }),
  JSON.stringify({
    type: 'turn.prompt', agentId: 'main', turnId: 0,
    promptId: 'msg_fixturequota0000000000000001', time: 100,
  }),
  JSON.stringify({
    type: 'turn.step.interrupted', agentId: 'main', turnId: 0, step: 1,
    reason: 'error', message: `[provider.api_error] ${QUOTA_MESSAGE}`, time: 101,
  }),
  JSON.stringify({
    turnId: 0, outcome: 'failed', errorMessage: '[object Object]',
    type: 'agent.turn.ended', time: 102, kind: 'event',
  }),
  JSON.stringify({
    type: 'turn.ended', agentId: 'main', turnId: 0, reason: 'failed',
    error: {
      code: 'provider.api_error', message: QUOTA_MESSAGE,
      name: 'APIProviderQuotaExhaustedError',
      details: { statusCode: 429, requestId: null, traceId: '00000000000000000000000000000000' },
      retryable: false,
    },
    durationMs: 1743, traceId: '00000000000000000000000000000000', time: 103,
  }),
  JSON.stringify({
    type: 'token_counting.turn_recorded', agentId: 'main', turnId: 0,
    length: 3, tokens: 1553, time: 104,
  }),
  JSON.stringify({
    type: 'prompt.completed', agentId: 'main',
    promptId: 'msg_fixturequota0000000000000001',
    finishedAt: '2026-12-04T19:22:49.599Z', reason: 'failed', time: 105,
  }),
];

describe('parseKimiWireUsage', () => {
  it('skips the previous prompt terminal records that precede the first turn.prompt', async () => {
    const parsed = await parse([
      header,
      { type: 'usage.record', agentId: 'main', usageScope: 'turn', time: 90, model: 'm', usage },
      { type: 'turn.ended', agentId: 'main', turnId: 1, time: 91, reason: 'completed' },
      { type: 'prompt.completed', agentId: 'main', promptId: 'msg_1', time: 92 },
      ...record(2),
    ]);
    expect(parsed).toMatchObject({ prompts: 1, malformed: 0, partial: false });
    expect(parsed.facts).toEqual([expect.objectContaining({ key: 'msg_2', outputTokens: 3, requestCount: 1 })]);
  });

  it.each([
    ['a record after the previous prompt completed', [
      { type: 'prompt.completed', agentId: 'main', promptId: 'msg_1', time: 92 },
      { type: 'turn.ended', agentId: 'main', turnId: 1, time: 93 },
    ]],
    ['a second turn end', [
      { type: 'turn.ended', agentId: 'main', turnId: 1, time: 91 },
      { type: 'turn.ended', agentId: 'main', turnId: 1, time: 92 },
    ]],
    ['usage after the previous turn ended', [
      { type: 'turn.ended', agentId: 'main', turnId: 1, time: 91 },
      { type: 'usage.record', agentId: 'main', usageScope: 'turn', time: 92, model: 'm', usage },
    ]],
    ['terminal records of two different prompts', [
      { type: 'prompt.completed', agentId: 'main', promptId: 'msg_0', time: 91 },
      { type: 'prompt.completed', agentId: 'main', promptId: 'msg_1', time: 92 },
    ]],
    ['a completion without identity', [{ type: 'prompt.completed', agentId: 'main', time: 92 }]],
  ])('counts %s before the first turn.prompt as malformed', async (_name, tail) => {
    const parsed = await parse([header, ...tail, ...record(2)]);
    expect(parsed.malformed).toBe(1);
  });

  it('counts leading terminal records of a whole-file read as malformed', async () => {
    const parsed = await parse([
      header,
      { type: 'prompt.completed', agentId: 'main', promptId: 'msg_1', time: 92 },
      ...record(2),
    ], false);
    expect(parsed.malformed).toBe(1);
    expect(parsed.facts).toHaveLength(1);
  });

  it('still rejects a completion marker that follows a finished turn', async () => {
    const parsed = await parse([
      header,
      ...record(1),
      { type: 'prompt.completed', agentId: 'main', promptId: 'msg_1', time: 105 },
    ]);
    expect(parsed.malformed).toBe(1);
  });

  describe('turn errors', () => {
    it('extracts the provider error of a real 5-hour quota failure', async () => {
      const parsed = await parseKimiWireUsage(QUOTA_WIRE, undefined, false);
      expect(parsed).toMatchObject({ prompts: 1, malformed: 0 });
      expect(parsed.facts).toEqual([]);
      expect(parsed.turnError).toEqual({
        code: 'provider.api_error',
        name: 'APIProviderQuotaExhaustedError',
        statusCode: 429,
        message: QUOTA_MESSAGE,
      });
    });

    it('extracts the same error from an append-cursor read', async () => {
      const parsed = await parseKimiWireUsage(QUOTA_WIRE, undefined, true);
      expect(parsed.turnError?.name).toBe('APIProviderQuotaExhaustedError');
    });

    it('carries no error on a completed turn', async () => {
      const parsed = await parse([header, ...record(1)]);
      expect(parsed.turnError).toBeUndefined();
    });

    it('ignores a malformed error object on turn.ended', async () => {
      const parsed = await parse([
        header,
        { type: 'turn.prompt', agentId: 'main', turnId: 1, promptId: 'msg_1', time: 100 },
        { type: 'turn.ended', agentId: 'main', turnId: 1, time: 103, reason: 'failed',
          error: { code: 42, details: 'nope' } },
        { type: 'prompt.completed', agentId: 'main', promptId: 'msg_1', time: 104, reason: 'failed' },
      ]);
      expect(parsed.malformed).toBe(0);
      expect(parsed.turnError).toBeUndefined();
    });

    it('falls back to the step interruption text when turn.ended has no error', async () => {
      const parsed = await parse([
        header,
        { type: 'turn.prompt', agentId: 'main', turnId: 1, promptId: 'msg_1', time: 100 },
        { type: 'turn.step.interrupted', agentId: 'main', turnId: 1, step: 1,
          reason: 'error', message: 'provider exploded', time: 101 },
        { type: 'turn.ended', agentId: 'main', turnId: 1, time: 103, reason: 'failed' },
        { type: 'prompt.completed', agentId: 'main', promptId: 'msg_1', time: 104, reason: 'failed' },
      ]);
      expect(parsed.turnError).toEqual({ message: 'provider exploded' });
    });

    it('does not fail a completed turn that recorded a step interruption and no usage (M2)', async () => {
      const parsed = await parse([
        header,
        { type: 'turn.prompt', agentId: 'main', turnId: 1, promptId: 'msg_1', time: 100 },
        { type: 'turn.step.interrupted', agentId: 'main', turnId: 1, step: 1,
          reason: 'error', message: 'retried step', time: 101 },
        { type: 'turn.ended', agentId: 'main', turnId: 1, time: 103, reason: 'completed' },
        { type: 'prompt.completed', agentId: 'main', promptId: 'msg_1', time: 104, reason: 'completed' },
      ]);
      expect(parsed.turnError).toBeUndefined();
    });

    it('prefers the structured turn.ended error over the step text', async () => {
      const parsed = await parseKimiWireUsage(QUOTA_WIRE, undefined, false);
      expect(parsed.turnError?.message).toBe(QUOTA_MESSAGE);
      expect(parsed.turnError?.message).not.toContain('[provider.api_error]');
    });

    it('caps and strips the error text', async () => {
      const long = `${'x'.repeat(600)}`;
      const parsed = await parse([
        header,
        { type: 'turn.prompt', agentId: 'main', turnId: 1, promptId: 'msg_1', time: 100 },
        { type: 'turn.ended', agentId: 'main', turnId: 1, time: 103, reason: 'failed',
          error: { message: long } },
        { type: 'prompt.completed', agentId: 'main', promptId: 'msg_1', time: 104, reason: 'failed' },
      ]);
      expect(parsed.turnError?.message).toBe('x'.repeat(500));
    });
  });
});
