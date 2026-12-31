/**
 * LaneLimitLookupService (TASK_2026_596, Component 10; F41, Req 5.4).
 *
 * One slow reader costs only its own lane ("limit lookup timed out"); a
 * throwing read is `failed`; the lookup never rejects; a run's recorded owner
 * wins over the lane rule; the lane's model scope narrows the owner's limits;
 * a Ptah CLI lane without an owner rule reads the owner its last run carried.
 */
import 'reflect-metadata';
import {
  mkdirSync,
  mkdtempSync,
  rmSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  ProviderOwnerResolver,
  cliStoreOwnerKey,
} from '@ptah-extension/auth-providers';
import type { ClaudeAccountNamedRoute } from '@ptah-extension/auth-providers-tokens';
import * as laneSpawn from '../cli-adapters/provider-session/lane-acp-spawn';
import { createMockLogger } from '@ptah-extension/shared/testing';
import type { Logger } from '@ptah-extension/vscode-core';
import type {
  PlanLimitOwnerSnapshot,
  PlanLimitWindow,
  QuotaOwnerRef,
} from '@ptah-extension/shared';
import type {
  PlanLimitLedgerOwnerSnapshot,
  PlanOwnerTarget,
} from '@ptah-extension/auth-providers';
import { copilotLaneOwner, LaneOwnerResolver } from './lane-owner.resolver';
import {
  LaneLimitLookupService,
  laneRouteFingerprint,
  type LaneLimitLedger,
  type LaneLimitOwnerRules,
  type LaneLimitSnapshots,
} from './lane-limit-lookup.service';

const owner = (
  providerId: string,
  identityKind: QuotaOwnerRef['identityKind'],
  suffix: string,
): QuotaOwnerRef => ({
  providerId,
  identityKind,
  key: `${providerId}#${identityKind}:${suffix.padEnd(16, '0')}`,
  label: `${providerId} owner`,
});

const CODEX = owner('openai-codex', 'account', 'c0de');
const OPENCODE = owner('opencode', 'cli-store', '0c0d');
const ANTIGRAVITY = owner('antigravity', 'cli-store', 'a9a9');
const OLLAMA = owner('ollama-cloud', 'credential', '011a');
const KIMI = owner('kimi', 'cli-store', 'c1c1');
const CLAUDE_RUN = owner('anthropic', 'account', 'aaaa');

function snapshot(
  ownerRef: QuotaOwnerRef,
  windows: PlanLimitWindow[] = [],
): PlanLimitOwnerSnapshot {
  return {
    owner: ownerRef,
    status: 'available',
    windowSetEstablished: false,
    windows,
    ownerEvidence: [],
  };
}

interface Harness {
  service: LaneLimitLookupService;
  rules: jest.Mocked<LaneLimitOwnerRules>;
  snapshots: { getOwnerSnapshot: jest.Mock };
  ledger: jest.Mocked<LaneLimitLedger>;
}

function createHarness(
  getOwnerSnapshot: (
    target: PlanOwnerTarget,
    options?: { signal?: AbortSignal },
  ) => Promise<PlanLimitOwnerSnapshot>,
): Harness {
  const rules = {
    resolveOwnerForLane: jest.fn(async (cli: string) =>
      cli === 'codex'
        ? CODEX
        : cli === 'opencode'
          ? OPENCODE
          : cli === 'antigravity'
            ? ANTIGRAVITY
            : cli === 'claude'
              ? CLAUDE_RUN
              : undefined,
    ),
    ownerForPtahCliKey: jest.fn(async () => OLLAMA),
    lastLaneOwner: jest.fn(() => undefined),
  } as unknown as jest.Mocked<LaneLimitOwnerRules>;
  const snapshots = { getOwnerSnapshot: jest.fn(getOwnerSnapshot) };
  const ledger = {
    snapshotFor: jest.fn(
      (): PlanLimitLedgerOwnerSnapshot | undefined => undefined,
    ),
  } as unknown as jest.Mocked<LaneLimitLedger>;
  const service = new LaneLimitLookupService(
    createMockLogger() as unknown as Logger,
    rules,
    snapshots as unknown as LaneLimitSnapshots,
    ledger,
  );
  return { service, rules, snapshots, ledger };
}

