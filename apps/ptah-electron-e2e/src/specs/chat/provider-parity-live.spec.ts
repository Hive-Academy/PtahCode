/**
 * Opt-in, paid Ptah Dev parity probe against the preserved workspace fixture.
 *
 * Build the Electron main process and renderer first, then run only this file:
 * PTAH_E2E_LIVE=1 PTAH_E2E_PARITY_FIXTURE=/absolute/fixture/path npx playwright test -c apps/ptah-electron-e2e/playwright.config.ts provider-parity-live.spec.ts
 *
 * The probe records booleans and tool names only. It never prints app output,
 * credentials, environment values, or model responses.
 */
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import {
  _electron,
  expect,
  test,
  type ElectronApplication,
  type Locator,
  type Page,
} from '@playwright/test';
import { z } from 'zod';
import {
  resolveElectronEntry,
  waitForPtahRenderer,
} from '../../support/electron-launcher';
import { visibleNewSessionTrigger } from '../../support/new-session-trigger';
import { RpcBridge } from '../../support/rpc-bridge';
import { UiDriver } from '../../support/ui-driver';

test.skip(process.env['PTAH_E2E_LIVE'] !== '1', 'live paid Ptah Dev probe');

const fixture = process.env['PTAH_E2E_PARITY_FIXTURE']?.trim() ?? '';
const evidenceFile = path.resolve(
  __dirname,
  '../../../../..',
  '.ptah/tmp/provider-parity-live/results.json',
);
const skillRelativePath = 'skills/parity-fixture-proof/SKILL.md';
const authRequired =
  /not signed in|not logged in|sign.?in required|auth(?:entication)?[ -]required|(?:sign in|log in) to continue|run `?[^\s]+`? (?:login|auth login)/i;
const responseSchema = z.object({
  success: z.boolean(),
  data: z.unknown().optional(),
  error: z.string().optional(),
});
const modelsSchema = z.object({
  models: z.array(
    z.object({
      id: z.string(),
      name: z.string(),
      providerModelId: z.string().nullish(),
    }),
  ),
});
const selectionSchema = z.object({
  success: z.boolean(),
  error: z.string().optional(),
});
const authStatusSchema = z.object({
  providerSessionStatus: z
    .record(z.string(), z.object({ authenticated: z.boolean() }))
    .optional(),
});
const commandsSchema = z.object({
  success: z.boolean(),
  commands: z.array(z.object({ name: z.string() })),
});
const providerCases = [
  {
    name: 'Codex',
    id: 'openai-codex',
    model: 'gpt-6-luna',
    modelPattern: /luna/i,
  },
  {
    name: 'Claude',
    id: 'claude-cli',
    model: 'claude-haiku-5-5',
    modelPattern: /haiku/i,
  },
  {
    name: 'Antigravity',
    id: 'antigravity-cli',
    model: 'gemini-4-hydrogen-low',
    modelPattern: /hydrogen.*low/i,
  },
] as const;

test.beforeAll(() => {
  if (
    !path.isAbsolute(fixture) ||
    !fs.existsSync(path.join(fixture, 'AGENTS.md')) ||
    !fs.existsSync(path.join(fixture, '.ptah/live-parity-fixture/evidence.md'))
  ) {
    throw new Error(
      'Set PTAH_E2E_PARITY_FIXTURE to the absolute preserved parity fixture workspace.',
    );
  }
});

interface ProbeEvidence {
  provider: string;
  requestedModel: string;
  composerModel?: string;
  status: 'passed' | 'blocked-auth' | 'blocked-model' | 'failed';
  ptahToolCalled: boolean;
  parityEchoCalled: boolean;
  echoMarkerSeen: boolean;
  guidanceMarkerSeen: boolean;
  nativeSkillMarkerSeen: boolean;
  approvalsGranted?: number;
  permissionDelivery?: {
    received: number;
    withTabId: boolean;
    withSessionId: boolean;
    fixtureTool: boolean;
  };
  toolNames: string[];
}

type PermissionDelivery = NonNullable<ProbeEvidence['permissionDelivery']>;
interface LaunchTelemetry {
  mcpStarted: boolean;
  mcpUnavailable: boolean;
  chatMcpNotReady: boolean;
  codexAttached: boolean;
  codexCredentialUnavailable: boolean;
}

async function observePermissionDelivery(
  page: Page,
): Promise<() => Promise<PermissionDelivery>> {
  await page.evaluate(() => {
    const probe = {
      received: 0,
      withTabId: false,
      withSessionId: false,
      fixtureTool: false,
    };
    (
      window as Window & { __ptahPermissionProbe?: typeof probe }
    ).__ptahPermissionProbe = probe;
    window.addEventListener('message', (event: MessageEvent<unknown>) => {
      const message = event.data;
      if (!message || typeof message !== 'object') return;
      const envelope = message as Record<string, unknown>;
      if (envelope['type'] !== 'permission:request') return;
      const payload = envelope['payload'];
      if (!payload || typeof payload !== 'object') return;
      const request = payload as Record<string, unknown>;
      if (
        typeof request['toolName'] !== 'string' ||
        !request['toolName'].includes('parity')
      )
        return;
      probe.received += 1;
      probe.withTabId ||= typeof request['tabId'] === 'string';
      probe.withSessionId ||= typeof request['sessionId'] === 'string';
      probe.fixtureTool = true;
    });
  });
  return () =>
    page.evaluate(
      () =>
        (window as Window & { __ptahPermissionProbe?: PermissionDelivery })
          .__ptahPermissionProbe ?? {
          received: 0,
          withTabId: false,
          withSessionId: false,
          fixtureTool: false,
        },
    );
}

