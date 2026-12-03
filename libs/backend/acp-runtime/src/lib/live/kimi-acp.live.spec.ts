/**
 * Live check of the ACP runtime against a real, signed-in `kimi acp` (Kimi
 * Code CLI). Skipped unless `PTAH_LIVE_KIMI=1`; never runs in CI. Drives
 * `createAcpSession` end to end for one prompt and records every usage
 * signal the mapper surfaces (`ProviderUsage`), so the raw shape Kimi sends
 * is evidence, not a guess (TASK_2026_2350_e21a).
 *
 * Run (one spec, no Nx):
 *   PTAH_LIVE_KIMI=1 npx jest --config libs/backend/acp-runtime/jest.config.ts \
 *     --runInBand --coverage=false --runTestsByPath \
 *     libs/backend/acp-runtime/src/lib/live/kimi-acp.live.spec.ts
 * `PTAH_KIMI_BINARY` overrides the binary (default `kimi` on PATH).
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ProviderSessionEvent } from '@ptah-extension/provider-session-contracts';
import { createMockLogger } from '@ptah-extension/shared/testing';
import { createLiveProcessSpawner } from '../../testing/live-process-spawner';
import { createAcpSession, type AcpSession } from '../acp-session-runtime';
import { kimiAcpProfile } from '../profiles/kimi-acp-profile';

const LIVE = process.env['PTAH_LIVE_KIMI'] === '1';
const BINARY = process.env['PTAH_KIMI_BINARY'] || 'kimi';
const TOKEN = 'PTAH-LIVE-9821';

const liveSpawner = createLiveProcessSpawner();

function open(
  cwd: string,
  events: ProviderSessionEvent[],
  abort: AbortController,
): AcpSession {
  return createAcpSession({
    profile: kimiAcpProfile,
    options: {
      workingDirectory: cwd,
      agentId: 'live-kimi',
      mcp: [],
    },
    command: BINARY,
    baseEnv: { ...process.env },
    spawner: liveSpawner,
    logger: createMockLogger(),
    signal: abort.signal,
    onEvent: (event) => events.push(event),
  });
}

(LIVE ? describe : describe.skip)('kimi acp live (PTAH_LIVE_KIMI=1)', () => {
  let cwd: string;
  beforeAll(() => {
    cwd = mkdtempSync(join(tmpdir(), 'ptah-kimi-live-'));
  });
  afterAll(() => {
    rmSync(cwd, { recursive: true, force: true });
  });

  it('handshakes, prompts once, and reports whatever usage signal it sends', async () => {
    const events: ProviderSessionEvent[] = [];
    const abort = new AbortController();
    const session = open(cwd, events, abort);
    try {
      const setup = await session.start();
      console.log('[kimi-live] setup:', JSON.stringify(setup));
      expect(setup.ok).toBe(true);

      const code = await session.prompt(
        `Reply with exactly ${TOKEN} and nothing else.`,
      );
      console.log('[kimi-live] exit code:', code);

      const reply = events
        .flatMap((event) => (event.type === 'textDelta' ? [event.delta] : []))
        .join('');
      console.log('[kimi-live] reply:', reply);
      expect(reply).toContain(TOKEN);

      console.log(
        '[kimi-live] every event type seen:',
        JSON.stringify(events.map((event) => event.type)),
      );
      const usageEvents = events.filter(
        (event) => event.type === 'usage' || event.type === 'usageProgress' || event.type === 'terminal',
      );
      console.log(
        '[kimi-live] usage/terminal events (raw):',
        JSON.stringify(usageEvents, null, 2),
      );
      const errors = events.filter((event) => event.type === 'error');
      console.log('[kimi-live] errors:', JSON.stringify(errors, null, 2));
    } finally {
      abort.abort();
      await session.exited;
    }
  }, 120_000);
});