describe('list-only CLI fallback and no-source CLIs', () => {
  it('marks a Claude CLI lane at limit from the ledger, without a live session read', async () => {
    const h = createHarness(async () => {
      throw new Error('a Claude lane without a session must not be read');
    });
    const reset = Date.now() + 60_000;
    h.ledger.snapshotFor.mockImplementation((key: string) =>
      key === CLAUDE_RUN.key
        ? {
            owner: CLAUDE_RUN,
            windows: [],
            ownerEvidence: [
              {
                observedAt: Date.now(),
                source: 'error-derived',
                resetsAt: reset,
              },
            ],
          }
        : undefined,
    );

    const [limit] = await h.service.lookup([{ cli: 'claude' }]);

    expect(h.rules.resolveOwnerForLane).toHaveBeenCalledWith(
      'claude',
      undefined,
    );
    expect(limit.lookup).toBe('ok');
    expect(limit.owner).toEqual(CLAUDE_RUN);
    expect(limit.state.state).toBe('at-limit');
    expect(h.snapshots.getOwnerSnapshot).not.toHaveBeenCalled();
  });

  it('returns spend owners without probing or reading plan windows for either API representation', async () => {
    const h = createHarness(async (target) => snapshot(target.ownerRef));
    const api = owner('codex-api', 'unknown', 'abcd');
    h.rules.resolveOwnerForLane.mockResolvedValue(api);
    const rows = await h.service.lookup([
      { cli: 'codex-api' },
      { cli: 'codex-api', quotaOwner: CODEX },
      { cli: 'codex-api', quotaOwner: api },
      {
        cli: 'codex',
        providerId: 'codex-api',
        nativeConnectionId: 'openai-codex',
      },
    ]);
    expect(rows.map((row) => row.owner)).toEqual([api, api, api, api]);
    expect(rows.every((row) => row.snapshot === undefined)).toBe(true);
    expect(h.snapshots.getOwnerSnapshot).not.toHaveBeenCalled();
    expect(h.ledger.snapshotFor).not.toHaveBeenCalled();
  });

  it('keeps a recorded API home isolated when the connection is absent or conflicts', async () => {
    const h = createHarness(async (target) => snapshot(target.ownerRef));
    const api = owner('codex-api', 'unknown', 'abcd');
    const [recorded, conflict] = await h.service.lookup([
      { cli: 'codex', quotaOwner: api },
      { cli: 'codex', providerId: 'openai-codex', quotaOwner: api },
    ]);
    expect(recorded.owner).toEqual(api);
    expect(conflict.lookup).toBe('no-owner');
    expect(h.rules.resolveOwnerForLane).not.toHaveBeenCalled();
    expect(h.snapshots.getOwnerSnapshot).not.toHaveBeenCalled();
  });

  it('projects Codex API without reading a cached ChatGPT plan and preserves sign-in lookup', async () => {
    const h = createHarness(async (target) => snapshot(target.ownerRef));
    const api = owner('codex-api', 'unknown', 'abcd');
    h.rules.resolveOwnerForLane.mockResolvedValueOnce(api);
    const [apiRow, planRow] = await h.service.lookup([
      { cli: 'codex', providerId: 'codex-api', quotaOwner: CODEX },
      { cli: 'codex', providerId: 'openai-codex' },
    ]);
    expect(h.rules.resolveOwnerForLane).toHaveBeenCalledWith(
      'codex',
      undefined,
      'codex-api',
    );
    expect(apiRow.owner).toEqual(api);
    expect(apiRow.snapshot).toBeUndefined();
    expect(planRow.snapshot?.owner).toEqual(CODEX);
    expect(h.snapshots.getOwnerSnapshot).toHaveBeenCalledTimes(1);
  });

  it('uses only the launch credential for Gemini API and never reads CLI limits', async () => {
    const h = createHarness(async (target) => snapshot(target.ownerRef));
    const credential = owner('gemini-api', 'credential', 'abcd');
    h.rules.resolveOwnerForLane
      .mockResolvedValueOnce(undefined)
      .mockResolvedValueOnce(credential);
    const row = {
      cli: 'antigravity',
      nativeConnectionId: 'gemini-api',
    } as const;
    const [missing, launched] = await h.service.lookup([
      row,
      { ...row, quotaOwner: credential },
    ]);
    expect(h.rules.resolveOwnerForLane).toHaveBeenCalledWith(
      'antigravity',
      undefined,
      'gemini-api',
      undefined,
    );
    expect(h.rules.resolveOwnerForLane).toHaveBeenCalledWith(
      'antigravity',
      undefined,
      'gemini-api',
      credential,
    );
    expect(missing.lookup).toBe('no-owner');
    expect(launched.owner).toEqual(credential);
    expect(launched.snapshot).toBeUndefined();
    expect(h.rules.lastLaneOwner).not.toHaveBeenCalled();
    expect(h.snapshots.getOwnerSnapshot).not.toHaveBeenCalled();
  });

  it('forwards the flag only on explicit lookup opt-in', async () => {
    const h = createHarness(async (target) => snapshot(target.ownerRef));
    await h.service.lookup([{ cli: 'antigravity' }]);
    expect(h.snapshots.getOwnerSnapshot).toHaveBeenLastCalledWith(
      expect.anything(),
      expect.objectContaining({ allowCliFallback: false }),
    );
    await h.service.lookup([{ cli: 'antigravity' }], {
      allowCliFallback: true,
    });
    expect(h.snapshots.getOwnerSnapshot).toHaveBeenLastCalledWith(
      expect.anything(),
      expect.objectContaining({ allowCliFallback: true }),
    );
  });
  it.each(['copilot', 'cursor', 'pi', 'grok'] as const)(
    '%s has a typed status without a read',
    async (cli) => {
      const h = createHarness(async (target) => snapshot(target.ownerRef));
      const [result] = await h.service.lookup([{ cli }]);
      expect(result.snapshot?.status).toBe('no-usage-source');
      expect(result.state.state).toBe('unknown');
      expect(h.snapshots.getOwnerSnapshot).not.toHaveBeenCalled();
    },
  );
});
describe('LaneLimitLookupService', () => {
  it('reads the shared unknown Copilot owner through its synthetic key, never the shared key', async () => {
    const shared = copilotLaneOwner();
    const h = createHarness(async (target) => snapshot(target.ownerRef));
    h.rules.resolveOwnerForLane.mockResolvedValue(shared);
    h.ledger.snapshotFor.mockImplementation((key) => {
      if (key === shared.key) {
        throw new Error('shared Copilot owner must not reach the ledger');
      }
      return undefined;
    });

    const results = await h.service.lookup([
      { cli: 'copilot' },
      { cli: 'copilot', quotaOwner: shared },
    ]);

    for (const result of results) {
      expect(result.snapshot).toMatchObject({
        status: 'no-usage-source',
        ownerEvidence: [],
      });
      expect(result.owner?.key).not.toBe(shared.key);
      expect(result.state.state).toBe('unknown');
    }
    expect(h.ledger.snapshotFor).toHaveBeenCalledTimes(2);
    expect(h.ledger.snapshotFor).toHaveBeenCalledWith(
      'copilot#unknown:no-usage-source',
    );
    expect(h.ledger.snapshotFor).not.toHaveBeenCalledWith(shared.key);
  });

  describe('U9: synthetic no-usage-source snapshots carry ledger evidence', () => {
    const mark = (now: number) => ({
      observedAt: now,
      source: 'error-derived' as const,
      resetsAt: now + 60_000,
    });

    it('grok with no owner: the ledger evidence under the synthetic key shows up', async () => {
      const now = Date.now();
      const h = createHarness(async (target) => snapshot(target.ownerRef));
      h.ledger.snapshotFor.mockImplementation((key) =>
        key === 'grok#unknown:no-usage-source'
          ? {
              owner: owner('grok', 'unknown', 'x'),
              windows: [],
              ownerEvidence: [mark(now)],
            }
          : undefined,
      );

      const [result] = await h.service.lookup([{ cli: 'grok' }]);

      expect(h.snapshots.getOwnerSnapshot).not.toHaveBeenCalled();
      expect(h.ledger.snapshotFor).toHaveBeenCalledWith(
        'grok#unknown:no-usage-source',
      );
      expect(result.owner?.key).toBe('grok#unknown:no-usage-source');
      expect(result.snapshot).toMatchObject({
        status: 'no-usage-source',
        windowSetEstablished: false,
        ownerEvidence: [mark(now)],
      });
      expect(result.state.state).toBe('at-limit');
    });

    it('the shared Copilot placeholder: the ledger evidence under the synthetic key shows up', async () => {
      const now = Date.now();
      const h = createHarness(async (target) => snapshot(target.ownerRef));
      h.rules.resolveOwnerForLane.mockResolvedValue(copilotLaneOwner());
      h.ledger.snapshotFor.mockImplementation((key) =>
        key === 'copilot#unknown:no-usage-source'
          ? {
              owner: owner('copilot', 'unknown', 'x'),
              windows: [],
              ownerEvidence: [mark(now)],
            }
          : undefined,
      );

      const [result] = await h.service.lookup([{ cli: 'copilot' }]);

      expect(result.snapshot).toMatchObject({
        status: 'no-usage-source',
        ownerEvidence: [mark(now)],
      });
      expect(result.state.state).toBe('at-limit');
    });

    it.each(['cursor', 'pi'] as const)(
      '%s with no owner reads its synthetic ledger key',
      async (cli) => {
        const h = createHarness(async (target) => snapshot(target.ownerRef));

        const [result] = await h.service.lookup([{ cli }]);

        expect(h.ledger.snapshotFor).toHaveBeenCalledWith(
          `${cli}#unknown:no-usage-source`,
        );
        expect(result.snapshot).toMatchObject({
          status: 'no-usage-source',
          windows: [],
          ownerEvidence: [],
        });
        expect(result.state.state).toBe('unknown');
      },
    );
  });

  describe('U8: refresh', () => {
    it('forwards refresh:true to every snapshot read', async () => {
      const h = createHarness(async (target) => snapshot(target.ownerRef));

      await h.service.lookup(
        [{ cli: 'codex' }, { cli: 'antigravity' }, { cli: 'opencode' }],
        { refresh: true, allowCliFallback: true },
      );

      expect(h.snapshots.getOwnerSnapshot).toHaveBeenCalledTimes(3);
      for (const [, options] of h.snapshots.getOwnerSnapshot.mock.calls) {
        expect(options).toEqual({
          signal: expect.any(AbortSignal),
          allowCliFallback: true,
          refresh: true,
        });
      }
    });

    it('forwards background to the snapshot read', async () => {
      const h = createHarness(async (target) => snapshot(target.ownerRef));
      await h.service.lookup([{ cli: 'codex' }], { background: true });
      expect(h.snapshots.getOwnerSnapshot).toHaveBeenCalledWith(
        expect.anything(),
        expect.objectContaining({ background: true }),
      );
    });

    it('forwards an explicit refresh:false and omits the key when not set', async () => {
      const h = createHarness(async (target) => snapshot(target.ownerRef));

      await h.service.lookup([{ cli: 'codex' }], { refresh: false });
      expect(h.snapshots.getOwnerSnapshot).toHaveBeenLastCalledWith(
        expect.anything(),
        expect.objectContaining({ refresh: false }),
      );

      await h.service.lookup([{ cli: 'codex' }], { allowCliFallback: true });
      const [, options] = h.snapshots.getOwnerSnapshot.mock.calls[1];
      expect(options).not.toHaveProperty('refresh');
    });
  });

  it('surfaces a no-meter mark only for the supplied, resolved or remembered owner', async () => {
    const marked = owner('copilot-cli', 'account', 'a');
    const other = owner('copilot-cli', 'account', 'b');
    const markedRun = owner('copilot-cli', 'unknown', 'run1');
    const otherRun = owner('copilot-cli', 'unknown', 'run2');
    const h = createHarness(async (target) => snapshot(target.ownerRef));
    const now = Date.now();
    h.ledger.snapshotFor.mockImplementation((key) => {
      const owner = [marked, markedRun].find(
        (candidate) => candidate.key === key,
      );
      return (
        owner && {
          owner,
          windows: [],
          ownerEvidence: [
            {
              observedAt: now,
              source: 'error-derived',
              resetsAt: now + 60_000,
            },
          ],
        }
      );
    });
    h.rules.resolveOwnerForLane.mockResolvedValue(otherRun);
    h.rules.lastLaneOwner.mockReturnValue(marked);

    const results = await h.service.lookup([
      { cli: 'copilot', quotaOwner: marked },
      { cli: 'copilot', quotaOwner: other },
      { cli: 'copilot', quotaOwner: markedRun },
      { cli: 'copilot', quotaOwner: otherRun },
      { cli: 'copilot' },
    ]);
    expect(results.map((result) => result.snapshot?.status)).toEqual(
      Array(5).fill('no-usage-source'),
    );
    expect(results.map((result) => result.state.state)).toEqual([
      'at-limit',
      'unknown',
      'at-limit',
      'unknown',
      'at-limit',
    ]);
    expect(h.rules.lastLaneOwner).toHaveBeenCalledWith({ cli: 'copilot' });

    h.rules.resolveOwnerForLane.mockResolvedValue(marked);
    h.rules.lastLaneOwner.mockReturnValue(other);
    const [resolved] = await h.service.lookup([{ cli: 'copilot' }]);
    expect(resolved.owner).toEqual(marked);
    expect(resolved.state.state).toBe('at-limit');
    expect(h.snapshots.getOwnerSnapshot).not.toHaveBeenCalled();
  });

  it('applies a recorded failure to its pool and leaves the sibling pool unmarked', async () => {
    const now = Date.now();
    const h = createHarness(async (target) => ({
      ...snapshot(target.ownerRef),
      ownerEvidence: [
        {
          observedAt: now,
          source: 'error-derived',
          modelScope: 'antigravity/gemini',
          resetsAt: now + 60_000,
        },
      ],
    }));

    const [gemini, claude] = await h.service.lookup([
      { cli: 'antigravity', model: 'gemini-2.5-pro' },
      { cli: 'antigravity', model: 'claude-sonnet-4.5' },
    ]);

    expect(gemini.state.state).toBe('at-limit');
    expect(claude.state.state).toBe('unknown');
  });

  it('honors remembered pool evidence until reset', async () => {
    const now = Date.now();
    const h = createHarness(async () => ({
      ...snapshot(ANTIGRAVITY),
      ownerEvidence: [
        {
          source: 'error-derived',
          observedAt: now,
          resetsAt: now + 60000,
          modelScope: 'claude-gpt',
        },
      ],
    }));
    const [claude, gemini] = await h.service.lookup([
      { cli: 'antigravity', model: 'claude-opus-5-5-medium' },
      { cli: 'antigravity', model: 'gemini-4-neon-high' },
    ]);
    expect(claude.state.state).toBe('at-limit');
    expect(gemini.state.state).not.toBe('at-limit');
  });

  it('applies Antigravity grouped limits and remembered evidence to the matching pool', async () => {
    const now = Date.now();
    const windows: PlanLimitWindow[] = [
      {
        key: 'other:agy-weekly',
        kind: 'weekly',
        label: 'Weekly',
        group: 'Claude and GPT models',
        used: { kind: 'percent', percent: 100 },
        usedSource: 'provider-unofficial',
        resetsAt: now + 60000,
        observedAt: now,
      },
    ];
    const h = createHarness(async () => snapshot(ANTIGRAVITY, windows));
    const [claude, gemini] = await h.service.lookup([
      { cli: 'antigravity', model: 'claude-opus-5-5-medium' },
      { cli: 'antigravity', model: 'gemini-4-neon-high' },
    ]);
    expect(claude.state.state).toBe('at-limit');
    expect(gemini.state.state).not.toBe('at-limit');
  });
  it('ignores unknown Antigravity groups for mapped pools', async () => {
    const now = Date.now();
    const windows: PlanLimitWindow[] = [
      {
        key: 'other:agy-weekly',
        kind: 'weekly',
        label: 'Weekly',
        group: 'Image models',
        used: { kind: 'percent', percent: 100 },
        usedSource: 'provider-unofficial',
        resetsAt: now + 60000,
        observedAt: now,
      },
    ];
    const h = createHarness(async () => snapshot(ANTIGRAVITY, windows));
    const [claude, gemini] = await h.service.lookup([
      { cli: 'antigravity', model: 'claude-opus-5-5-medium' },
      { cli: 'antigravity', model: 'gemini-4-neon-high' },
    ]);
    expect(claude.state.state).not.toBe('at-limit');
    expect(gemini.state.state).not.toBe('at-limit');
  });
  it('uses the real Grok owner for session reads and recorded limits', async () => {
    const grok = owner('grok', 'cli-store', 'a11c');
    const h = createHarness(async (target) => ({
      ...snapshot(target.ownerRef),
      status: 'no-usage-source',
    }));
    h.rules.resolveOwnerForLane.mockResolvedValue(grok);

    const [result] = await h.service.lookup([
      { cli: 'grok', cliSessionId: 'session1' },
    ]);

    expect(h.snapshots.getOwnerSnapshot).toHaveBeenCalledWith(
      expect.objectContaining({ ownerRef: grok, cliSessionId: 'session1' }),
      expect.anything(),
    );
    expect(result.snapshot).toMatchObject({
      owner: grok,
      status: 'no-usage-source',
    });
  });

  it('gives a signed-out Grok lane no usage source, not a service failure', async () => {
    const grok = owner('grok', 'cli-store', 'a11c');
    const h = createHarness(async (target) => ({
      ...snapshot(target.ownerRef),
      status: 'no-usage-source',
      statusReason: 'cli-not-signed-in',
    }));
    h.rules.resolveOwnerForLane.mockResolvedValue(grok);

    const [result] = await h.service.lookup([
      { cli: 'grok', cliSessionId: 'session1' },
    ]);

    expect(result.snapshot).toMatchObject({
      owner: grok,
      status: 'no-usage-source',
      statusReason: 'cli-not-signed-in',
    });
  });

  it('reads the Kimi CLI-store owner through the plan-usage reader before a run', async () => {
    const h = createHarness(async (target) => snapshot(target.ownerRef));
    h.rules.resolveOwnerForLane.mockResolvedValue(KIMI);

    const [result] = await h.service.lookup([{ cli: 'kimi' }]);

    expect(h.rules.resolveOwnerForLane).toHaveBeenCalledWith('kimi', undefined);
    expect(h.snapshots.getOwnerSnapshot).toHaveBeenCalledWith(
      { providerId: 'kimi', ownerRef: KIMI },
      expect.objectContaining({ signal: expect.any(AbortSignal) }),
    );
    expect(result).toMatchObject({ lookup: 'ok', owner: KIMI });
    expect(result.snapshot?.status).toBe('available');
    expect(h.rules.ownerForPtahCliKey).not.toHaveBeenCalled();
    expect(h.rules.lastLaneOwner).not.toHaveBeenCalled();
  });
  afterEach(() => {
    jest.useRealTimers();
  });

  it('F41: a reader slower than the deadline times out only its own lane', async () => {
    jest.useFakeTimers();
    let slowSignal: AbortSignal | undefined;
    const { service } = createHarness((target, options) => {
      if (target.providerId === 'opencode') {
        slowSignal = options?.signal;
        return new Promise(() => undefined);
      }
      return Promise.resolve(snapshot(target.ownerRef));
    });

    const pending = service.lookup([
      { cli: 'codex' as const },
      { cli: 'antigravity' as const },
      { cli: 'opencode' as const },
    ]);
    // The fast lanes settle on their own; only then does the deadline pass.
    for (let i = 0; i < 20; i++) await Promise.resolve();
    jest.advanceTimersByTime(2_999);
    for (let i = 0; i < 20; i++) await Promise.resolve();
    jest.advanceTimersByTime(1);
    const results = await pending;

    expect(results.map((r) => r.lookup)).toEqual(['ok', 'ok', 'timeout']);
    expect(results[2].state).toEqual({
      state: 'unknown',
      reasons: [{ kind: 'lookup-failed', failure: 'timed-out' }],
      windows: [],
    });
    expect(results[0].snapshot?.owner).toEqual(CODEX);
    expect(results[1].snapshot?.owner).toEqual(ANTIGRAVITY);
    // The read still waiting is released once the deadline has passed.
    expect(slowSignal?.aborted).toBe(true);
  });

  it('honours a custom deadline', async () => {
    jest.useFakeTimers();
    const { service } = createHarness(() => new Promise(() => undefined));

    const pending = service.lookup([{ cli: 'codex' as const }], {
      deadlineMs: 500,
    });
    jest.advanceTimersByTime(500);

    await expect(pending).resolves.toEqual([
      expect.objectContaining({ lookup: 'timeout' }),
    ]);
  });

  it('gives Codex and Antigravity 12 seconds while another lane still times out at 3 seconds', async () => {
    jest.useFakeTimers();
    const { service } = createHarness((target) =>
      target.providerId === 'openai-codex' ||
      target.providerId === 'antigravity'
        ? new Promise((resolve) =>
            setTimeout(() => resolve(snapshot(target.ownerRef)), 5_000),
          )
        : new Promise(() => undefined),
    );
    let settled = false;
    const pending = service
      .lookup([
        { cli: 'codex' as const },
        { cli: 'antigravity' as const },
        { cli: 'opencode' as const },
      ])
      .then((result) => {
        settled = true;
        return result;
      });
    await jest.advanceTimersByTimeAsync(3_000);
    expect(settled).toBe(false);
    await jest.advanceTimersByTimeAsync(2_000);
    expect((await pending).map((result) => result.lookup)).toEqual([
      'ok',
      'ok',
      'timeout',
    ]);
  });

  it('a throwing read is `failed`, the lookup never rejects, and other lanes are returned', async () => {
    const { service } = createHarness(async (target) => {
      if (target.providerId === 'openai-codex') {
        throw new Error('reader exploded: secret-body');
      }
      return snapshot(target.ownerRef);
    });

    const results = await service.lookup([
      { cli: 'codex' as const },
      { cli: 'opencode' as const },
    ]);

    expect(results[0]).toEqual(
      expect.objectContaining({
        lookup: 'failed',
        state: {
          state: 'unknown',
          reasons: [{ kind: 'lookup-failed', failure: 'failed' }],
          windows: [],
        },
      }),
    );
    expect(results[1].lookup).toBe('ok');
  });

  it('a throwing owner rule is `failed` too', async () => {
    const { service, rules } = createHarness(async (target) =>
      snapshot(target.ownerRef),
    );
    rules.resolveOwnerForLane.mockRejectedValue(new Error('store unreadable'));

    const [result] = await service.lookup([{ cli: 'codex' as const }]);

    expect(result.lookup).toBe('failed');
  });

  it('a no-source lane reads nothing and is unknown with a typed snapshot', async () => {
    const { service, snapshots } = createHarness(async (target) =>
      snapshot(target.ownerRef),
    );

    const [result] = await service.lookup([{ cli: 'copilot' as const }]);

    expect(snapshots.getOwnerSnapshot).not.toHaveBeenCalled();
    expect(result.lookup).toBe('ok');
    expect(result.snapshot?.status).toBe('no-usage-source');
  });

  it('reads a Ptah CLI Ollama Cloud lane through its agent key or sign-in', async () => {
    const { service, rules, snapshots } = createHarness(async (target) =>
      snapshot(target.ownerRef),
    );

    await service.lookup([
      {
        cli: 'ptah-cli' as const,
        ptahCliId: 'pc-glm',
        providerId: 'ollama-cloud',
      },
    ]);

    expect(rules.ownerForPtahCliKey).toHaveBeenCalledWith(
      'pc-glm',
      'ollama-cloud',
    );
    // The agent's own real key when it has one; the shared provider key when
    // its slot holds only the ollama.com sign-in placeholder (resolved by
    // PlanCredentialSource with the same rule as the owner).
    expect(snapshots.getOwnerSnapshot).toHaveBeenCalledWith(
      {
        providerId: 'ollama-cloud',
        ownerRef: OLLAMA,
        credentialRef: { kind: 'ollama-cloud-agent-key', ptahCliId: 'pc-glm' },
      },
      expect.objectContaining({ signal: expect.any(AbortSignal) }),
    );
  });

  it("a run's recorded owner wins over the lane rule; a Claude run is never read through another session", async () => {
    const { service, rules, snapshots, ledger } = createHarness(async (t) =>
      snapshot(t.ownerRef),
    );

    const [result] = await service.lookup([
      { cli: 'ptah-cli' as const, ptahCliId: 'pc-1', quotaOwner: CLAUDE_RUN },
    ]);

    expect(rules.resolveOwnerForLane).not.toHaveBeenCalled();
    expect(rules.lastLaneOwner).not.toHaveBeenCalled();
    expect(snapshots.getOwnerSnapshot).not.toHaveBeenCalled();
    expect(ledger.snapshotFor).toHaveBeenCalledWith(CLAUDE_RUN.key);
    expect(result.owner).toEqual(CLAUDE_RUN);
    expect(result.snapshot).toEqual(
      expect.objectContaining({
        status: 'service-unavailable',
        unavailableReason: 'no-open-session',
      }),
    );
    expect(result.state.state).toBe('unknown');
  });

  it("passes the lane's model scope: an Opus-only exhaustion is at-limit for Opus and not for Sonnet", async () => {
    const now = Date.now();
    const opusExhausted: PlanLimitWindow = {
      key: 'weekly_model:opus',
      kind: 'weekly_model',
      label: 'Weekly · Opus',
      modelScope: 'opus',
      resetsAt: now + 3_600_000,
      resetSource: 'stream-event',
      exhaustion: {
        observedAt: now - 1_000,
        source: 'stream-event',
        resetsAt: now + 3_600_000,
        resetSource: 'stream-event',
        modelScope: 'opus',
      },
      observedAt: now - 1_000,
    };
    const { service } = createHarness(async (target) =>
      snapshot(target.ownerRef, [opusExhausted]),
    );

    const [opus, sonnet] = await service.lookup([
      { cli: 'codex' as const, modelScope: 'opus' },
      { cli: 'codex' as const, modelScope: 'sonnet' },
    ]);

    expect(opus.state.state).toBe('at-limit');
    expect(sonnet.state.state).not.toBe('at-limit');
    expect(sonnet.state.windows).toEqual([]);
  });

  it("resolves a system lane's owner asynchronously and passes the spawn model", async () => {
    const { service, rules } = createHarness(async (target) =>
      snapshot(target.ownerRef),
    );

    const [codex, opencode] = await service.lookup([
      { cli: 'codex' as const },
      { cli: 'opencode' as const, model: 'opencode-go/kimi-k2' },
    ]);

    expect(rules.resolveOwnerForLane).toHaveBeenCalledWith('codex', undefined);
    expect(rules.resolveOwnerForLane).toHaveBeenCalledWith(
      'opencode',
      'opencode-go/kimi-k2',
    );
    expect(codex.owner).toEqual(CODEX);
    expect(opencode.owner).toEqual(OPENCODE);
  });

  it('a Ptah CLI Claude lane reads the remembered owner and its exhausted ledger window', async () => {
    const now = Date.now();
    const fiveHourHit: PlanLimitWindow = {
      key: 'five_hour',
      kind: 'five_hour',
      label: '5-hour',
      resetsAt: now + 3_600_000,
      resetSource: 'error-derived',
      exhaustion: {
        observedAt: now - 1_000,
        source: 'error-derived',
        resetsAt: now + 3_600_000,
        resetSource: 'error-derived',
      },
      observedAt: now - 1_000,
    };
    const { service, rules, snapshots, ledger } = createHarness(async (t) =>
      snapshot(t.ownerRef),
    );
    rules.lastLaneOwner.mockReturnValue(CLAUDE_RUN);
    ledger.snapshotFor.mockReturnValue({
      owner: CLAUDE_RUN,
      windows: [fiveHourHit],
      ownerEvidence: [],
    });

    const [result] = await service.lookup([
      { cli: 'ptah-cli' as const, ptahCliId: 'pc-claude' },
    ]);

    expect(rules.lastLaneOwner).toHaveBeenCalledWith({
      cli: 'ptah-cli',
      ptahCliId: 'pc-claude',
    });
    expect(snapshots.getOwnerSnapshot).not.toHaveBeenCalled();
    expect(result.lookup).toBe('ok');
    expect(result.owner).toEqual(CLAUDE_RUN);
    expect(result.snapshot?.windows).toEqual([fiveHourHit]);
    expect(result.state.state).toBe('at-limit');
  });

  it('a Ptah CLI lane with no remembered owner has no owner', async () => {
    const { service, rules } = createHarness(async (t) => snapshot(t.ownerRef));

    const [result] = await service.lookup([
      { cli: 'ptah-cli' as const, ptahCliId: 'pc-other', providerId: 'x' },
    ]);

    expect(rules.ownerForPtahCliKey).not.toHaveBeenCalled();
    expect(result.lookup).toBe('no-owner');
  });

  it("a caller's abort ends the lanes still waiting as `failed`", async () => {
    const { service } = createHarness(() => new Promise(() => undefined));
    const controller = new AbortController();

    const pending = service.lookup([{ cli: 'codex' as const }], {
      signal: controller.signal,
    });
    controller.abort();

    await expect(pending).resolves.toEqual([
      expect.objectContaining({ lookup: 'failed' }),
    ]);
  });

  it('never forwards `refresh` to the plan-usage caches when called as `agent.limits(rows)` calls it', async () => {
    const { service, snapshots, ledger } = createHarness(async (target) =>
      snapshot(target.ownerRef),
    );

    // `ptah_agent_list` / `agent.limits(rows)` call `getLaneLimits(rows)`:
    // rows only, no options object.
    const results = await service.lookup([
      { cli: 'codex' as const },
      { cli: 'opencode' as const },
      { cli: 'antigravity' as const },
      {
        cli: 'ptah-cli' as const,
        ptahCliId: 'pc-glm',
        providerId: 'ollama-cloud',
      },
      { cli: 'ptah-cli' as const, ptahCliId: 'pc-1', quotaOwner: CLAUDE_RUN },
      { cli: 'copilot' as const },
    ]);

    expect(results.map((r) => r.lookup)).toEqual([
      'ok',
      'ok',
      'ok',
      'ok',
      'ok',
      'ok',
    ]);
    expect(snapshots.getOwnerSnapshot).toHaveBeenCalledTimes(4);
    for (const [target, options] of snapshots.getOwnerSnapshot.mock.calls) {
      // Exactly the cancellation signal: no `refresh` key at all, so the
      // reader's 30 s cache is honoured and no forced re-read happens.
      expect(Object.keys(options)).toEqual(['signal', 'allowCliFallback']);
      expect(options.allowCliFallback).toBe(false);
      expect(options).not.toHaveProperty('refresh');
      expect(target).not.toHaveProperty('refresh');
    }
    // The recorded-owner lane and the Copilot synthetic owner read the
    // ledger by key alone.
    expect(ledger.snapshotFor).toHaveBeenCalledTimes(2);
    expect(ledger.snapshotFor).toHaveBeenCalledWith(CLAUDE_RUN.key);
    expect(ledger.snapshotFor).toHaveBeenCalledWith(
      'copilot#unknown:no-usage-source',
    );
    for (const call of ledger.snapshotFor.mock.calls)
      expect(call).toHaveLength(1);
  });

  it('returns nothing for no rows', async () => {
    const { service } = createHarness(async (t) => snapshot(t.ownerRef));

    await expect(service.lookup([])).resolves.toEqual([]);
  });
});

