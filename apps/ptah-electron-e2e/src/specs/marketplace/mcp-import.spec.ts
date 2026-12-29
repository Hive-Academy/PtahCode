import * as fs from 'node:fs';
import * as path from 'node:path';
import {
  MCP_IMPORT_BLOCKER_COPY,
  MCP_IMPORT_MASK,
} from '@ptah-extension/shared';
import { attachAppLogsOnFailure } from '../../support/attach-app-logs';
import { setTheme } from '../../support/axe';
import { launchPtah } from '../../support/electron-launcher';
import { expect, test as realTest } from '../../support/real-rpc-fixtures';
import {
  createIsolatedPtahHome,
  type IsolatedPtahHome,
} from '../../support/tray-home';

/**
 * Marketplace → MCP servers → "Import from your CLIs" (issue #1503).
 *
 * Nothing is mocked: the real host scans sample CLI config files and records
 * the import, so the RPC contract and the masking are exercised end to end.
 * Also the visual evidence for the section, in both themes, as test output.
 *
 * The app runs in a temporary home that this spec creates and passes itself.
 * The scan reads home config files and the import writes `~/.ptah`, so neither
 * may ever resolve to the home of the person who runs the suite.
 */

const SECRET = 'SECRET_VALUE_123';
/** Not secret-looking, yet an environment value is never shown either. */
const ENV_VALUE = 'env-value-not-shown';

/**
 * Sample servers. The commands name no real program, so nothing can start.
 * `has-secret` and `needs-token` are the two blocked cases. The others hold no
 * environment or header value: importing one would need the secret store of the
 * operating system, which a headless runner may not have.
 */
const CLAUDE_SERVERS = {
  acme: {
    command: 'ptah-e2e-no-such-command',
    args: ['serve', '--mode', 'read only'],
  },
  docs: { type: 'http', url: 'http://127.0.0.1:9/docs' },
  'has-secret': {
    command: 'ptah-e2e-no-such-command',
    args: [`--token=${SECRET}`],
    env: { ACME_TOKEN: SECRET, ACME_REGION: ENV_VALUE },
  },
  'needs-token': {
    type: 'http',
    url: 'http://127.0.0.1:9/token',
    headers: { Authorization: 'Bearer ${PTAH_E2E_MISSING_TOKEN}' },
  },
};

const CODEX_CONFIG = `[mcp_servers.docs]
url = "http://127.0.0.1:9/docs"
`;

const BOOT_TIMEOUT_MS = 120_000;

function claudeConfigPath(home: string): string {
  return path.join(home, '.claude.json');
}

function readClaudeServers(home: string): unknown {
  const parsed = JSON.parse(
    fs.readFileSync(claudeConfigPath(home), 'utf8'),
  ) as { mcpServers?: unknown };
  return parsed.mcpServers;
}

const test = realTest.extend<{ isolatedHome: IsolatedPtahHome }>({
  // eslint-disable-next-line no-empty-pattern
  isolatedHome: async ({}, use) => {
    const isolated = createIsolatedPtahHome();
    try {
      fs.writeFileSync(
        claudeConfigPath(isolated.home),
        JSON.stringify({ mcpServers: CLAUDE_SERVERS }, null, 2),
      );
      const codexDir = path.join(isolated.home, '.codex');
      fs.mkdirSync(codexDir);
      fs.writeFileSync(path.join(codexDir, 'config.toml'), CODEX_CONFIG);
      await use(isolated);
    } finally {
      isolated.cleanup();
    }
  },

  electronApp: async ({ repo, isolatedHome }, use, testInfo) => {
    const { home } = isolatedHome;
    const app = await launchPtah({
      args: [repo.root],
      env: {
        HOME: home,
        USERPROFILE: home,
        // Both relocate a CLI's config dir, so a value inherited from the
        // shell would lead the scan back to a real one.
        CLAUDE_CONFIG_DIR: home,
        CODEX_HOME: path.join(home, '.codex'),
      },
      timeout: BOOT_TIMEOUT_MS,
    });
    try {
      await use(app);
    } finally {
      await attachAppLogsOnFailure(app, testInfo);
      await app.close().catch(() => undefined);
    }
  },
});

