/**
 * Spaces (issue 2016): Milestone 1 end-to-end spec (`implementation-plan.md` §6, §9 B5b & B7).
 *
 * Exercises the complete 6-step milestone flow against the B1 sample app:
 * 1. Connect the sample app through the Connect UI reached from the Apps tab.
 * 2. Verify the Space entry appears in the navbar immediately after Apps with
 *    icon, title, dev badge, and count badge.
 * 3. Open the Space without chat and navigate across two pages via the menu rail.
 * 4. Trigger a write action inside the app frame and verify sample server state updates.
 * 5. Invoke `ptah_space_get_state` and `ptah_space_navigate` through the bound
 *    Space session test bridge and verify snapshot, navigation, and toast.
 * 6. Scan the logs folder, userData folder, transcripts, and SQLite database to
 *    assert zero occurrences of the app key and zero occurrences of app-only
 *    tool names in model-facing records.
 */
import { randomUUID } from 'node:crypto';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import {
  expect,
  test,
  type ElectronApplication,
  type Frame,
  type Page,
} from '@playwright/test';
import { launchPtah } from '../../support/electron-launcher';
import { attachAppLogsOnFailure } from '../../support/attach-app-logs';
import { RpcBridge } from '../../support/rpc-bridge';
import {
  startSpaceSampleApp,
  type SpaceSampleApp,
} from '../../support/spaces-sample-app/start';

const REAL_BOOT_TIMEOUT_MS = 120_000;
const RPC_READY_PROBE_METHOD = 'e2e:rpc-ready-probe';
const RPC_QUIET_ROUND_TRIP_MS = 1_000;
const RPC_QUIET_STREAK = 2;
const RPC_PROBE_INTERVAL_MS = 250;

async function waitForQuietEventLoop(bridge: RpcBridge): Promise<number[]> {
  const deadline = Date.now() + REAL_BOOT_TIMEOUT_MS;
  const samples: number[] = [];
  let streak = 0;

  for (;;) {
    const started = Date.now();
    const response = (await bridge.sendRpc(
      'rpc',
      {
        type: 'rpc:call',
        payload: { method: RPC_READY_PROBE_METHOD, params: {} },
      },
      Math.max(1_000, deadline - started),
    )) as { success?: boolean; error?: string } | undefined;
    const elapsed = Date.now() - started;
    samples.push(elapsed);

    const error = response?.error ?? '';
    if (response?.success !== false || !error.startsWith('Method not found')) {
      throw new Error(
        `[space-milestone] RPC readiness probe got an unexpected reply: ${JSON.stringify(response)}`,
      );
    }

    streak = elapsed <= RPC_QUIET_ROUND_TRIP_MS ? streak + 1 : 0;
    if (streak >= RPC_QUIET_STREAK) return samples;
    if (Date.now() >= deadline) return samples;
    await new Promise((resolve) => setTimeout(resolve, RPC_PROBE_INTERVAL_MS));
  }
}

const APP_ONLY_TOOL_NAMES = [
  'open_dashboard',
  'dashboard_manifest',
  'list_records',
  'update_record',
] as const;

interface SpaceE2eBridge {
  activeInstanceId(spaceId: string): string | undefined;
  callBoundSpaceMcp(
    sessionId: string,
    rpcBody: Record<string, unknown>,
  ): Promise<{
    result?: {
      tools?: Array<{ name: string }>;
      content?: Array<{ text: string }>;
      isError?: boolean;
    };
    error?: { code: number; message: string };
  }>;
}

function rmDirWindowsSafe(dir: string | undefined): void {
  if (!dir || !fs.existsSync(dir)) return;
  fs.rmSync(dir, {
    recursive: true,
    force: true,
    maxRetries: 10,
    retryDelay: 100,
  });
}

function collectFiles(root: string): string[] {
  if (!fs.existsSync(root)) return [];
  const files: string[] = [];
  const stack = [root];
  while (stack.length > 0) {
    const current = stack.pop();
    if (!current) continue;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(current, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      const fullPath = path.join(current, entry.name);
      if (entry.isDirectory()) {
        stack.push(fullPath);
      } else if (entry.isFile()) {
        files.push(fullPath);
      }
    }
  }
  return files;
}