describe('LaneLimitLookupService on named Claude accounts', () => {
  const bindingFor = (fingerprint: string, runId: string) => ({
    version: 1 as const,
    provider: 'claude' as const,
    profileId: 'account123',
    runId,
    routeRevision: 0,
    authEpoch: 0,
    routeFingerprint: fingerprint,
    identity: { kind: 'known' as const, ownerKey: 'b'.repeat(64) },
  });
  const A = bindingFor('a'.repeat(64), 'run12345');
  const B = bindingFor('c'.repeat(64), 'run67890');
  const C = bindingFor('e'.repeat(64), 'run24680');
  const lane = { cli: 'ptah-cli' as const, ptahCliId: 'pc-claude' };
  const bound = (binding: typeof A) => ({
    ...lane,
    accountBinding: binding,
    accountBindingId: binding.runId,
  });
  const OWNER_AMBIENT = owner('anthropic', 'account', 'a0b0');
  const OWNER_A = owner('anthropic', 'account', 'a1a1');
  const OWNER_B = owner('anthropic', 'account', 'b1b1');

  function service(resolver: LaneOwnerResolver): LaneLimitLookupService {
    return new LaneLimitLookupService(
      createMockLogger() as unknown as Logger,
      resolver,
      { getOwnerSnapshot: jest.fn() } as unknown as LaneLimitSnapshots,
      { snapshotFor: jest.fn(() => undefined) } as unknown as LaneLimitLedger,
    );
  }

  /** The key the manager writes, through the same helper it uses. */
  function remember(
    resolver: LaneOwnerResolver,
    info: object,
    ownerRef: QuotaOwnerRef,
  ): void {
    const fingerprint = laneRouteFingerprint(info);
    if (fingerprint === null) return;
    resolver.rememberLaneOwner(
      {
        ...lane,
        ...(fingerprint !== undefined && {
          accountRouteFingerprint: fingerprint,
        }),
      },
      ownerRef,
    );
  }

  it('keys two named routes apart and leaves the ambient key unchanged', async () => {
    const resolver = new LaneOwnerResolver(
      createMockLogger() as unknown as Logger,
      {} as unknown as ConstructorParameters<typeof LaneOwnerResolver>[1],
    );
    remember(resolver, lane, OWNER_AMBIENT);
    remember(resolver, bound(A), OWNER_A);
    remember(resolver, bound(B), OWNER_B);

    // The ambient key is the one an unbound lane always used.
    expect(resolver.lastLaneOwner(lane)).toEqual(OWNER_AMBIENT);
    expect(
      resolver.lastLaneOwner({
        ...lane,
        accountRouteFingerprint: A.routeFingerprint,
      }),
    ).toEqual(OWNER_A);

    const results = await service(resolver).lookup([
      lane,
      bound(A),
      bound(B),
      bound(C),
    ]);

    expect(results.map((r) => r.owner)).toEqual([
      OWNER_AMBIENT,
      OWNER_A,
      OWNER_B,
      undefined,
    ]);
    // A named route with no run of its own never borrows the ambient owner.
    expect(results[3].lookup).toBe('no-owner');
  });

  it('an unreadable binding is neither remembered nor read as ambient', async () => {
    const resolver = new LaneOwnerResolver(
      createMockLogger() as unknown as Logger,
      {} as unknown as ConstructorParameters<typeof LaneOwnerResolver>[1],
    );
    const corrupt = { ...bound(A), accountBindingId: 'different' };
    remember(resolver, lane, OWNER_AMBIENT);
    remember(resolver, corrupt, OWNER_A);

    expect(laneRouteFingerprint(lane)).toBeUndefined();
    expect(laneRouteFingerprint(corrupt)).toBeNull();
    expect(laneRouteFingerprint(bound(A))).toBe(A.routeFingerprint);
    expect(resolver.lastLaneOwner(lane)).toEqual(OWNER_AMBIENT);

    const [result] = await service(resolver).lookup([corrupt]);

    expect(result.lookup).toBe('no-owner');
    expect(result.owner).toBeUndefined();
  });
});

