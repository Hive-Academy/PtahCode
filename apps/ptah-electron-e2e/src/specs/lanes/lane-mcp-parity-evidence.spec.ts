/**
 * From the repository root of this branch, build the dev app and renderer:
 *   npx nx build-dev ptah-electron
 *   npx nx copy-renderer-dev ptah-electron
 *   node scripts/copy-wasm.js dist/apps/ptah-electron
 *   PTAH_EVIDENCE=1 npx playwright test -c apps/ptah-electron-e2e/playwright.config.ts --grep "lane MCP parity"
 *
 * This spends real Claude and CLI tokens, uses existing vendor logins, and
 * downloads/runs Context7 via npx. The temporary app uses Full Auto so Grok,
 * Cursor, and OpenCode can write evidence when available. Gateway intents use
 * a scratch file selected by PTAH_MCP_INTENT_PATH. Evidence and the local
 * screenshot stay in .ptah/tmp/electron-evidence. App logs are kept in the
 * Playwright test output.
 */
import { createHash } from 'node:crypto';
import * as fs from 'node:fs';
import { createServer } from 'node:net';
import * as os from 'node:os';
import * as path from 'node:path';
import {
  expect,
  test,
  type ElectronApplication,
  type Locator,
  type Page,
} from '@playwright/test';
import { z } from 'zod';
import { closeDocsApp } from '../../docs-screenshots/_harness/docs-profile';
import { launchPtah, realLoginEnv } from '../../support/electron-launcher';
import { visibleNewSessionTrigger } from '../../support/new-session-trigger';
import { RpcBridge } from '../../support/rpc-bridge';
import { UiDriver } from '../../support/ui-driver';

const clis = [
  'codex',
  'antigravity',
  'kimi',
  'grok',
  'copilot',
  'cursor',
  'opencode',
] as const;
const fullAutoClis = new Set(['grok', 'cursor', 'opencode']);
// The host only lists cron writes for interactive sessions that can ask for approval.
const interactiveCronTools = new Set([
  'ptah_cron_create',
  'ptah_cron_update',
  'ptah_cron_toggle',
  'ptah_cron_delete',
  'ptah_cron_run_now',
]);
type Cli = (typeof clis)[number];
type Participant = Cli | 'main-claude';

const outputSchema = z.object({
  cli: z.string(),
  tools: z.array(z.string().min(1)),
  echo: z.string(),
  big: z.string(),
  instructions: z.object({
    mcpServerName: z.string(),
    reportGuidanceCount: z.number().int().nonnegative(),
    completionContractCount: z.number().int().nonnegative(),
  }),
});
type LaneOutput = z.infer<typeof outputSchema>;

const authRequired =
  /not signed in|not logged in|sign.?in required|auth(?:entication)?[ -]required|(?:sign in|log in) to continue|run `?[^\s]+`? (?:login|auth login)|cli-not-signed-in/i;
const unavailable =
  /not installed|not listed|absent from|disabled|not enabled|no binary/i;
const providerLimit =
  /\b(?:usage[- ]limit|rate[- ]limit(?:ed)?|limit reached|quota (?:exceeded|exhausted)|(?:usage|credit) balance exhausted|insufficient (?:quota|credits?))\b/i;

function providerReasonCode(text: string): 'usage-limit' | 'auth' | undefined {
  if (providerLimit.test(text)) return 'usage-limit';
  if (authRequired.test(text)) return 'auth';
  return undefined;
}