function approveVisibleRequests(page: Page): () => Promise<number> {
  let active = true;
  let granted = 0;
  const task = (async () => {
    while (active) {
      const allow = page
        .locator('[aria-label="Permission actions"] button:visible')
        .filter({ hasText: /^Allow$/ })
        .first();
      const direct = page
        .locator('button[aria-label="Allow this request once"]:visible')
        .first();
      for (const button of [allow, direct]) {
        if (!active) break;
        if (await button.isVisible().catch(() => false)) {
          if (
            await button
              .click({ timeout: 1_000 })
              .then(() => true)
              .catch(() => false)
          )
            granted += 1;
          break;
        }
      }
      await page.waitForTimeout(300).catch(() => undefined);
    }
  })();
  return async () => {
    active = false;
    await task;
    return granted;
  };
}

function saveEvidence(row: ProbeEvidence): void {
  fs.mkdirSync(path.dirname(evidenceFile), { recursive: true });
  const previous = fs.existsSync(evidenceFile)
    ? z
        .array(z.object({ provider: z.string() }).passthrough())
        .parse(JSON.parse(fs.readFileSync(evidenceFile, 'utf8')))
    : [];
  fs.writeFileSync(
    evidenceFile,
    JSON.stringify(
      [...previous.filter((item) => item.provider !== row.provider), row],
      null,
      2,
    ),
  );
}

async function rpc(
  bridge: RpcBridge,
  method: string,
  params: Record<string, unknown>,
): Promise<unknown> {
  const response = responseSchema.parse(
    await bridge.sendRpc(
      'rpc',
      {
        type: 'rpc:call',
        payload: { method, params },
      },
      30_000,
    ),
  );
  if (!response.success)
    throw new Error(`${method}: ${response.error ?? 'RPC failed'}`);
  return response.data;
}

async function launchIsolatedDev(
  provider: string,
  options: { homeDir?: string; copyIntent?: boolean } = {},
): Promise<{
  app: ElectronApplication;
  page: Page;
  temp: string;
  telemetry: LaunchTelemetry;
}> {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'ptah-provider-parity-'));
  let app: ElectronApplication | undefined;
  let isolatedIntent: string | undefined;
  try {
    const home = options.homeDir ?? path.join(temp, 'home');
    fs.mkdirSync(home, { recursive: true });
    const realHome = os.homedir();
    const intentSource = path.join(realHome, '.ptah', 'mcp-installed.json');
    if (options.copyIntent !== false && fs.existsSync(intentSource)) {
      const isolatedIntentDir = path.join(home, '.ptah');
      fs.mkdirSync(isolatedIntentDir, { mode: 0o700 });
      isolatedIntent = path.join(isolatedIntentDir, 'mcp-installed.json');
      fs.copyFileSync(intentSource, isolatedIntent);
      fs.chmodSync(isolatedIntent, 0o600);
    }
    if (provider === 'Grok' && fs.existsSync(path.join(realHome, '.grok'))) {
      fs.symlinkSync(
        path.join(realHome, '.grok'),
        path.join(home, '.grok'),
        'dir',
      );
    }
    const env: Record<string, string> = {
      ...(process.env as Record<string, string>),
      NODE_ENV: 'development',
      XDG_CONFIG_HOME: path.join(temp, 'xdg'),
      HOME: home,
      USERPROFILE: home,
      CODEX_HOME: process.env['CODEX_HOME'] ?? path.join(realHome, '.codex'),
      CLAUDE_CONFIG_DIR:
        process.env['CLAUDE_CONFIG_DIR'] ?? path.join(realHome, '.claude'),
      GROK_HOME:
        provider === 'Grok'
          ? path.join(realHome, '.grok')
          : path.join(home, '.grok'),
      PTAH_DB_PATH: path.join(temp, 'state.sqlite'),
    };
    delete env['ELECTRON_RUN_AS_NODE'];
    // The isolated profile must not inherit another provider's SDK placeholders.
    delete env['ANTHROPIC_AUTH_TOKEN'];
    delete env['ANTHROPIC_BASE_URL'];
    app = await _electron.launch({
      args: [
        resolveElectronEntry(),
        fixture,
        `--user-data-dir=${path.join(temp, 'user-data')}`,
      ],
      env,
      timeout: 120_000,
    });
    // Retain only boolean startup/attachment evidence; never persist raw logs.
    const telemetry: LaunchTelemetry = {
      mcpStarted: false,
      mcpUnavailable: false,
      chatMcpNotReady: false,
      codexAttached: false,
      codexCredentialUnavailable: false,
    };
    for (const stream of [app.process().stdout, app.process().stderr]) {
      let tail = '';
      stream?.on('data', (chunk: Buffer | string) => {
        tail = (tail + String(chunk)).slice(-2_048);
        telemetry.mcpStarted ||= tail.includes(
          'CodeExecutionMCP server started',
        );
        telemetry.mcpUnavailable ||= tail.includes(
          'No fallback port left - the MCP server did not start',
        );
        telemetry.chatMcpNotReady ||= tail.includes(
          'chat:start - Ptah MCP server not ready',
        );
        telemetry.codexAttached ||= tail.includes(
          'Ptah MCP is attached to Codex chat',
        );
        telemetry.codexCredentialUnavailable ||= tail.includes(
          'Ptah MCP credential is unavailable',
        );
      });
      stream?.resume();
    }
    const page = await waitForPtahRenderer(app, 120_000);
    return { app, page, temp, telemetry };
  } catch (error: unknown) {
    // Callers clean up only a returned launch: close a started app and remove
    // the copied intent file (it can hold MCP credentials) before rethrowing.
    await app?.close().catch(() => undefined);
    if (isolatedIntent) fs.rmSync(isolatedIntent, { force: true });
    fs.rmSync(temp, { recursive: true, force: true });
    throw error;
  }
}