describe('Antigravity pre-launch lookup with real owner resolvers', () => {
  it('reports an exhausted signed-in profile and never reads its store after sign-out', async () => {
    mkdirSync(join(process.cwd(), '.ptah/tmp'), { recursive: true });
    const home = mkdtempSync(join(process.cwd(), '.ptah/tmp/agy-lookup-'));
    const profile = join(home, '.gemini');
    const marker = join(profile, 'google_accounts.json');
    mkdirSync(profile);
    writeFileSync(marker, JSON.stringify({ active: 'synthetic-account' }));
    const env = jest.spyOn(laneSpawn, 'laneAcpBaseEnv').mockReturnValue({
      HOME: home,
      USERPROFILE: home,
    });
    const logger = createMockLogger() as unknown as Logger;
    type Dependencies = ConstructorParameters<typeof ProviderOwnerResolver>;
    const providerOwners = new ProviderOwnerResolver(
      logger,
      {} as Dependencies[1],
      {} as Dependencies[2],
      {} as Dependencies[3],
      {} as Dependencies[4],
      {} as Dependencies[5],
    );
    const rules = new LaneOwnerResolver(logger, providerOwners);
    const storeKey = cliStoreOwnerKey('antigravity', profile);
    const readStore = jest.fn((ref: QuotaOwnerRef) =>
      snapshot(ref, [
        {
          key: 'other:agy-weekly',
          kind: 'weekly',
          label: 'Weekly',
          group: 'Claude and GPT models',
          used: { kind: 'percent', percent: 100 },
          usedSource: 'provider-unofficial',
          resetsAt: Date.now() + 60_000,
          observedAt: Date.now(),
        },
      ]),
    );
    const service = new LaneLimitLookupService(
      logger,
      rules,
      {
        getOwnerSnapshot: async (target) =>
          target.ownerRef.key === storeKey
            ? readStore(target.ownerRef)
            : snapshot(target.ownerRef),
      },
      { snapshotFor: () => undefined },
    );
    try {
      const rows = [
        { cli: 'antigravity' as const, model: 'claude-opus-5-5-medium' },
      ];
      const [signedIn] = await service.lookup(rows);
      expect(signedIn.owner?.key).toBe(storeKey);
      expect(signedIn.state.state).toBe('at-limit');
      expect(readStore).toHaveBeenCalledTimes(1);

      unlinkSync(marker);
      readStore.mockClear();
      const [signedOut] = await service.lookup(rows);
      expect(signedOut.owner?.identityKind).toBe('unknown');
      expect(signedOut.state.state).not.toBe('at-limit');
      expect(readStore).not.toHaveBeenCalled();
    } finally {
      env.mockRestore();
      rmSync(home, { recursive: true, force: true });
    }
  });
});