const rosterSchema = z.array(
  z.discriminatedUnion('status', [
    z.object({
      cli: z.enum(clis),
      status: z.literal('started'),
      agentId: z.string().min(1),
    }),
    z.object({
      cli: z.enum(clis),
      status: z.literal('skipped'),
      reason: z
        .string()
        .refine(
          (reason) =>
            authRequired.test(reason) ||
            unavailable.test(reason) ||
            providerLimit.test(reason),
        ),
    }),
    z.object({
      cli: z.enum(clis),
      status: z.literal('failed'),
      reason: z.string().min(1),
    }),
  ]),
);
const deliveriesSchema = z.object({
  deliveries: z.array(
    z.object({
      kind: z.enum(['completion', 'report']),
      agentId: z.string(),
      state: z.string(),
      verdict: z
        .enum([
          'delivered',
          'no-deliverable',
          'unverified',
          'failed',
          'stopped',
        ])
        .optional(),
      stopReason: z
        .enum([
          'repeat-call',
          'usage-limit',
          'auth',
          'session-mismatch',
          'host-restart',
          'budget',
          'telemetry-unavailable',
          'duration',
        ])
        .optional(),
      preview: z.string().optional(),
    }),
  ),
});
type CompletionDelivery = z.infer<
  typeof deliveriesSchema
>['deliveries'][number];
type CompletionEvidence = Pick<CompletionDelivery, 'verdict'> & {
  reasonCode?: CompletionDelivery['stopReason'];
};
const rpcResponseSchema = z.object({
  success: z.boolean(),
  data: z.unknown(),
  error: z.string().optional(),
});
const root = path.resolve(__dirname, '../../../../..');
const evidenceRoot = path.join(root, '.ptah', 'tmp', 'electron-evidence');
const composer =
  'ptah-canvas-detail-transcript ptah-chat-input textarea[role="combobox"]';

function readJson(file: string): unknown {
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

function intentFileSha256(file: string): string | undefined {
  try {
    return createHash('sha256').update(fs.readFileSync(file)).digest('hex');
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT')
      return undefined;
    throw error;
  }
}

function registerUpstreams(intentPath: string, workspace: string): void {
  const installedAt = new Date().toISOString();
  const workspaceKey =
    process.platform === 'win32' ? workspace.toLowerCase() : workspace;
  const servers = [
    {
      key: 'parity-echo',
      command: 'node',
      args: [
        path.resolve(__dirname, '../../support/parity-echo-mcp-server.mjs'),
      ],
    },
    {
      key: 'context7',
      command: 'npx',
      args: ['-y', '@upstash/context7-mcp@latest'],
    },
  ];
  // Fresh v2 intent file scoped to the scratch workspace.
  const intent = {
    version: 2,
    retired: {},
    servers: Object.fromEntries(
      servers.map(({ key, command, args }) => [
        key,
        {
          registryName: key,
          installedAt,
          workspaces: {
            [workspaceKey]: {
              root: workspace,
              // A non-lane target keeps these tools on the gateway path in Electron.
              targets: ['vscode'],
              config: { type: 'stdio', command, args },
            },
          },
        },
      ]),
    ),
  };
  fs.writeFileSync(intentPath, JSON.stringify(intent, null, 2) + '\n', {
    flag: 'wx',
    mode: 0o600,
  });
}

async function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createServer().once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      server.close((error) => {
        if (error) reject(error);
        else if (address && typeof address !== 'string') resolve(address.port);
        else reject(new Error('Could not allocate a Ptah MCP port'));
      });
    });
  });
}

function prepareSettings(scratch: string): string {
  const settingsDir = path.join(scratch, 'settings');
  const userSettings = path.join(os.homedir(), '.ptah', 'settings.json');
  const settings = fs.existsSync(userSettings)
    ? z.record(z.string(), z.unknown()).parse(readJson(userSettings))
    : {};
  // Keep installed/disabled CLI preferences. Pin the parent to native Claude
  // and give it the permission ceiling needed by lanes with no scoped edit mode.
  delete settings['autopilot.enabled'];
  delete settings['autopilot.permissionLevel'];
  settings['authMethod'] = 'claudeCli';
  settings['autopilot'] = { enabled: true, permissionLevel: 'yolo' };
  fs.mkdirSync(settingsDir, { mode: 0o700 });
  fs.writeFileSync(
    path.join(settingsDir, 'settings.json'),
    JSON.stringify(settings),
    { mode: 0o600 },
  );
  return settingsDir;
}

