/**
 * Live routes against Ollama Cloud: how many phases does the decision model decide?
 *
 * It sends about 18 REAL calls for 20 routes, so it is skipped unless
 * `PTAH_LIVE_PROBES=1`, `OLLAMA_API_KEY` and `PTAH_LIVE_ROUTE_LOG` are set. The key comes
 * from the environment only and is never written. Lanes are simulated. The steps and the
 * last results are in `.ptah/specs/TASK_2026_2555_3208/live-test.md`.
 */
import 'reflect-metadata';
import { appendFileSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  createMockSecretStorage,
  createMockStateStorage,
  createMockWorkspaceProvider,
} from '@ptah-extension/platform-core/testing';
import type { CliType } from '@ptah-extension/shared';
import { passThroughGuard } from './decision-model/__fixtures__/pass-through-guard';
import { DecisionModelConfig } from './decision-model/decision-model.config';
import type { LaneRoutingLogger } from './lane-routing-logger';
import type { ValueMatrixCell } from './matrix/matrix.types';
import { EMPTY_OUTCOME_FIGURES } from './matrix/outcome-figures';
import { emptyRotationState } from './ranking/rotation.store';
import { RouteDecideService } from './route-decide.service';

const key = (process.env['OLLAMA_API_KEY'] ?? '').trim();
const output = process.env['PTAH_LIVE_ROUTE_LOG'] ?? '';
const live =
  process.env['PTAH_LIVE_PROBES'] === '1' &&
  key.length > 0 &&
  output.length > 0;

const LANES: readonly {
  cli: CliType;
  models: readonly string[];
  ptahCliId?: string;
  family?: string;
}[] = [
  { cli: 'codex', models: ['gpt-6.3-astra', 'gpt-6.2-astra', 'gpt-6.2-sol'] },
  {
    cli: 'antigravity',
    models: ['gemini-4-neon-high', 'gemini-4-hydrogen-high'],
  },
  { cli: 'grok', models: ['grok-4.7'] },
  {
    cli: 'ptah-cli',
    models: [],
    ptahCliId: 'kimi-cloud',
    family: 'ollama-cloud',
  },
];
const REQUESTS = [
  'Fix a race that loses the last chat message when a tab closes during a stream',
  'Add a settings page for voice replies with a preview button',
  'Rename the billing module and update all imports',
  'Find why the nightly benchmark uses twice the memory since last week',
  'Write user documentation for remote browser access',
  'Migrate the session store to a new SQLite schema with a safe rollback',
  'Add end-to-end tests for the login flow',
  'Change the retry policy of the payment webhook to exponential backoff',
  'Design an offline mode for the mobile client',
  'Remove dead feature flags from the renderer',
];
const PHASES = [
  ['implement'],
  ['plan', 'implement'],
  ['implement', 'tests'],
  ['research', 'plan'],
  ['plan', 'implement', 'review'],
  ['implement', 'tests', 'docs'],
  ['research', 'plan', 'implement', 'tests', 'review'],
  ['plan', 'implement', 'implement', 'tests', 'docs', 'review'],
  ['docs'],
  ['implement', 'implement', 'implement', 'review'],
] as const;

(live ? describe : describe.skip)('live routes', () => {
  afterEach(() => jest.restoreAllMocks());

  it('records each route, call and raw answer', async () => {
    const scores = JSON.parse(
      readFileSync(
        join(
          __dirname,
          '../../../../../.ptah/specs/TASK_2026_2555_3208/live-scores.json',
        ),
        'utf8',
      ),
    ) as Record<string, Record<string, Record<string, ValueMatrixCell>>>;
    const write = (message: string, meta: unknown = {}) => {
      const line = `[${new Date().toISOString()}] - ${message}: ${JSON.stringify(meta)}`;
      if (line.includes(key)) throw new Error('refused to write the key');
      appendFileSync(output, `${line}\n`);
    };
    const logger: LaneRoutingLogger = {
      debug: () => undefined,
      info: write,
      warn: write,
      error: write,
    };
    const realFetch = globalThis.fetch;
    jest.spyOn(globalThis, 'fetch').mockImplementation(async (url, init) => {
      const response = await realFetch(url, init);
      if (String(url).includes('systemone')) {
        write('raw', {
          sent: JSON.parse(String(init?.body)),
          status: response.status,
          received: await response.clone().text(),
        });
      }
      return response;
    });
    const config = new DecisionModelConfig(
      createMockWorkspaceProvider({
        config: {
          'ptah.agentOrchestration.decisionModel': {
            kind: 'ollama-cloud',
            model:
              process.env['PTAH_LIVE_DECISION_MODEL'] ?? 'clef-2:35b-a3b-cloud',
          },
          'ptah.agentOrchestration.decisionModelTimeoutMs': Number(
            process.env['PTAH_LIVE_TIMEOUT_MS'] ?? 2500,
          ),
        },
      }),
      createMockSecretStorage({
        seed: { 'ptah.auth.provider.ollama-cloud': key },
      }),
      createMockStateStorage(),
      logger,
    );
    let rotation = emptyRotationState();
    const service = new RouteDecideService({
      config,
      logger,
      guard: passThroughGuard(),
      performanceRouting: { isEnabled: () => true },
      rotationSetting: { isEnabled: () => true },
      rotation: {
        load: () => ({ state: rotation, reason: null }),
        save: async (next) => {
          rotation = next;
          return { persisted: true };
        },
      },
      listing: {
        list: async (row) =>
          (LANES.find((lane) => lane.cli === row.cli)?.models ?? []).map(
            (id) => ({ id, provenance: 'reported' }),
          ),
      },
      matrix: {
        load: async () => ({
          outcomeFigures: EMPTY_OUTCOME_FIGURES,
          reasons: [],
          resolve: (family, model, taskKind) => {
            const cell =
              scores[family]?.[model]?.[taskKind] ??
              scores[family]?.['*']?.[taskKind];
            const base = { family, model, profileModel: model, taskKind };
            return cell === undefined
              ? {
                  ...base,
                  cell: { kind: 'unknown' },
                  score: 50,
                  noProfile: true,
                }
              : { ...base, cell, score: cell.score, noProfile: false };
          },
        }),
      },
    });
    const source = {
      rows: async () =>
        LANES.map(({ models: _models, ...row }) => ({
          ...row,
          installed: true,
          messagingMode: 'none' as const,
        })),
      limits: async () => new Map(),
      roles: async () => ['implement', 'review', 'tests', 'plan'],
      tools: async () => [],
    };
    for (let index = 0; index < 20; index += 1) {
      const request =
        REQUESTS[(index * 3 + Math.floor(index / 10)) % REQUESTS.length];
      const phases = PHASES[index % PHASES.length].map((kind, at) => ({
        id: `${kind}-${at}`,
        kind,
      }));
      await service.decide(
        {
          stage: 'gate-0.1',
          request,
          taskType: 'FEATURE',
          depth: 'Full',
          phases,
        },
        source,
      );
    }
    expect(readFileSync(output, 'utf8')).toContain('route decided');
  }, 600_000);
});
