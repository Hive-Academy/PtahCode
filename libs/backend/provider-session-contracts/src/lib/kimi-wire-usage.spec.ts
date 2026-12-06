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
});