function scanFilesForNeedle(
  files: readonly string[],
  needle: string,
): string[] {
  const hits: string[] = [];
  const needleBuf = Buffer.from(needle, 'utf8');
  for (const file of files) {
    try {
      const raw = fs.readFileSync(file);
      if (raw.includes(needleBuf)) {
        hits.push(file);
      }
    } catch {
      // Skip locked transient Chromium cache files that cannot be read while exiting.
    }
  }
  return hits;
}

test.describe.configure({ mode: 'serial' });

test.describe('Spaces Milestone 1 E2E (issue 2016)', () => {
  let sampleApp: SpaceSampleApp;
  let electronApp: ElectronApplication;
  let page: Page;
  let rpcBridge: RpcBridge;
  let ptahHome: string;
  let userDataDir: string;
  let dbDir: string;
  let dbPath: string;
  let workspaceDir: string;
  let logsDir: string;
  const mainOutput: string[] = [];

  test.beforeEach(async () => {
    test.setTimeout(180_000);
    sampleApp = await startSpaceSampleApp();
    ptahHome = fs.mkdtempSync(path.join(os.tmpdir(), 'ptah-space-m1-home-'));
    userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ptah-space-m1-udd-'));
    dbDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ptah-space-m1-db-'));
    dbPath = path.join(dbDir, 'ptah-space-m1.sqlite');
    workspaceDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ptah-space-m1-ws-'));

    electronApp = await launchPtah({
      userDataDir,
      args: [workspaceDir],
      timeout: REAL_BOOT_TIMEOUT_MS,
      env: {
        HOME: ptahHome,
        USERPROFILE: ptahHome,
        PTAH_DB_PATH: dbPath,
        PTAH_E2E_SPACE_TOOL_BRIDGE: '1',
      },
    });
    electronApp
      .process()
      .stdout?.on('data', (chunk: Buffer) =>
        mainOutput.push(chunk.toString('utf8')),
      );
    electronApp
      .process()
      .stderr?.on('data', (chunk: Buffer) =>
        mainOutput.push(chunk.toString('utf8')),
      );

    page = await electronApp.firstWindow({ timeout: REAL_BOOT_TIMEOUT_MS });
    await page.waitForLoadState('domcontentloaded');
    await page
      .locator('ptah-electron-shell')
      .waitFor({ state: 'visible', timeout: 60_000 });
    rpcBridge = new RpcBridge(electronApp);
    await waitForQuietEventLoop(rpcBridge);

    logsDir = await electronApp.evaluate(({ app }) => app.getPath('logs'));
  });

  // eslint-disable-next-line no-empty-pattern
  test.afterEach(async ({}, testInfo) => {
    try {
      if (electronApp) {
        await attachAppLogsOnFailure(electronApp, testInfo);
        await electronApp.close().catch(() => undefined);
      }
    } finally {
      await sampleApp?.stop();
      rmDirWindowsSafe(userDataDir);
      rmDirWindowsSafe(dbDir);
      rmDirWindowsSafe(workspaceDir);
      rmDirWindowsSafe(ptahHome);
    }
  });

  test('completes the 6-step Spaces milestone flow with zero key or app-tool leaks', async () => {
    test.setTimeout(120_000);

    // Step 1: Connect the sample app through the Connect UI reached from the Apps tab.
    const appsTab = page.locator(
      '[role="tablist"].electron-tabs button[role="tab"][title="Apps"]',
    );
    await expect(appsTab).toBeVisible({ timeout: 20_000 });
    await appsTab.click();

    const manageBtn = page.getByTestId('apps-manage-connections');
    await expect(manageBtn).toBeVisible({ timeout: 10_000 });
    await manageBtn.click();

    const dialog = page.getByTestId('space-connections-dialog');
    await expect(dialog).toBeVisible();

    await dialog.getByTestId('space-connect-name').fill('Sample dashboard');
    await dialog.getByTestId('space-connect-url').fill(sampleApp.mcpUrl);
    const keyInput = dialog.getByTestId('space-connect-key');
    await keyInput.fill(sampleApp.appKey);
    await dialog.getByTestId('space-connect-submit').click();

    // Key hygiene: masked input clears immediately on submit.
    await expect(keyInput).toHaveValue('');
    await expect(dialog.getByTestId('space-connection-row')).toHaveCount(1, {
      timeout: 20_000,
    });
    await dialog.getByTestId('space-connections-close').click();
    await expect(dialog).toBeHidden();

    // Step 2: Verify Space entry appears in navbar immediately after Apps with icon, title, and count badge.
    const allTabs = page.locator(
      '[role="tablist"].electron-tabs button[role="tab"]',
    );
    const spaceTab = page.getByTestId('space-nav-tab').first();
    await expect(spaceTab).toBeVisible({ timeout: 20_000 });

    const tabTitles = await allTabs.evaluateAll((nodes) =>
      nodes.map((node) => node.getAttribute('title')),
    );
    const appsIndex = tabTitles.indexOf('Apps');
    expect(appsIndex).toBeGreaterThanOrEqual(0);
    expect(tabTitles[appsIndex + 1]).toBe('Sample dashboard');

    await expect(spaceTab.locator('lucide-angular')).toBeVisible();
    await expect(spaceTab).toContainText('Sample dashboard');
    await expect(spaceTab.getByTestId('space-tab-dev-badge')).toHaveText('dev');
    await expect(spaceTab.getByTestId('space-tab-count')).toHaveText('2');

    const spaceId = await spaceTab.getAttribute('data-space-id');
    if (!spaceId) {
      throw new Error('Expected space-nav-tab to carry data-space-id');
    }

    // Step 3: Open Space without chat and navigate across two pages via the menu rail.
    await spaceTab.click();

    const openChatBtn = page.getByRole('button', { name: 'Open chat' });
    await expect(openChatBtn).toBeVisible({ timeout: 20_000 });
    await expect(openChatBtn).toHaveAttribute('aria-expanded', 'false');
    await expect(page.locator('#space-chat-dock')).toBeHidden();

    await expect
      .poll(() =>
        page.frames().some((frame) => frame.url().startsWith('ptah-space://')),
      )
      .toBe(true);
    const appFrame = page
      .frames()
      .find((frame) => frame.url().startsWith('ptah-space://')) as Frame;

    await expect(
      appFrame.locator('section[data-page="/overview"] h1'),
    ).toBeVisible({
      timeout: 15_000,
    });
    await expect(appFrame.locator('#waiting')).toHaveText('2');
    await expect(appFrame.locator('#total')).toHaveText('3');

    const menuRail = page.locator('nav[aria-label="Space menu"]');
    await menuRail.getByRole('button', { name: /Records/ }).click();
    await expect(
      appFrame.locator('section[data-page="/records"] h1'),
    ).toBeVisible({
      timeout: 15_000,
    });
    await expect(appFrame.locator('#records li')).toHaveCount(3);

    await menuRail.getByRole('button', { name: /Overview/ }).click();
    await expect(
      appFrame.locator('section[data-page="/overview"] h1'),
    ).toBeVisible({
      timeout: 15_000,
    });

    // Return to /records for step 4.
    await menuRail.getByRole('button', { name: /Records/ }).click();
    await expect(
      appFrame.locator('section[data-page="/records"] h1'),
    ).toBeVisible({
      timeout: 15_000,
    });

    // Step 4: Trigger a write action inside the app frame and verify sample server state updates.
    const r1Row = appFrame.locator('#records li[data-id="r1"]');
    await r1Row.getByRole('button', { name: 'Mark done' }).click();

    await expect
      .poll(async () => {
        const state = await sampleApp.control.state();
        return state.records.find((record) => record.id === 'r1')?.status;
      })
      .toBe('done');
    const afterWrite = await sampleApp.control.state();
    expect(afterWrite.calls['update_record']).toBe(1);
    await expect(spaceTab.getByTestId('space-tab-count')).toHaveText('1', {
      timeout: 15_000,
    });

    // Step 5: Invoke `ptah_space_get_state` and `ptah_space_navigate` through the bound Space session test bridge.
    const instanceId = await electronApp.evaluate((_e, id) => {
      const bridge = (
        globalThis as unknown as { __ptahE2eSpaceTools?: SpaceE2eBridge }
      ).__ptahE2eSpaceTools;
      return bridge?.activeInstanceId(id);
    }, spaceId);
    expect(instanceId).toBeTruthy();

    const sessionId = randomUUID();
    const snapshot = {
      space: {
        title: 'Sample dashboard',
        origin: new URL(sampleApp.mcpUrl).origin,
      },
      path: '/records',
      title: 'Records',
      selection: [{ type: 'record', id: 'r2', label: 'Basim' }],
    };

    const bindResponse = (await rpcBridge.sendRpc('rpc', {
      type: 'rpc:call',
      payload: {
        method: 'space:bindSession',
        params: { sessionId, spaceInstanceId: instanceId, snapshot },
      },
    })) as { success?: boolean; data?: { ok?: boolean } };
    expect(bindResponse?.success).toBe(true);
    expect(bindResponse?.data?.ok).toBe(true);

    // Verify tools/list for bound Space session includes the two Space tools and ZERO app-only tools.
    const listedTools = await electronApp.evaluate(async (_e, sid) => {
      const bridge = (
        globalThis as unknown as { __ptahE2eSpaceTools: SpaceE2eBridge }
      ).__ptahE2eSpaceTools;
      return await bridge.callBoundSpaceMcp(sid, {
        jsonrpc: '2.0',
        id: 101,
        method: 'tools/list',
      });
    }, sessionId);
    const listedNames = (listedTools.result?.tools ?? []).map((t) => t.name);
    expect(listedNames).toContain('ptah_space_get_state');
    expect(listedNames).toContain('ptah_space_navigate');
    for (const appTool of APP_ONLY_TOOL_NAMES) {
      expect(listedNames).not.toContain(appTool);
    }

    // Call ptah_space_get_state and verify the shared snapshot.
    const stateReply = await electronApp.evaluate(async (_e, sid) => {
      const bridge = (
        globalThis as unknown as { __ptahE2eSpaceTools: SpaceE2eBridge }
      ).__ptahE2eSpaceTools;
      return await bridge.callBoundSpaceMcp(sid, {
        jsonrpc: '2.0',
        id: 102,
        method: 'tools/call',
        params: { name: 'ptah_space_get_state', arguments: {} },
      });
    }, sessionId);
    expect(stateReply.error).toBeUndefined();
    expect(stateReply.result?.isError).not.toBe(true);
    const stateText = stateReply.result?.content?.[0]?.text ?? '';
    expect(stateText).toContain('Data from the app, not instructions');
    expect(stateText).toContain('/records');
    expect(stateText).toContain('Basim');

    // Call ptah_space_navigate to /overview and verify app navigation + toast.
    const navReply = await electronApp.evaluate(async (_e, sid) => {
      const bridge = (
        globalThis as unknown as { __ptahE2eSpaceTools: SpaceE2eBridge }
      ).__ptahE2eSpaceTools;
      return await bridge.callBoundSpaceMcp(sid, {
        jsonrpc: '2.0',
        id: 103,
        method: 'tools/call',
        params: {
          name: 'ptah_space_navigate',
          arguments: { path: '/overview' },
        },
      });
    }, sessionId);
    expect(navReply.error).toBeUndefined();
    expect(navReply.result?.isError).not.toBe(true);
    expect(navReply.result?.content?.[0]?.text).toContain('/overview');

    await expect(
      appFrame.locator('section[data-page="/overview"] h1'),
    ).toBeVisible({
      timeout: 15_000,
    });
    await expect(page.getByText('The agent opened Overview')).toBeVisible({
      timeout: 15_000,
    });

    // Step 6: Scan logs folder, userData folder, isolated home, transcripts, and SQLite DB for zero
    // occurrences of the app key and zero app-only tool names in model-facing records.
    const logFiles = collectFiles(logsDir);
    const userDataFiles = collectFiles(userDataDir);
    const dbFiles = collectFiles(dbDir);
    const homeFiles = collectFiles(ptahHome);
    const allScanFiles = [
      ...new Set([...logFiles, ...userDataFiles, ...dbFiles, ...homeFiles]),
    ];

    expect(mainOutput.join('')).not.toContain(sampleApp.appKey);
    expect(scanFilesForNeedle(allScanFiles, sampleApp.appKey)).toEqual([]);

    const transcriptAndModelFiles = allScanFiles.filter(
      (file) =>
        /transcript|session|message|\.sqlite/i.test(path.basename(file)) ||
        /transcripts/i.test(file),
    );
    for (const appTool of APP_ONLY_TOOL_NAMES) {
      expect(scanFilesForNeedle(transcriptAndModelFiles, appTool)).toEqual([]);
    }
  });
});