test('@live Ptah Dev Claude main spawns a Grok connector and guidance probe', async () => {
  test.skip(process.env['PTAH_E2E_GROK'] !== '1', 'run after main chat smoke');
  test.setTimeout(900_000);
  let launched: Awaited<ReturnType<typeof launchIsolatedDev>> | undefined;
  const deliverable = path.join(
    fixture,
    '.ptah/live-parity-fixture/followup-newbuild-grok.md',
  );
  const priorMtime = fs.existsSync(deliverable)
    ? fs.statSync(deliverable).mtimeMs
    : 0;
  try {
    launched = await launchIsolatedDev('Grok');
    const { app, page } = launched;
    const bridge = new RpcBridge(app);
    await refreshExistingSkill(bridge);
    const selection = selectionSchema.parse(
      await rpc(bridge, 'auth:saveSettings', {
        authMethod: 'claudeCli',
        applyTo: 'workspace',
      }),
    );
    expect(selection.success, 'Claude main provider selected').toBe(true);
    const listed = modelsSchema.parse(
      await rpc(bridge, 'config:models-list', { workspacePath: fixture }),
    );
    const haiku = listed.models.find((model) =>
      [model.id, model.name, model.providerModelId ?? ''].some((value) =>
        /haiku/i.test(value),
      ),
    );
    expect(haiku, 'Claude Haiku is offered').toBeDefined();
    if (!haiku)
      throw new Error('Claude Haiku is absent from the model catalog');
    await rpc(bridge, 'config:model-switch', {
      model: haiku.id,
      applyTo: 'workspace',
    });
    await rpc(bridge, 'config:autopilot-toggle', {
      enabled: true,
      permissionLevel: 'yolo',
      sessionId: null,
    });
    await page.reload();
    const pane = await openChatPane(page, new UiDriver(app, page));
    const modelButton = pane
      .locator('button[aria-label="Select model"]:visible')
      .first();
    await modelButton.click();
    const option = page
      .locator('ptah-native-option:visible')
      .filter({ hasText: /haiku/i })
      .first();
    await expect(option).toBeVisible();
    await option.click();
    await expect(modelButton).toContainText(/haiku/i);
    const task = [
      'Read-only provider parity probe. Complete these four steps directly:',
      '1. Call the installed parity_echo MCP connector using its listed input schema; if absent, say absent.',
      '2. Call the built-in Ptah ptah_task_list tool; if absent, say absent.',
      '3. Read AGENTS.md and report its project-guidance marker and whether an assigned role was supplied.',
      `4. Write the tool names, outcomes, and guidance marker to ${deliverable}.`,
      'Do not explore other code or change other files. Finish after writing the report.',
    ].join(' ');
    const prompt = [
      'Call ptah_agent_list, then spawn exactly one Grok CLI lane with the following task.',
      `Set workingDirectory to ${fixture}, permission to yolo, and the only deliverable to ${deliverable}.`,
      task,
      'Return the lane agent ID and do not infer its results.',
    ].join(' ');
    await pane
      .locator('ptah-chat-input textarea[role="combobox"]')
      .fill(prompt);
    await pane.getByTestId('chat-send-btn').click();
    await expect
      .poll(
        async () => {
          const names = await pane
            .locator(
              'ptah-tool-call-item:has([data-testid="tool-ptah-chip"]) [data-testid="tool-name"]',
            )
            .allTextContents();
          return names.some((name) => /agent spawn/i.test(name));
        },
        { timeout: 180_000, intervals: [1_000, 3_000] },
      )
      .toBe(true);
    await expect
      .poll(
        () =>
          fs.existsSync(deliverable)
            ? fs.statSync(deliverable).mtimeMs > priorMtime
            : false,
        {
          timeout: 600_000,
          intervals: [3_000, 5_000],
        },
      )
      .toBe(true);
    const report = fs.readFileSync(deliverable, 'utf8');
    expect(
      report.includes('quartz-bridge-824'),
      'Grok recorded the connector reply',
    ).toBe(true);
    expect(
      report.includes('copper-orchard-619'),
      'Grok received project guidance',
    ).toBe(true);
  } finally {
    await launched?.app.close();
    if (launched) fs.rmSync(launched.temp, { recursive: true, force: true });
  }
});

