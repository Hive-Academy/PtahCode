import {
  appendFileSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import {
  captureKimiWireCursor,
  readKimiNativeTurnUsage,
} from './kimi-native-turn-usage';

const SESSION_ID = 'session_2f4a6b8c-0d1e-4f5a-9b8c-7d6e5f4a3b2c';
const HEADER = { type: 'metadata', protocol_version: '1.5' };
const QUOTA_MESSAGE =
  "429 You've reached your 5-hour usage limit. Your quota will reset when the current 5-hour window ends.";

const jsonl = (rows: object[]) =>
  rows.map((row) => JSON.stringify(row)).join('\n') + '\n';

/** The sanitised 5-hour quota failure sequence of a real wire.jsonl. */
const quotaTurn = (turnId: number, promptId: string, time: number): object[] => [
  { type: 'turn.prompt', agentId: 'main', turnId, promptId, time },
  {
    type: 'turn.step.interrupted', agentId: 'main', turnId, step: 1,
    reason: 'error', message: `[provider.api_error] ${QUOTA_MESSAGE}`, time: time + 1,
  },
  {
    turnId, outcome: 'failed', errorMessage: '[object Object]',
    type: 'agent.turn.ended', time: time + 2, kind: 'event',
  },
  {
    type: 'turn.ended', agentId: 'main', turnId, reason: 'failed',
    error: {
      code: 'provider.api_error', message: QUOTA_MESSAGE,
      name: 'APIProviderQuotaExhaustedError',
      details: { statusCode: 429, requestId: null, traceId: '00000000000000000000000000000000' },
      retryable: false,
    },
    durationMs: 1743, traceId: '00000000000000000000000000000000', time: time + 3,
  },
  {
    type: 'prompt.completed', agentId: 'main', promptId,
    finishedAt: '2026-12-04T19:22:49.599Z', reason: 'failed', time: time + 4,
  },
];

const completedTurn = (turnId: number, promptId: string, time: number): object[] => [
  { type: 'turn.prompt', agentId: 'main', turnId, promptId, time },
  {
    type: 'usage.record', agentId: 'main', usageScope: 'turn', time: time + 1,
    model: 'kimi-code/kimi-for-coding',
    usage: { inputOther: 74, inputCacheRead: 33978, inputCacheCreation: 0, output: 46 },
  },
  { type: 'turn.ended', agentId: 'main', turnId, time: time + 2, reason: 'completed' },
  { type: 'prompt.completed', agentId: 'main', promptId, time: time + 3, reason: 'completed' },
];

describe('readKimiNativeTurnUsage', () => {
  let home: string;
  let wire: string;

  beforeEach(() => {
    home = mkdtempSync(join(tmpdir(), 'ptah-kimi-native-'));
    wire = join(
      home, 'sessions', 'wd_worktree_0123456789ab', SESSION_ID, 'agents', 'main', 'wire.jsonl',
    );
    mkdirSync(dirname(wire), { recursive: true });
    writeFileSync(wire, jsonl([HEADER]));
  });

  afterEach(() => {
    rmSync(home, { recursive: true, force: true });
  });

  const cursor = async () => {
    const captured = await captureKimiWireCursor(
      SESSION_ID, '/workspace/root', { KIMI_CODE_HOME: home }, new AbortController().signal,
    );
    if (!captured) throw new Error('expected a wire cursor');
    return captured;
  };

  it('returns the provider error of a quota-failed turn without waiting out the settle window', async () => {
    const captured = await cursor();
    appendFileSync(wire, jsonl(quotaTurn(0, 'msg_quota', 100)));

    const outcome = await readKimiNativeTurnUsage(
      captured, undefined, new AbortController().signal, 60_000,
    );

    expect(outcome).toEqual({
      reason: 'turn-failed',
      error: {
        code: 'provider.api_error',
        name: 'APIProviderQuotaExhaustedError',
        statusCode: 429,
        message: QUOTA_MESSAGE,
      },
    });
  });

  it('keeps reading usage of a completed turn', async () => {
    const captured = await cursor();
    appendFileSync(wire, jsonl(completedTurn(0, 'msg_ok', 100)));

    const outcome = await readKimiNativeTurnUsage(
      captured, undefined, new AbortController().signal, 50,
    );

    expect(outcome).toEqual({
      usage: {
        model: 'kimi-code/kimi-for-coding',
        inputTokens: 74,
        cacheReadTokens: 33978,
        cacheWriteTokens: 0,
        outputTokens: 46,
      },
    });
  });

  it('reports a failed turn without a recorded error as turn-incomplete', async () => {
    const captured = await cursor();
    appendFileSync(wire, jsonl([
      { type: 'turn.prompt', agentId: 'main', turnId: 0, promptId: 'msg_fail', time: 100 },
      { type: 'turn.ended', agentId: 'main', turnId: 0, time: 101, reason: 'failed' },
      { type: 'prompt.completed', agentId: 'main', promptId: 'msg_fail', time: 102, reason: 'failed' },
    ]));

    const outcome = await readKimiNativeTurnUsage(
      captured, undefined, new AbortController().signal, 50,
    );

    expect(outcome).toEqual({ reason: 'turn-incomplete' });
  });
});