test.describe('Marketplace MCP import (issue #1503)', () => {
  // A real first boot runs every migration before the test body starts.
  test.setTimeout(240_000);

  test('scans, lists and imports servers from the CLIs', async ({
    ui,
    isolatedHome,
  }, testInfo) => {
    const { home } = isolatedHome;
    const page = ui.page;
    // Keeps the first-run redirect away from the surface under test.
    await page.evaluate(() =>
      localStorage.setItem(
        'ptah.onboarding.v1',
        JSON.stringify({ shownAt: new Date().toISOString() }),
      ),
    );

    await ui.goto('marketplace');
    await page
      .locator('[data-testid="marketplace-nav"] [data-nav-id="servers"]')
      .click();

    const section = page.locator('[data-testid="mcp-import-section"]');
    const startTheme =
      (await page.locator('html').getAttribute('data-theme-mode')) === 'light'
        ? 'light'
        : 'dark';
    const capture = async (state: string): Promise<void> => {
      for (const theme of ['light', 'dark'] as const) {
        await setTheme(page, theme);
        await section.screenshot({
          path: testInfo.outputPath(`import-${state}-${theme}.png`),
        });
      }
      // Later steps run in the mode the app started in.
      await setTheme(page, startTheme);
    };

    // Idle first: nothing is read before the user asks.
    const scanButton = section.locator('[data-testid="mcp-import-scan"]');
    await expect(scanButton).toHaveText('Scan your CLIs');
    await expect(section.locator('[data-testid="mcp-import-row"]')).toHaveCount(
      0,
    );
    await capture('idle');
    await scanButton.click();

    const claudeRow = (serverKey: string) =>
      section.locator(
        `[data-testid="mcp-import-row"][data-provider="claude"][data-server-key="${serverKey}"]`,
      );
    await expect(
      claudeRow('acme').locator('[data-testid="mcp-import-transport"]'),
    ).toHaveText('Local command');
    await expect(
      claudeRow('acme').locator('[data-testid="mcp-import-origin"]'),
    ).toContainText(claudeConfigPath(home));
    await expect(
      claudeRow('docs').locator('[data-testid="mcp-import-transport"]'),
    ).toHaveText('HTTP');
    await expect(
      claudeRow('docs').locator('[data-testid="mcp-import-duplicate"]'),
    ).toContainText('Already in Ptah: docs');

    // Each row shows what would run, and names without values.
    await expect(
      claudeRow('acme').locator('[data-testid="mcp-import-endpoint"]'),
    ).toHaveText('ptah-e2e-no-such-command serve --mode "read only"');
    await expect(
      claudeRow('has-secret').locator('[data-testid="mcp-import-env-names"]'),
    ).toContainText('ACME_TOKEN, ACME_REGION');
    await expect(
      claudeRow('docs').locator('[data-testid="mcp-import-endpoint"]'),
    ).toHaveText('http://127.0.0.1:9/docs');
    await expect(
      claudeRow('has-secret').locator('[data-testid="mcp-import-endpoint"]'),
    ).toContainText(MCP_IMPORT_MASK);

    // A blocked row says why in fixed copy and cannot be ticked.
    for (const [serverKey, code] of [
      ['has-secret', 'secret-value'],
      ['needs-token', 'host-variable'],
    ] as const) {
      const blocked = claudeRow(serverKey);
      await expect(
        blocked.locator('[data-testid="mcp-import-blocker"]'),
      ).toHaveText(MCP_IMPORT_BLOCKER_COPY[code]);
      await expect(
        blocked.locator('[data-testid="mcp-import-check"]'),
      ).toBeDisabled();
    }
    await expect(
      section.locator('[data-testid="mcp-import-approval-hint"]'),
    ).toBeVisible();

    // Every scanned file is inside the temporary home.
    const scannedPaths = await section
      .locator('[data-testid="mcp-import-source"] code')
      .allTextContents();
    expect(scannedPaths.length).toBeGreaterThan(0);
    for (const scanned of scannedPaths) {
      expect(scanned.trim().startsWith(home)).toBe(true);
    }
    const markup = await section.innerHTML();
    expect(markup).not.toContain(SECRET);
    expect(markup).not.toContain(ENV_VALUE);
    await capture('scanned');

    // Select all leaves the blocked rows unticked.
    await section.locator('[data-testid="mcp-import-select-all"]').click();
    await expect(
      claudeRow('acme').locator('[data-testid="mcp-import-check"]'),
    ).toBeChecked();
    for (const serverKey of ['has-secret', 'needs-token']) {
      await expect(
        claudeRow(serverKey).locator('[data-testid="mcp-import-check"]'),
      ).not.toBeChecked();
    }
    await section.locator('[data-testid="mcp-import-clear"]').click();

    await claudeRow('acme').locator('[data-testid="mcp-import-check"]').click();
    await section.locator('[data-testid="mcp-import-import"]').click();
    await expect(
      section.locator('[data-testid="mcp-import-outcome"]'),
    ).toHaveText('1 imported');
    // A local command is recorded, but not served before the user approves it.
    await expect(
      section.locator('[data-testid="mcp-import-outcome-approval"]'),
    ).toBeVisible();
    // The re-scan reports only what is new, so the imported row leaves.
    await expect(claudeRow('acme')).toHaveCount(0);
    await capture('imported');

    // Recorded in Ptah's own file; the CLI's servers are as they were.
    const recorded = fs.readFileSync(
      path.join(home, '.ptah', 'mcp-installed.json'),
      'utf8',
    );
    expect(recorded).toContain('acme');
    expect(recorded).not.toContain(SECRET);
    expect(readClaudeServers(home)).toEqual(CLAUDE_SERVERS);
  });
});