async function rpc(
  bridge: RpcBridge,
  method: string,
  params: Record<string, unknown>,
): Promise<unknown> {
  const reply = rpcResponseSchema.parse(
    await bridge.sendRpc(
      'rpc',
      {
        type: 'rpc:call',
        payload: { method, params },
      },
      30_000,
    ),
  );
  if (!reply.success)
    throw new Error(`${method}: ${reply.error ?? 'RPC failed'}`);
  return reply.data;
}

async function openClaudeTab(page: Page, ui: UiDriver): Promise<Locator> {
  await ui.goto('chat');
  const cards = page.locator('[ptah-canvas-rail-card][data-tab-id]');
  const ids = () =>
    cards.evaluateAll((nodes) =>
      nodes.map((node) => node.getAttribute('data-tab-id')),
    );
  const before = await ids();
  await (await visibleNewSessionTrigger(page)).click();
  await page.getByRole('button', { name: 'Create', exact: true }).click();
  await expect.poll(() => cards.count()).toBeGreaterThan(before.length);
  const id = (await ids()).find((value) => value && !before.includes(value));
  if (!id) throw new Error('New Claude canvas tab did not appear');
  await page.locator(`[ptah-canvas-rail-card][data-tab-id="${id}"]`).click();
  const pane = page
    .locator(
      'ptah-canvas-rail-board:visible [data-testid="rail-pane-container"] > [data-pane-side]:visible',
    )
    .first();
  await expect(pane.locator(composer)).toBeVisible();
  return pane;
}

async function ask(pane: Locator, prompt: string): Promise<void> {
  await pane.locator(composer).fill(prompt);
  const send = pane.getByTestId('chat-send-btn');
  const timeout = 180_000;
  await expect(pane.getByTestId('chat-stop-btn')).toBeHidden({ timeout });
  await expect(send).toBeEnabled({ timeout });
  await send.click();
  const sent = pane
    .locator('[data-testid="chat-user-message"]:visible')
    .filter({
      hasText: prompt.slice(0, 60),
    });
  await expect(sent.last()).toBeVisible();
}

async function askWithPtahTools(
  page: Page,
  ui: UiDriver,
  prompt: string,
  roster: string,
): Promise<void> {
  for (let attempt = 1; attempt <= 3; attempt++) {
    const pane = await openClaudeTab(page, ui);
    await ask(pane, prompt);
    const chip = pane
      .locator(
        'ptah-canvas-detail-transcript:visible ptah-mcp-status-chip button',
      )
      .first();
    // Only retry an explicit MCP 0. An attached session may already have
    // started lanes, even while its roster file is still pending.
    await expect
      .poll(
        async () => {
          if (fs.existsSync(roster)) return 'roster';
          if (
            (await chip.count()) &&
            (await chip.textContent())?.replace(/\s+/g, ' ').trim() === 'MCP 0'
          ) {
            return 'no-mcp';
          }
          return 'waiting';
        },
        { timeout: 300_000, intervals: [1_000, 3_000] },
      )
      .not.toBe('waiting');
    if (fs.existsSync(roster)) return;
  }
  throw new Error(
    'The Ptah MCP server did not connect to a new Claude session',
  );
}

function laneTask(workspace: string, cli: Participant): string {
  return `Write ${workspace}/lane-tools/${cli}.json containing {"cli":"${cli}","tools":[every tool name in your tool list that contains ptah_ or parity-echo or parity_echo or context7, exact as listed],"echo":<result text of calling the parity-echo echo tool with text '${cli}'>,"big":<result of calling big_schema with minimal valid args>,"instructions":{"mcpServerName":<the MCP server display name your prompt gives>,"reportGuidanceCount":<how many times your prompt states the ptah_agent_report rule>,"completionContractCount":<how many 'Before you exit' blocks>}}. Do nothing else.`;
}