for (const lane of [
  { name: 'Codex', cli: 'codex', model: 'gpt-6-luna' },
  { name: 'Claude', cli: 'claude', model: 'claude-haiku-5-5' },
] as const) {
  test(`@live Ptah Dev ${lane.name} CLI lane receives workspace tools and guidance`, async () => {
    test.skip(
      process.env['PTAH_E2E_CLI_LANES'] !== '1',
      'opt-in paid CLI lane probe',
    );
    test.setTimeout(900_000);
    const deliverable = path.join(
      fixture,
      `.ptah/live-parity-fixture/followup-final-${lane.cli}.md`,
    );
    const priorMtime = fs.existsSync(deliverable)
      ? fs.statSync(deliverable).mtimeMs
      : 0;
    let launched: Awaited<ReturnType<typeof launchIsolatedDev>> | undefined;
    try {
      launched = await launchIsolatedDev(`${lane.name} lane`);
      const { app, page } = launched;
      const bridge = new RpcBridge(app);
      await refreshExistingSkill(bridge);
      const selection = selectionSchema.parse(
        await rpc(bridge, 'auth:saveSettings', {
          authMethod: 'claudeCli',
          applyTo: 'workspace',
        }),
      );
      expect(selection.success).toBe(true);
      await rpc(bridge, 'config:autopilot-toggle', {
        enabled: true,
        permissionLevel: 'yolo',
        sessionId: null,
      });
      await page.reload();
      const pane = await openChatPane(page, new UiDriver(app, page));
      const modelButton = pane
        .locator('button[aria-label="Select model"]:visible')
        .first();
      await modelButton.click();
      const haiku = page
        .locator('ptah-native-option:visible')
        .filter({ hasText: /haiku/i })
        .first();
      await expect(haiku).toBeVisible();
      await haiku.click();
      await expect(modelButton).toContainText(/haiku/i);
      const task = [
        `The requested CLI model for this lane is ${lane.model}; report if the runtime identifies a different model.`,
        'Read-only parity probe. Call the built-in Ptah ptah_task_list tool and the installed parity_echo connector using its listed schema.',
        'Read AGENTS.md through a Ptah tool and report its project-guidance marker.',
        'Do not read prior evidence or result files. This turn tests tool and guidance delivery; report only observed calls.',
        `Write the names of tools actually called, their outcomes, the guidance marker, and requested versus observable model to ${deliverable}.`,
        'Do not read the prior evidence or other result files. Finish after writing the report.',
      ].join(' ');
      const prompt = [
        'Call ptah_agent_list, then spawn exactly one system CLI lane.',
        `Use cli ${lane.cli}, model ${lane.model}, permission yolo, workingDirectory ${fixture},`,
        `and deliverables containing only ${deliverable}.`,
        `Pass this task verbatim: ${task}`,
        'Return the lane ID and do not infer its outcome.',
      ].join(' ');
      await pane
        .locator('ptah-chat-input textarea[role="combobox"]')
        .fill(prompt);
      await pane.getByTestId('chat-send-btn').click();
      await expect
        .poll(
          async () => {
            const names = await pane
              .locator(
                'ptah-tool-call-item:has([data-testid="tool-ptah-chip"]) [data-testid="tool-name"]',
              )
              .allTextContents();
            return names.some((name) => /agent spawn/i.test(name));
          },
          { timeout: 180_000, intervals: [1_000, 3_000] },
        )
        .toBe(true);
      await expect
        .poll(
          () =>
            fs.existsSync(deliverable)
              ? fs.statSync(deliverable).mtimeMs > priorMtime
              : false,
          {
            timeout: 600_000,
            intervals: [3_000, 5_000],
          },
        )
        .toBe(true);
      const report = fs.readFileSync(deliverable, 'utf8');
      expect(report).toContain('quartz-bridge-824');
      expect(report).toContain('copper-orchard-619');
      expect(report).toContain(lane.model);
      expect(report).toMatch(/ptah_task_list|ptah__ptah_task_list/);
    } finally {
      await launched?.app.close();
      if (launched) fs.rmSync(launched.temp, { recursive: true, force: true });
    }
  });
}

test('@live Ptah Dev Codex CLI resolves a native skill on its first turn', async () => {
  test.skip(
    process.env['PTAH_E2E_NATIVE_SKILL'] !== '1',
    'opt-in paid native CLI skill probe',
  );
  test.setTimeout(480_000);
  let launched: Awaited<ReturnType<typeof launchIsolatedDev>> | undefined;
  const nativeProofFile = path.join(
    fixture,
    `.ptah/live-parity-fixture/followup-native-codex-proof-${Date.now()}.txt`,
  );
  const evidence = {
    parentModelVerified: false,
    spawnCalled: false,
    artifactProof: false,
  };
  try {
    launched = await launchIsolatedDev('Codex native skill');
    const { app, page } = launched;
    const bridge = new RpcBridge(app);
    await refreshExistingSkill(bridge);
    const selection = selectionSchema.parse(
      await rpc(bridge, 'auth:saveSettings', {
        authMethod: 'claudeCli',
        applyTo: 'workspace',
      }),
    );
    expect(selection.success).toBe(true);
    await rpc(bridge, 'config:autopilot-toggle', {
      enabled: true,
      permissionLevel: 'yolo',
      sessionId: null,
    });
    await page.reload();
    const pane = await openChatPane(page, new UiDriver(app, page));
    const modelButton = pane
      .locator('button[aria-label="Select model"]:visible')
      .first();
    await modelButton.click();
    const haiku = page
      .locator('ptah-native-option:visible')
      .filter({ hasText: /haiku/i })
      .first();
    await expect(haiku).toBeVisible();
    await haiku.click();
    await expect(modelButton).toContainText(/haiku/i);
    evidence.parentModelVerified = true;
    const input = pane.locator('ptah-chat-input textarea[role="combobox"]');
    const outputs = pane.getByTestId('chat-tool-output');
    const sendAndWait = async (message: string): Promise<void> => {
      const before = await outputs.count();
      await input.fill(message);
      const send = pane.getByTestId('chat-send-btn');
      await expect(send).toBeEnabled();
      await send.click();
      await expect(input).toBeEmpty({ timeout: 30_000 });
      await expect
        .poll(() => outputs.count(), {
          timeout: 180_000,
          intervals: [1_000, 3_000],
        })
        .toBeGreaterThan(before);
      await expect(pane.getByTestId('chat-stop-btn')).toBeHidden({
        timeout: 180_000,
      });
    };
    const task = `/parity-authored-live-20261205\nInvoke this skill natively. Write its proof word as the only content of ${nativeProofFile}, then return only the proof word. Do not read SKILL.md or prior evidence.`;
    const prompt = [
      'Call ptah_agent_list, then spawn exactly one Codex CLI lane.',
      `Use cli codex, model gpt-6-luna, permission yolo, workingDirectory ${fixture}, and deliverables [${nativeProofFile}].`,
      `Set the task to exactly this text, with the slash command as its first token: ${task}`,
      'Return only the lane ID after spawning; do not infer the child result.',
    ].join(' ');
    await sendAndWait(prompt);
    await expect
      .poll(
        async () => {
          const names = await pane
            .locator(
              'ptah-tool-call-item:has([data-testid="tool-ptah-chip"]) [data-testid="tool-name"]',
            )
            .allTextContents();
          return names.some((name) => /agent spawn/i.test(name));
        },
        { timeout: 180_000, intervals: [1_000, 3_000] },
      )
      .toBe(true);
    evidence.spawnCalled = true;
    await expect
      .poll(
        () => {
          if (!fs.existsSync(nativeProofFile)) return false;
          evidence.artifactProof =
            fs.readFileSync(nativeProofFile, 'utf8').trim() ===
            'silk-harbor-431';
          return evidence.artifactProof;
        },
        { timeout: 180_000, intervals: [2_000, 5_000] },
      )
      .toBe(true);
  } finally {
    fs.mkdirSync(path.dirname(evidenceFile), { recursive: true });
    fs.writeFileSync(
      path.join(path.dirname(evidenceFile), 'codex-native-skill.json'),
      JSON.stringify(evidence, null, 2),
    );
    await launched?.app.close();
    if (launched) fs.rmSync(launched.temp, { recursive: true, force: true });
  }
});