describe('Claude effective account selection', () => {
  function harness(profileId: string | null = null) {
    const h = createHarness(async (target) => snapshot(target.ownerRef));
    h.ledger.snapshotFor.mockReturnValue({
      owner: CLAUDE_RUN,
      windows: [],
      ownerEvidence: [{ observedAt: Date.now(), source: 'error-derived' }],
    });
    const selections = {
      readStoredSelection: jest.fn(async () => ({ profileId })),
    };
    const service = new LaneLimitLookupService(
      createMockLogger() as unknown as Logger,
      h.rules,
      h.snapshots,
      h.ledger,
      selections,
      { workspaceRoot: () => '.' },
    );
    return { ...h, service, selections };
  }

  it('does not block an explicit named selection on ambient exhaustion', async () => {
    const h = harness();
    const [ambient] = await h.service.lookup([{ cli: 'claude' }]);
    expect(ambient.state.state).toBe('at-limit');
    h.rules.resolveOwnerForLane.mockClear();
    h.selections.readStoredSelection.mockClear();
    const [named] = await h.service.lookup([
      {
        cli: 'claude',
        accountSelection: { kind: 'named', profileId: 'profile-a' },
      },
    ]);
    expect(named.lookup).toBe('no-owner');
    expect(named.namedAccount).toBe(true);
    expect(named.state.state).not.toBe('at-limit');
    expect(h.rules.resolveOwnerForLane).not.toHaveBeenCalled();
    expect(h.selections.readStoredSelection).not.toHaveBeenCalled();
  });

  it('uses the stored named selection when a review or tool spawn omits it', async () => {
    const h = harness('profile-a');
    const [result] = await h.service.lookup([{ cli: 'claude' }]);
    expect(result.lookup).toBe('no-owner');
    expect(result.namedAccount).toBe(true);
    expect(h.selections.readStoredSelection).toHaveBeenCalledWith('.', 'lane');
    expect(h.rules.resolveOwnerForLane).not.toHaveBeenCalled();
  });

  it('does not borrow ambient ownership when stored selection is unreadable', async () => {
    const h = harness();
    h.selections.readStoredSelection.mockRejectedValue(
      new Error('unavailable'),
    );
    const [result] = await h.service.lookup([{ cli: 'claude' }]);
    expect(result.lookup).toBe('no-owner');
    // Unreadable storage cannot tell a named account from an ambient one.
    expect(result.namedAccount).toBeUndefined();
    expect(h.rules.resolveOwnerForLane).not.toHaveBeenCalled();
  });

  it('lets explicit ambient selection override a stored named profile', async () => {
    const h = harness('profile-a');
    const [result] = await h.service.lookup([
      {
        cli: 'claude',
        accountSelection: { kind: 'ambient' },
      },
    ]);
    expect(result.state.state).toBe('at-limit');
    expect(h.selections.readStoredSelection).not.toHaveBeenCalled();
  });

  it.each(['binding', 'corrupt', 'route'] as const)(
    'never borrows the ambient owner for a Claude row with a %s',
    async (kind) => {
      const h = harness();
      const fingerprint = 'a'.repeat(64);
      const route = {
        routeFingerprint: fingerprint,
      } as ClaudeAccountNamedRoute;
      const row = {
        cli: 'claude' as const,
        ...(kind === 'binding' && {
          accountBindingId: 'run12345',
          accountBinding: {
            version: 1,
            provider: 'claude',
            profileId: 'account123',
            runId: 'run12345',
            routeRevision: 0,
            authEpoch: 0,
            routeFingerprint: fingerprint,
            identity: { kind: 'known', ownerKey: 'b'.repeat(64) },
          },
        }),
        ...(kind === 'corrupt' && { accountBinding: {} }),
        ...(kind === 'route' && { claudeRoute: route }),
      };
      const [missing] = await h.service.lookup([row]);
      expect(missing.lookup).toBe('no-owner');
      expect(h.rules.resolveOwnerForLane).not.toHaveBeenCalled();
      if (kind === 'corrupt') {
        expect(h.rules.lastLaneOwner).not.toHaveBeenCalled();
      } else {
        const namedOwner = owner('anthropic', 'account', 'bbbb');
        h.rules.lastLaneOwner.mockReturnValue(namedOwner);
        const [known] = await h.service.lookup([row]);
        expect(known.owner).toEqual(namedOwner);
        expect(h.rules.lastLaneOwner).toHaveBeenLastCalledWith({
          cli: 'claude',
          accountRouteFingerprint: fingerprint,
        });
      }
    },
  );

  it('uses the main checkout stored selection when a worktree has revision -1', async () => {
    const root = mkdtempSync(join(tmpdir(), 'ptah-lookup-worktree-'));
    const worktree = join(root, '.claude-worktrees', 'lane');
    const gitDir = join(root, '.git', 'worktrees', 'lane');
    mkdirSync(gitDir, { recursive: true });
    mkdirSync(worktree, { recursive: true });
    writeFileSync(join(worktree, '.git'), `gitdir: ${gitDir}\n`);
    writeFileSync(join(gitDir, 'commondir'), '../..\n');
    writeFileSync(join(gitDir, 'gitdir'), `${join(worktree, '.git')}\n`);
    try {
      const h = createHarness(async (target) => snapshot(target.ownerRef));
      h.ledger.snapshotFor.mockReturnValue({
        owner: CLAUDE_RUN,
        windows: [],
        ownerEvidence: [{ observedAt: Date.now(), source: 'error-derived' }],
      });
      const readStoredSelection = jest
        .fn()
        .mockResolvedValueOnce({ profileId: null, revision: -1 })
        .mockResolvedValueOnce({ profileId: 'main-profile', revision: 0 });
      const service = new LaneLimitLookupService(
        createMockLogger() as unknown as Logger,
        h.rules,
        h.snapshots,
        h.ledger,
        { readStoredSelection },
        { workspaceRoot: () => worktree },
      );

      const [result] = await service.lookup([{ cli: 'claude' }]);

      expect(result.lookup).toBe('no-owner');
      expect(readStoredSelection.mock.calls).toEqual([
        [worktree, 'lane'],
        [root, 'lane'],
      ]);
      expect(h.rules.resolveOwnerForLane).not.toHaveBeenCalled();
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('does not gate a resumed named lane on ambient exhaustion', async () => {
    const h = harness();
    h.ledger.snapshotFor.mockImplementation((key) =>
      key === CLAUDE_RUN.key
        ? {
            owner: CLAUDE_RUN,
            windows: [],
            ownerEvidence: [
              { observedAt: Date.now(), source: 'error-derived' },
            ],
          }
        : undefined,
    );
    const fingerprint = 'a'.repeat(64);
    const binding = {
      version: 1,
      provider: 'claude',
      profileId: 'profile-a',
      runId: 'run12345',
      routeRevision: 0,
      authEpoch: 0,
      routeFingerprint: fingerprint,
      identity: { kind: 'known', ownerKey: 'b'.repeat(64) },
    };
    const [withoutOwner] = await h.service.lookup([
      {
        cli: 'claude',
        resumeState: 'known',
        accountBindingId: 'run12345',
        accountBinding: binding,
      },
    ]);
    expect(withoutOwner.lookup).toBe('no-owner');
    expect(withoutOwner.state.state).not.toBe('at-limit');
    expect(h.rules.resolveOwnerForLane).not.toHaveBeenCalled();
    expect(h.selections.readStoredSelection).not.toHaveBeenCalled();

    const namedOwner = owner('anthropic', 'account', 'bbbb');
    const [withOwner] = await h.service.lookup([
      {
        cli: 'claude',
        resumeState: 'known',
        quotaOwner: namedOwner,
        accountBindingId: 'run12345',
        accountBinding: binding,
      },
    ]);
    expect(withOwner.owner).toEqual(namedOwner);
    expect(withOwner.state.state).not.toBe('at-limit');
    expect(h.rules.resolveOwnerForLane).not.toHaveBeenCalled();
  });

  it('gates a resumed ambient lane on ambient even when a named profile is stored', async () => {
    const h = harness('profile-a');
    const [result] = await h.service.lookup([
      { cli: 'claude', resumeState: 'known' },
    ]);
    expect(result.owner).toEqual(CLAUDE_RUN);
    expect(result.state.state).toBe('at-limit');
    expect(h.selections.readStoredSelection).not.toHaveBeenCalled();
    expect(h.rules.resolveOwnerForLane).toHaveBeenCalledWith(
      'claude',
      undefined,
    );
  });

  it('fails open with no owner for an unknown resumed session', async () => {
    const h = harness();
    const [result] = await h.service.lookup([
      { cli: 'claude', resumeState: 'unknown' },
    ]);
    expect(result.lookup).toBe('no-owner');
    expect(result.state.state).not.toBe('at-limit');
    expect(h.selections.readStoredSelection).not.toHaveBeenCalled();
    expect(h.rules.resolveOwnerForLane).not.toHaveBeenCalled();
  });
});