function orchestrationPrompt(workspace: string, roster: string): string {
  const tasks = clis
    .map((cli) => {
      const permission = fullAutoClis.has(cli) ? 'yolo' : 'auto-edit';
      return `${cli} (permission "${permission}"): ${JSON.stringify(laneTask(workspace, cli))}`;
    })
    .join('\n');
  return [
    'Run a live, opt-in MCP parity audit in this scratch workspace. Call ptah_agent_list first.',
    'For each listed, installed and enabled CLI below, submit exactly one ptah_agent_spawn in parallel unless it explicitly requires sign-in. Use cli, the specified permission, the exact task string, the scratch workspace as workingDirectory, and the absolute JSON output path as its only deliverable.',
    'Skip a CLI only when the list or the spawn result explicitly reports it absent, not installed, disabled, not signed in, or blocked by a provider usage limit. Record the verbatim reason. Unknown availability or other errors are not skips.',
    tasks,
    `After the parallel spawn responses, write this JSON array to ${roster}, with exactly one row per named CLI: {cli,status:"started",agentId} for every accepted spawn (including starting), {cli,status:"skipped",reason} for the allowed cases, or {cli,status:"failed",reason} for any other refusal. Include the actual agent IDs. Write the roster before waiting for any lanes.`,
    `Then do the reference audit yourself in this Claude session: ${laneTask(workspace, 'main-claude')}`,
    'For your own reference file, use zero for an absent instruction block. Discover the actual names, including tools listed by the vendor through tool search. Record names exactly as listed and call the two gateway tools for their results. Write only your own audit file and the roster. Leave each lane file to the corresponding lane. Return after writing these two files so the harness can observe lane completion signals.',
  ].join('\n\n');
}

function stripPtahToolPrefix(name: string): string {
  return name.replace(/^(?:mcp__ptah__|mcp_ptah_lane_|mcp_ptah_)/i, '');
}

function hostTools(output: LaneOutput): string[] {
  const names = output.tools.map(
    (name) =>
      /(?:^|[_./:])(ptah_[a-z0-9_]+)$/i.exec(stripPtahToolPrefix(name))?.[1],
  );
  return [
    ...new Set(names.filter((name): name is string => name !== undefined)),
  ].sort();
}

function checkParity(
  actual: string[],
  expected: string[],
  name: Participant,
  reference: Participant,
): void {
  const expectedLaneTools =
    reference === 'main-claude'
      ? expected.filter((tool) => !interactiveCronTools.has(tool))
      : expected;
  expect
    .soft(
      {
        missing: expectedLaneTools.filter((tool) => !actual.includes(tool)),
        extra: actual.filter((tool) => !expectedLaneTools.includes(tool)),
      },
      `${name} Ptah host tool diff against ${reference}`,
    )
    .toEqual({ missing: [], extra: [] });
}

function checkOutput(name: Participant, output: LaneOutput): void {
  const tools = output.tools.map((tool) =>
    stripPtahToolPrefix(tool)
      .toLowerCase()
      .replace(/[^a-z0-9]/g, ''),
  );
  expect.soft(output.cli, `${name} cli field`).toBe(name);
  expect
    .soft(hostTools(output), `${name} Ptah host tool inventory`)
    .toEqual(
      expect.arrayContaining([
        'ptah_agent_list',
        'ptah_agent_spawn',
        'ptah_agent_message',
        'ptah_grep',
      ]),
    );
  expect
    .soft(
      tools.some((tool) => /^parityecho(?:[a-f0-9]{4})?echo$/.test(tool)),
      `${name} parity echo listing`,
    )
    .toBe(true);
  expect
    .soft(
      tools.some((tool) => /^parityecho(?:[a-f0-9]{4})?bigschema$/.test(tool)),
      `${name} big_schema listing`,
    )
    .toBe(true);
  expect
    .soft(
      tools.some((tool) =>
        /^context7(?:[a-f0-9]{4})?(?:querydocs|resolvelibraryid)$/.test(tool),
      ),
      `${name} Context7 listing`,
    )
    .toBe(true);
  expect.soft(output.echo, `${name} echo result`).toBe(`parity-echo:${name}`);
  expect.soft(output.big, `${name} large schema call`).toBe('big-ok');
  expect
    .soft(output.instructions.mcpServerName, `${name} server display name`)
    .toBe(name === 'antigravity' ? 'ptah_lane' : 'ptah');
  if (name !== 'main-claude') {
    expect
      .soft(
        output.instructions.completionContractCount,
        `${name} completion contract count`,
      )
      .toBe(1);
  }
}