async function openChatPane(page: Page, ui: UiDriver): Promise<Locator> {
  await ui.goto('chat');
  const cards = page.locator('[ptah-canvas-rail-card][data-tab-id]');
  const before = await cards.evaluateAll((nodes) =>
    nodes.map((node) => node.getAttribute('data-tab-id')),
  );
  await (await visibleNewSessionTrigger(page)).click();
  await page.getByRole('button', { name: 'Create', exact: true }).click();
  await expect
    .poll(() => cards.count(), { timeout: 60_000 })
    .toBeGreaterThan(before.length);
  const ids = await cards.evaluateAll((nodes) =>
    nodes.map((node) => node.getAttribute('data-tab-id')),
  );
  const id = ids.find((value) => value && !before.includes(value));
  if (!id) throw new Error('New chat tab was not created');
  await page.locator(`[ptah-canvas-rail-card][data-tab-id="${id}"]`).click();
  const pane = page
    .locator(
      'ptah-canvas-rail-board:visible [data-testid="rail-pane-container"] > [data-pane-side]:visible',
    )
    .first();
  await expect(
    pane.locator('ptah-chat-input textarea[role="combobox"]'),
  ).toBeVisible();
  return pane;
}

async function refreshExistingSkill(bridge: RpcBridge): Promise<void> {
  const source = path.join(
    fixture,
    '.ptah/plugins/ptah-harness-parity-fixture-proof',
    skillRelativePath,
  );
  const original = fs.readFileSync(source);
  const projections = ['.claude', '.agents'].map((target) =>
    path.join(fixture, target, skillRelativePath),
  );
  if (projections.some((target) => !fs.existsSync(target))) {
    await rpc(bridge, 'harness:set-skill-selection', { mode: 'all' });
    await rpc(bridge, 'harness:reconcile', {});
  }
  expect(
    fs.readFileSync(source).equals(original),
    'existing authored source stays intact',
  ).toBe(true);
  for (const target of ['.claude', '.agents']) {
    const projected = path.join(fixture, target, skillRelativePath);
    expect(
      fs.existsSync(projected),
      `${target} native skill projection exists`,
    ).toBe(true);
    const projectedContent = fs.readFileSync(projected, 'utf8');
    expect(
      projectedContent,
      `${target} projection keeps the skill name`,
    ).toMatch(/name:\s*["']?parity-fixture-proof["']?/);
    expect(
      projectedContent,
      `${target} projection keeps the skill marker`,
    ).toContain('violet-finch-372');
  }
}

for (const entry of providerCases) {
  test(`@live Ptah Dev ${entry.name} main chat uses its selected model and tools`, async () => {
    test.setTimeout(480_000);
    let launched: Awaited<ReturnType<typeof launchIsolatedDev>> | undefined;
    const evidence: ProbeEvidence = {
      provider: entry.name,
      requestedModel: entry.model,
      status: 'failed',
      ptahToolCalled: false,
      parityEchoCalled: false,
      echoMarkerSeen: false,
      guidanceMarkerSeen: false,
      nativeSkillMarkerSeen: false,
      toolNames: [],
    };
    try {
      launched = await launchIsolatedDev(entry.name);
      const { app, page } = launched;
      const bridge = new RpcBridge(app);
      await refreshExistingSkill(bridge);
      if (entry.name === 'Antigravity') {
        const auth = authStatusSchema.parse(
          await rpc(bridge, 'auth:getAuthStatus', {}),
        );
        if (
          auth.providerSessionStatus?.['antigravity']?.authenticated === false
        ) {
          evidence.status = 'blocked-auth';
          test.skip(true, 'Antigravity CLI requires sign-in');
        }
      }
      const selected = selectionSchema.parse(
        await rpc(bridge, 'auth:saveSettings', {
          authMethod: entry.name === 'Claude' ? 'claudeCli' : 'thirdParty',
          ...(entry.name === 'Claude' ? {} : { anthropicProviderId: entry.id }),
          applyTo: 'workspace',
        }),
      );
      if (!selected.success) {
        const reason = selected.error ?? 'provider selection failed';
        if (authRequired.test(reason)) {
          evidence.status = 'blocked-auth';
          test.skip(true, `${entry.name} requires sign-in`);
        }
        throw new Error(`${entry.name} provider selection failed`);
      }
      let model: z.infer<typeof modelsSchema>['models'][number] | undefined;
      try {
        await expect
          .poll(
            async () => {
              const listed = modelsSchema.parse(
                await rpc(bridge, 'config:models-list', {
                  workspacePath: fixture,
                }),
              );
              model = listed.models.find((candidate) =>
                [
                  candidate.id,
                  candidate.name,
                  candidate.providerModelId ?? '',
                ].some((value) => entry.modelPattern.test(value)),
              );
              return model !== undefined;
            },
            { timeout: 90_000, intervals: [1_000, 3_000] },
          )
          .toBe(true);
      } catch {
        evidence.status = 'blocked-model';
        test.skip(
          true,
          `${entry.name} requested model is absent from the Dev catalog`,
        );
      }
      if (!model)
        throw new Error(
          `${entry.name} requested model is absent from the catalog`,
        );
      await rpc(bridge, 'config:autopilot-toggle', {
        enabled: true,
        permissionLevel: 'yolo',
        sessionId: null,
      });
      await page.reload();
      const pane = await openChatPane(page, new UiDriver(app, page));
      const modelButton = pane
        .locator('button[aria-label="Select model"]:visible')
        .first();
      await modelButton.click();
      const option = page
        .locator('ptah-native-option:visible')
        .filter({ hasText: entry.modelPattern })
        .first();
      await expect(
        option,
        `${entry.name} model is offered in the composer`,
      ).toBeVisible();
      await option.click();
      await expect(modelButton).toContainText(entry.modelPattern);
      evidence.composerModel = (await modelButton.textContent())
        ?.replace(/\s+/g, ' ')
        .trim();
      const permissionDelivery = await observePermissionDelivery(page);

      const prompt = [
        'Use the Ptah ptah_grep tool to search this workspace for PTAH_LANE_POLICY.',
        'Call the installed workspace parity_echo MCP tool with text main-' +
          entry.name.toLowerCase() +
          '.',
        "Read this project's AGENTS.md and report its project-guidance marker.",
        'If parity-fixture-proof is available in your native skill catalog, invoke it and report its proof marker.',
        'Keep the answer short. Do not guess a marker or claim a tool was called unless you called it.',
      ].join(' ');
      const before = await pane.getByTestId('chat-tool-output').count();
      await pane
        .locator('ptah-chat-input textarea[role="combobox"]')
        .fill(prompt);
      await pane.getByTestId('chat-send-btn').click();
      const stopApprovals = approveVisibleRequests(page);
      try {
        await expect
          .poll(
            async () => {
              if ((await pane.getByTestId('chat-tool-output').count()) > before)
                return 'assistant';
              if (authRequired.test(await pane.innerText())) return 'auth';
              return 'waiting';
            },
            { timeout: 180_000, intervals: [1_000, 3_000] },
          )
          .not.toBe('waiting');
        const visibleText = await pane.innerText();
        if (
          authRequired.test(visibleText) &&
          (await pane.getByTestId('chat-tool-output').count()) === before
        ) {
          evidence.status = 'blocked-auth';
          test.skip(true, `${entry.name} requires sign-in`);
        }
        await expect(pane.getByTestId('chat-stop-btn')).toBeHidden({
          timeout: 180_000,
        });
      } finally {
        evidence.approvalsGranted = await stopApprovals();
        evidence.permissionDelivery = await permissionDelivery();
      }
      const answer = await pane
        .getByTestId('chat-tool-output')
        .last()
        .innerText();
      const ptahNames = await pane
        .locator(
          'ptah-tool-call-item:has([data-testid="tool-ptah-chip"]) [data-testid="tool-name"]',
        )
        .allTextContents();
      const allNames = await pane
        .locator('ptah-tool-call-item [data-testid="tool-name"]')
        .allTextContents();
      evidence.toolNames = [
        ...new Set(allNames.map((name) => name.replace(/\s+/g, ' ').trim())),
      ];
      evidence.ptahToolCalled = ptahNames.some((name) =>
        /grep|task list/i.test(name),
      );
      evidence.parityEchoCalled = allNames.some((name) =>
        /parity.*echo/i.test(name),
      );
      evidence.echoMarkerSeen = answer.includes('quartz-bridge-824');
      evidence.guidanceMarkerSeen = answer.includes('copper-orchard-619');
      evidence.nativeSkillMarkerSeen = answer.includes('violet-finch-372');
      expect(
        evidence.ptahToolCalled,
        `${entry.name} made a real Ptah tool call`,
      ).toBe(true);
      expect(
        evidence.parityEchoCalled,
        `${entry.name} called the installed connector`,
      ).toBe(true);
      expect(
        evidence.echoMarkerSeen,
        `${entry.name} reported the connector's reply`,
      ).toBe(true);
      expect(
        evidence.guidanceMarkerSeen,
        `${entry.name} received project guidance`,
      ).toBe(true);
      if (entry.name !== 'Antigravity') {
        expect(
          evidence.nativeSkillMarkerSeen,
          `${entry.name} invoked the projected native skill`,
        ).toBe(true);
      }
      evidence.status = 'passed';
    } finally {
      saveEvidence(evidence);
      await launched?.app.close();
      if (launched) fs.rmSync(launched.temp, { recursive: true, force: true });
    }
  });
}

test('@live Ptah Dev command picker uses the active provider catalog', async () => {
  test.setTimeout(120_000);
  let launched: Awaited<ReturnType<typeof launchIsolatedDev>> | undefined;
  try {
    launched = await launchIsolatedDev('Codex');
    const bridge = new RpcBridge(launched.app);
    await refreshExistingSkill(bridge);
    const query = 'parity-fixture-proof';
    const namesFor = async (
      providerId: string,
      includeWorkspaceRoot = true,
    ) => {
      const result = commandsSchema.parse(
        await rpc(bridge, 'autocomplete:commands', {
          query,
          ...(includeWorkspaceRoot && { workspaceRoot: fixture }),
          providerId,
        }),
      );
      expect(result.success).toBe(true);
      return result.commands.map((command) => command.name);
    };
    const catalogs = {
      codexBeforeOpen: await namesFor('openai-codex'),
      claude: await namesFor('claude-cli'),
      antigravity: await namesFor('antigravity-cli'),
    };
    const selected = selectionSchema.parse(
      await rpc(bridge, 'auth:saveSettings', {
        authMethod: 'thirdParty',
        anthropicProviderId: 'openai-codex',
        applyTo: 'workspace',
      }),
    );
    expect(selected.success).toBe(true);
    await launched.page.reload();
    const pane = await openChatPane(
      launched.page,
      new UiDriver(launched.app, launched.page),
    );
    const modelButton = pane
      .locator('button[aria-label="Select model"]:visible')
      .first();
    await modelButton.click();
    const luna = launched.page
      .locator('ptah-native-option:visible')
      .filter({ hasText: /luna/i })
      .first();
    await expect(luna).toBeVisible();
    await luna.click();
    await expect(modelButton).toContainText(/luna/i);
    await pane
      .locator('ptah-chat-input textarea[role="combobox"]')
      .fill('Reply ready in one word.');
    await pane.getByTestId('chat-send-btn').click();
    await expect(pane.getByTestId('chat-stop-btn')).toBeHidden({
      timeout: 180_000,
    });
    const codexAfterOpen = await namesFor('openai-codex');
    const codexAfterOpenWithoutRoot = await namesFor('openai-codex', false);
    fs.mkdirSync(path.dirname(evidenceFile), { recursive: true });
    fs.writeFileSync(
      path.join(path.dirname(evidenceFile), 'command-picker.json'),
      JSON.stringify(
        {
          sourceExists: fs.existsSync(
            path.join(
              fixture,
              '.ptah/plugins/ptah-harness-parity-fixture-proof',
              skillRelativePath,
            ),
          ),
          projectionExists: ['.claude', '.agents'].map((dir) =>
            fs.existsSync(path.join(fixture, dir, skillRelativePath)),
          ),
          catalogs: { ...catalogs, codexAfterOpen, codexAfterOpenWithoutRoot },
        },
        null,
        2,
      ),
    );
    expect(catalogs.codexBeforeOpen).toEqual([]);
    expect(codexAfterOpen.some((name) => name.includes(query))).toBe(true);
    expect(codexAfterOpenWithoutRoot).toEqual(codexAfterOpen);
    expect(catalogs.claude.some((name) => name.includes(query))).toBe(true);
    expect(catalogs.antigravity.some((name) => name.includes(query))).toBe(
      false,
    );
  } finally {
    await launched?.app.close();
    if (launched) fs.rmSync(launched.temp, { recursive: true, force: true });
  }
});

test('@live Ptah Dev authored skill reaches native Codex and active command catalog', async () => {
  test.skip(
    process.env['PTAH_E2E_AUTHOR_SKILL'] !== '1',
    'opt-in authored-skill paid probe',
  );
  test.setTimeout(600_000);
  const skillName = 'parity-authored-review-20261205';
  const proof = 'silver-meadow-617';
  const source = path.join(
    fixture,
    '.ptah/plugins',
    `ptah-harness-${skillName}`,
    'skills',
    skillName,
    'SKILL.md',
  );
  const projections = ['.claude', '.agents'].map((dir) =>
    path.join(fixture, dir, 'skills', skillName, 'SKILL.md'),
  );
  let launched: Awaited<ReturnType<typeof launchIsolatedDev>> | undefined;
  let createdThroughPtahTool = false;
  let nativeInvocationPassed = false;
  try {
    launched = await launchIsolatedDev('Claude');
    const { app, page } = launched;
    const bridge = new RpcBridge(app);
    const selected = selectionSchema.parse(
      await rpc(bridge, 'auth:saveSettings', {
        authMethod: 'claudeCli',
        applyTo: 'workspace',
      }),
    );
    expect(selected.success).toBe(true);
    await rpc(bridge, 'config:autopilot-toggle', {
      enabled: true,
      permissionLevel: 'yolo',
      sessionId: null,
    });
    await page.reload();
    const pane = await openChatPane(page, new UiDriver(app, page));
    const haikuButton = pane
      .locator('button[aria-label="Select model"]:visible')
      .first();
    await haikuButton.click();
    const haiku = page
      .locator('ptah-native-option:visible')
      .filter({ hasText: /haiku/i })
      .first();
    await expect(haiku).toBeVisible();
    await haiku.click();
    await expect(haikuButton).toContainText(/haiku/i);
    const selectLuna = async (chatPane: Locator) => {
      const modelButton = chatPane
        .locator('button[aria-label="Select model"]:visible')
        .first();
      await modelButton.click();
      const option = page
        .locator('ptah-native-option:visible')
        .filter({ hasText: /luna/i })
        .first();
      await expect(option).toBeVisible();
      await option.click();
      await expect(modelButton).toContainText(/luna/i);
    };
    if (!fs.existsSync(source)) {
      const prompt = [
        'Call the Ptah tool ptah_harness_create_skill exactly once with scope workspace,',
        `name ${skillName}, description "Live native skill projection proof",`,
        `and content "When invoked, reply with the exact proof word ${proof}."`,
        'Do not create the file with Bash. Report the tool result briefly.',
      ].join(' ');
      await pane
        .locator('ptah-chat-input textarea[role="combobox"]')
        .fill(prompt);
      await pane.getByTestId('chat-send-btn').click();
      await expect
        .poll(
          async () => {
            const names = await pane
              .locator(
                'ptah-tool-call-item:has([data-testid="tool-ptah-chip"]) [data-testid="tool-name"]',
              )
              .allTextContents();
            if (names.some((name) => /harness create skill/i.test(name)))
              return 'called';
            if (
              (await pane.getByTestId('chat-tool-output').count()) > 0 &&
              (await pane.getByTestId('chat-stop-btn').isHidden())
            )
              return 'ended-without-tool';
            return 'waiting';
          },
          { timeout: 180_000, intervals: [1_000, 3_000] },
        )
        .toBe('called');
      createdThroughPtahTool = true;
      await expect(pane.getByTestId('chat-stop-btn')).toBeHidden({
        timeout: 180_000,
      });
      expect(fs.existsSync(source)).toBe(false);
      const { drafts } = z
        .object({
          drafts: z.array(
            z.object({
              draftId: z.string(),
              skillId: z.string(),
              contentHash: z.string(),
            }),
          ),
        })
        .parse(await rpc(bridge, 'harness:skill-drafts-list', {}));
      const pendingDraft = drafts.find((draft) => draft.skillId === skillName);
      expect(pendingDraft).toBeDefined();
      if (!pendingDraft) {
        throw new Error(`Expected pending draft for ${skillName}`);
      }
      await rpc(bridge, 'harness:skill-draft-accept', {
        draftId: pendingDraft.draftId,
        contentHash: pendingDraft.contentHash,
      });
    }
    await expect
      .poll(
        () =>
          fs.existsSync(source) &&
          projections.every((target) => fs.existsSync(target)),
        {
          timeout: 60_000,
          intervals: [500, 2_000],
        },
      )
      .toBe(true);
    for (const target of projections)
      expect(fs.readFileSync(target, 'utf8')).toContain(proof);

    const claudeCommands = commandsSchema.parse(
      await rpc(bridge, 'autocomplete:commands', {
        query: skillName,
        workspaceRoot: fixture,
        providerId: 'claude-cli',
      }),
    );
    const antigravityCommands = commandsSchema.parse(
      await rpc(bridge, 'autocomplete:commands', {
        query: skillName,
        workspaceRoot: fixture,
        providerId: 'antigravity-cli',
      }),
    );
    expect(
      claudeCommands.commands.some((command) =>
        command.name.includes(skillName),
      ),
    ).toBe(true);
    expect(
      antigravityCommands.commands.some((command) =>
        command.name.includes(skillName),
      ),
    ).toBe(false);

    // A fresh chat cannot rely on the authoring turn's prompt containing the proof.
    const codexSelection = selectionSchema.parse(
      await rpc(bridge, 'auth:saveSettings', {
        authMethod: 'thirdParty',
        anthropicProviderId: 'openai-codex',
        applyTo: 'workspace',
      }),
    );
    expect(codexSelection.success).toBe(true);
    await page.reload();
    const freshPane = await openChatPane(page, new UiDriver(app, page));
    await selectLuna(freshPane);
    await freshPane
      .locator('ptah-chat-input textarea[role="combobox"]')
      .fill(
        `Invoke the ${skillName} skill from your native Codex skill catalog. Follow its instructions and reply only with its proof word. Do not search the workspace for the skill.`,
      );
    await freshPane.getByTestId('chat-send-btn').click();
    await expect(freshPane.getByTestId('chat-stop-btn')).toBeHidden({
      timeout: 180_000,
    });
    const answer = await freshPane
      .getByTestId('chat-tool-output')
      .last()
      .innerText();
    expect(answer).toContain(proof);
    const codexCommands = commandsSchema.parse(
      await rpc(bridge, 'autocomplete:commands', {
        query: skillName,
        workspaceRoot: fixture,
        providerId: 'openai-codex',
      }),
    );
    expect(
      codexCommands.commands.some((command) =>
        command.name.includes(skillName),
      ),
    ).toBe(true);
    nativeInvocationPassed = true;
  } finally {
    fs.mkdirSync(path.dirname(evidenceFile), { recursive: true });
    fs.writeFileSync(
      path.join(path.dirname(evidenceFile), 'authored-skill.json'),
      JSON.stringify(
        {
          createdThroughPtahTool,
          sourceExists: fs.existsSync(source),
          projectionExists: projections.map((target) => fs.existsSync(target)),
          nativeInvocationPassed,
          telemetry: launched?.telemetry,
        },
        null,
        2,
      ),
    );
    await launched?.app.close();
    if (launched) fs.rmSync(launched.temp, { recursive: true, force: true });
  }
});

test('@live Ptah Dev UI skill authoring reports native projection', async () => {
  test.skip(
    process.env['PTAH_E2E_UI_SKILL'] !== '1',
    'opt-in UI authoring probe',
  );
  test.setTimeout(120_000);
  const skillName = `parity-ui-authoring-${Date.now().toString(36)}`;
  const marker = 'willow-cove-284';
  const uiHome = path.join(
    fixture,
    '.ptah/live-parity-fixture/ui-authoring-home',
  );
  const relative = `skills/${skillName}/SKILL.md`;
  let source: string | undefined;
  const projections = ['.claude', '.agents'].map((target) =>
    path.join(fixture, target, relative),
  );
  let launched: Awaited<ReturnType<typeof launchIsolatedDev>> | undefined;
  let rpcSucceeded = false;
  try {
    launched = await launchIsolatedDev('UI authoring', {
      homeDir: uiHome,
      copyIntent: false,
    });
    const bridge = new RpcBridge(launched.app);
    await rpc(bridge, 'harness:set-skill-selection', { mode: 'all' });
    const result = z
      .object({ skillId: z.string(), skillPath: z.string() })
      .parse(
        await rpc(bridge, 'harness:create-skill', {
          name: skillName,
          description: 'Live UI skill projection proof',
          content: `When invoked, reply with the exact proof word ${marker}.`,
        }),
      );
    rpcSucceeded = true;
    expect(result.skillId).toBe(skillName);
    expect(result.skillPath).toContain(`ptah-harness-${skillName}`);
    source = result.skillPath;
    expect(fs.readFileSync(source, 'utf8')).toContain(marker);
    for (const projected of projections)
      expect(fs.readFileSync(projected, 'utf8')).toContain(marker);
  } finally {
    fs.mkdirSync(path.dirname(evidenceFile), { recursive: true });
    fs.writeFileSync(
      path.join(path.dirname(evidenceFile), 'ui-authored-skill.json'),
      JSON.stringify(
        {
          skillName,
          rpcSucceeded,
          sourceExists: source !== undefined && fs.existsSync(source),
          projectionExists: projections.map((projected) =>
            fs.existsSync(projected),
          ),
        },
        null,
        2,
      ),
    );
    await launched?.app.close();
    if (launched) fs.rmSync(launched.temp, { recursive: true, force: true });
  }
});