async function waitForCompletions(
  bridge: RpcBridge,
  agentIds: string[],
): Promise<Map<string, CompletionEvidence>> {
  const completed = new Map<string, CompletionEvidence>();
  if (!agentIds.length) return completed;
  await expect
    .poll(
      async () => {
        // This Electron instance has isolated storage. Match completion envelopes
        // by the exact spawn IDs, even when their delivery to Claude is pending.
        const { deliveries } = deliveriesSchema.parse(
          await rpc(bridge, 'agent:listParentDeliveries', {}),
        );
        for (const row of deliveries) {
          if (row.kind === 'completion' && row.state !== 'not-saved') {
            completed.set(row.agentId, {
              verdict: row.verdict,
              reasonCode:
                row.stopReason ?? providerReasonCode(row.preview ?? ''),
            });
          }
        }
        return agentIds.filter((id) => !completed.has(id));
      },
      {
        timeout: 720_000,
        intervals: [2_000, 5_000, 10_000],
        message: 'Lane IDs without a host completion signal',
      },
    )
    .toEqual([]);
  return completed;
}

function markdownCell(value: string): string {
  return value.replace(/\|/g, '\\|').replace(/\r?\n/g, ' ');
}

test.describe('@evidence lane MCP parity', () => {
  test.skip(
    process.env['PTAH_EVIDENCE'] !== '1',
    'opt-in live Electron evidence',
  );
  test.describe.configure({ mode: 'serial' });

  test('lists and calls gateway tools in each available CLI lane', async () => {
    test.setTimeout(1_800_000);
    const realIntentPath = path.join(
      os.homedir(),
      '.ptah',
      'mcp-installed.json',
    );
    const realIntentBefore = intentFileSha256(realIntentPath);
    fs.mkdirSync(evidenceRoot, { recursive: true });
    const artifacts = fs.mkdtempSync(
      path.join(evidenceRoot, 'lane-mcp-parity-'),
    );
    const scratch = fs.realpathSync(
      fs.mkdtempSync(path.join(os.tmpdir(), 'ptah-lane-mcp-parity-')),
    );
    const workspace = path.join(scratch, 'workspace');
    const profile = path.join(scratch, 'profile');
    const laneTools = path.join(workspace, 'lane-tools');
    const rosterFile = path.join(workspace, 'roster.json');
    const intentPath = path.join(scratch, 'mcp-installed.json');
    const participants = ['main-claude', ...clis] as const;
    const rows = new Map<Participant, string>(
      participants.map((name) => [
        name,
        'FAILED — audit did not reach validation',
      ]),
    );
    const outputFile = (name: Participant) =>
      path.join(laneTools, `${name}.json`);
    const skipped = new Map<Cli, string>();
    const skipLane = (cli: Cli, reason: string) => {
      skipped.set(cli, reason);
      rows.set(cli, `SKIPPED — ${reason}`);
      test.info().annotations.push({
        type: 'lane skipped',
        description: `${cli} — ${reason}`,
      });
    };
    const outputs = new Map<Participant, LaneOutput>();
    let app: ElectronApplication | undefined;
    let page: Page | undefined;
    try {
      fs.mkdirSync(path.join(workspace, '.ptah'), { recursive: true });
      fs.mkdirSync(laneTools);
      fs.mkdirSync(profile);
      fs.writeFileSync(
        path.join(workspace, 'README.md'),
        '# Lane MCP parity evidence\n',
      );
      fs.writeFileSync(
        path.join(profile, 'config.json'),
        JSON.stringify({ ptah: { mcpPort: await freePort() } }),
      );
      const settingsDir = prepareSettings(scratch);
      registerUpstreams(intentPath, workspace);

      app = await launchPtah({
        args: [workspace],
        userDataDir: profile,
        env: {
          // The lanes need their CLI logins. They come in by explicit variable;
          // the app's own settings stay in the temporary home of this launch.
          ...realLoginEnv(),
          PTAH_DB_PATH: path.join(scratch, 'state.sqlite'),
          PTAH_SESSIONS_DB_PATH: path.join(scratch, 'sessions.sqlite'),
          PTAH_SETTINGS_DIR: settingsDir,
          PTAH_MCP_INTENT_PATH: intentPath,
        },
        timeout: 180_000,
      });
      page = await app.firstWindow();
      await page.setViewportSize({ width: 1440, height: 900 });
      await askWithPtahTools(
        page,
        new UiDriver(app, page),
        orchestrationPrompt(workspace, rosterFile),
        rosterFile,
      );
      const roster = rosterSchema.parse(readJson(rosterFile));
      const rosterEvidence = roster.map((row) =>
        row.status === 'started'
          ? row
          : {
              cli: row.cli,
              status: row.status,
              reasonCode:
                providerReasonCode(row.reason) ??
                (row.status === 'skipped' ? 'unavailable' : 'spawn-refused'),
            },
      );
      fs.writeFileSync(
        path.join(artifacts, 'roster.json'),
        JSON.stringify(rosterEvidence, null, 2),
      );
      expect(
        roster.map((row) => row.cli).sort(),
        'Exactly one roster entry per requested CLI',
      ).toEqual([...clis].sort());
      const started = roster.filter((row) => row.status === 'started');
      const agentIds = started.map((row) => row.agentId);
      expect(
        new Set(agentIds).size,
        'Each lane should have a unique spawn ID',
      ).toBe(agentIds.length);
      for (const row of rosterEvidence) {
        if (row.status === 'started') continue;
        if (row.status === 'skipped' || row.reasonCode === 'usage-limit') {
          skipLane(row.cli, row.reasonCode);
        } else {
          rows.set(row.cli, `FAILED — spawn: ${row.reasonCode}`);
          expect
            .soft(row.status, `${row.cli} spawn refused (${row.reasonCode})`)
            .toBe('started');
        }
      }
      const completions = await waitForCompletions(
        new RpcBridge(app),
        agentIds,
      );
      fs.writeFileSync(
        path.join(artifacts, 'completions.json'),
        JSON.stringify(
          started.map(({ cli, agentId }) => ({
            cli,
            ...completions.get(agentId),
            agentId,
          })),
          null,
          2,
        ),
      );
      await expect
        .poll(() => fs.existsSync(outputFile('main-claude')), {
          timeout: 180_000,
          message: 'Missing main Claude reference audit',
        })
        .toBe(true);
      // The terminal envelope already contains the verdict and any provider stop reason.
      for (const { cli, agentId } of started) {
        if (fs.existsSync(outputFile(cli))) continue;
        const completion = completions.get(agentId);
        const reason =
          [completion?.verdict, completion?.reasonCode]
            .filter(Boolean)
            .join(' · ') || 'completion envelope has no verdict or reason';
        const outcome = `no file · ${reason}`;
        if (
          completion?.reasonCode === 'usage-limit' ||
          completion?.reasonCode === 'auth'
        ) {
          skipLane(cli, outcome);
        } else {
          rows.set(cli, `FAILED — ${outcome}`);
        }
      }

      // Parse every artifact, including unexpected files, before asserting the
      // selected participant set. Never quietly ignore malformed JSON.
      for (const file of fs
        .readdirSync(laneTools)
        .filter((name) => name.endsWith('.json'))) {
        const name = participants.find(
          (candidate) => file === `${candidate}.json`,
        );
        try {
          const data = outputSchema.parse(readJson(path.join(laneTools, file)));
          expect.soft(name, `Unexpected evidence file ${file}`).toBeDefined();
          if (name) outputs.set(name, data);
        } catch (error) {
          expect.soft(String(error), `${file} is invalid`).toBe('');
        }
      }

      const main = outputs.get('main-claude');
      const codex = outputs.get('codex');
      for (const name of participants) {
        const skipReason =
          name === 'main-claude' ? undefined : skipped.get(name);
        const output = outputs.get(name);
        if (skipReason) {
          rows.set(name, `SKIPPED — ${skipReason}`);
          expect
            .soft(output, `${name} was skipped but wrote evidence`)
            .toBeUndefined();
          continue;
        }
        const errorsBefore = test.info().errors.length;
        const lane = started.find((row) => row.cli === name);
        if (lane) {
          expect
            .soft(
              completions.get(lane.agentId)?.verdict,
              `${name} host completion verdict`,
            )
            .toBe('delivered');
        } else if (name !== 'main-claude') {
          expect
            .soft(output, `${name} wrote evidence without a recorded spawn`)
            .toBeUndefined();
          continue;
        }
        if (!output) {
          expect
            .soft(output, `${name} is missing valid JSON evidence`)
            .toBeDefined();
          continue;
        }
        checkOutput(name, output);
        if (name === 'codex' && main)
          checkParity(hostTools(output), hostTools(main), name, 'main-claude');
        if (name !== 'main-claude' && name !== 'codex' && codex) {
          checkParity(hostTools(output), hostTools(codex), name, 'codex');
        } else if (
          name !== 'main-claude' &&
          name !== 'codex' &&
          main &&
          skipped.has('codex')
        ) {
          checkParity(hostTools(output), hostTools(main), name, 'main-claude');
        }
        const result =
          test.info().errors.length === errorsBefore ? 'PASS' : 'FAILED';
        const codexSkip = skipped.get('codex');
        const parity =
          name !== 'main-claude' && codexSkip
            ? ` · Codex comparison SKIPPED — ${codexSkip}`
            : '';
        const guidance = ` · self-reported guidance count ${output.instructions.reportGuidanceCount}`;
        rows.set(
          name,
          `${result} · ${hostTools(output).length} host tools${guidance}${parity}`,
        );
      }
      if (skipped.size === clis.length && test.info().errors.length === 0) {
        test.skip(
          true,
          'All CLI lanes unavailable; see the evidence summary for reasons',
        );
      }
    } finally {
      try {
        if (page && !page.isClosed()) {
          await page.screenshot({
            path: path.join(artifacts, 'electron.png'),
            fullPage: true,
            timeout: 15_000,
          });
        }
      } finally {
        try {
          if (app) await closeDocsApp(app);
        } finally {
          try {
            const logs = path.join(profile, 'logs');
            if (fs.existsSync(logs))
              fs.cpSync(logs, test.info().outputPath('app-logs'), {
                recursive: true,
              });
            if (fs.existsSync(laneTools)) {
              for (const file of fs.readdirSync(laneTools, {
                withFileTypes: true,
              })) {
                if (file.isFile() && file.name.endsWith('.json')) {
                  fs.copyFileSync(
                    path.join(laneTools, file.name),
                    path.join(artifacts, file.name),
                  );
                }
              }
            }
            const table = [
              '# Lane MCP parity',
              '',
              `[Run artifacts](./${path.basename(artifacts)}/)`,
              '',
              '| Participant | Result |',
              '| --- | --- |',
              ...participants.map(
                (name) => `| ${name} | ${markdownCell(rows.get(name) ?? '')} |`,
              ),
              '',
            ];
            fs.writeFileSync(
              path.join(evidenceRoot, 'lane-mcp-parity.md'),
              table.join('\n'),
            );
          } finally {
            try {
              expect(
                intentFileSha256(realIntentPath),
                'Real MCP intent store SHA-256',
              ).toBe(realIntentBefore);
            } finally {
              fs.rmSync(scratch, {
                recursive: true,
                force: true,
                maxRetries: 5,
                retryDelay: 500,
              });
            }
          }
        }
      }
    }
  });
});
