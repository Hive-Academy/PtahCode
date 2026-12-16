import { test, expect } from '../../support/fixtures';
import type { McpImportScanResult } from '@ptah-extension/shared';

/**
 * Marketplace → MCP servers → "Import from your CLIs" (issue #1503).
 *
 * Drives the real renderer against the fake RPC bridge: scan lists what the
 * mocked host found, a tick plus Import sends ids and a scope (never a
 * config), and the outcome line reports the result. Also the visual evidence
 * for the section: one screenshot per theme, idle and populated, written under
 * `.ptah/specs/TASK_2026_2495_1503/visual/` (git ignored).
 */

const CLAUDE_PATH = 'C:\\Users\\me\\.claude.json';
const CODEX_PATH = 'C:\\Users\\me\\.codex\\config.toml';

const SCAN: McpImportScanResult = {
  sources: [
    {
      id: `claude:${CLAUDE_PATH}`,
      provider: 'claude',
      configPath: CLAUDE_PATH,
      status: 'ok',
      serverCount: 2,
    },
    {
      id: `codex:${CODEX_PATH}`,
      provider: 'codex',
      configPath: CODEX_PATH,
      status: 'missing',
      serverCount: 0,
    },
  ],
  servers: [
    {
      id: `claude:${CLAUDE_PATH}#acme`,
      serverKey: 'acme',
      provider: 'claude',
      sourceId: `claude:${CLAUDE_PATH}`,
      configPath: CLAUDE_PATH,
      transport: 'stdio',
      config: { type: 'stdio', command: 'npx', args: ['-y', 'acme-mcp'] },
      state: 'new',
      duplicatesOf: [],
      blockers: [],
      selectable: true,
    },
    {
      id: `claude:${CLAUDE_PATH}#docs`,
      serverKey: 'docs',
      provider: 'claude',
      sourceId: `claude:${CLAUDE_PATH}`,
      configPath: CLAUDE_PATH,
      transport: 'http',
      config: { type: 'http', url: 'https://docs.example.com/mcp' },
      state: 'new',
      duplicatesOf: ['docs'],
      blockers: [],
      selectable: true,
    },
    {
      id: `claude:${CLAUDE_PATH}#needs-token`,
      serverKey: 'needs-token',
      provider: 'claude',
      sourceId: `claude:${CLAUDE_PATH}`,
      configPath: CLAUDE_PATH,
      transport: 'http',
      config: {
        type: 'http',
        url: 'https://token.example.com/mcp',
        headers: { Authorization: '' },
      },
      state: 'new',
      duplicatesOf: [],
      blockers: [
        {
          code: 'unset-env',
          message:
            'Uses environment variables that are not set on this computer.',
          variables: ['MISSING_TOKEN'],
        },
      ],
      selectable: false,
    },
  ],
  empty: false,
};

const IMPORT = {
  results: [
    {
      id: `claude:${CLAUDE_PATH}#acme`,
      serverKey: 'acme',
      status: 'imported',
    },
  ],
  imported: 1,
  updated: 0,
  unchanged: 0,
  failed: 0,
};

test.describe('Marketplace MCP import (issue #1503)', () => {
  test('scans, lists and imports servers from the CLIs', async ({
    ui,
  }, testInfo) => {
    const page = ui.page;
    await ui.mockRpc({
      // The installed page's own reads, with valid shapes: the fake bridge
      // answers `{}` for an unmocked method, and a store that reads
      // `result.servers` of `{}` throws inside change detection.
      'mcpDirectory:listInstalled': { servers: [] },
      'mcpDirectory:listOAuthConnected': { servers: [] },
      'capabilities:getState': { entries: [] },
      'mcpDirectory:scanImportSources': SCAN,
      'mcpDirectory:importCliServers': IMPORT,
    });

    await ui.goto('marketplace');
    await page
      .locator('[data-testid="marketplace-nav"] [data-nav-id="servers"]')
      .click();

    const section = page.locator('[data-testid="mcp-import-section"]');
    await expect(section).toBeVisible();

    // Idle first: nothing is read before the user asks.
    await expect(
      section.locator('[data-testid="mcp-import-scan"]'),
    ).toBeVisible();
    await section.screenshot({
      path: testInfo.outputPath('import-idle-ptah-glass.png'),
    });

    await section.locator('[data-testid="mcp-import-scan"]').click();

    const rows = section.locator('[data-testid="mcp-import-row"]');
    await expect(rows).toHaveCount(3);
    await expect(
      section.locator('[data-testid="mcp-import-transport"]'),
    ).toHaveText(['Local command', 'HTTP', 'HTTP']);
    await expect(
      section.locator('[data-testid="mcp-import-duplicate"]'),
    ).toContainText('Already in Ptah: docs');
    await expect(
      section.locator('[data-testid="mcp-import-blocker"]'),
    ).toContainText('not set on this computer');
    // A blocked row cannot be ticked.
    await expect(
      rows
        .filter({ hasText: 'needs-token' })
        .locator('[data-testid="mcp-import-check"]'),
    ).toBeDisabled();

    await section.screenshot({
      path: testInfo.outputPath('import-scanned-ptah-glass.png'),
    });

    // Tick the first row and import it into this workspace.
    await rows
      .filter({ hasText: 'acme' })
      .locator('[data-testid="mcp-import-check"]')
      .click();
    await section.locator('[data-testid="mcp-import-import"]').click();
    await expect(
      section.locator('[data-testid="mcp-import-outcome"]'),
    ).toHaveText('1 imported');

    // The params the host received: ids and a scope, never a config.
    const calls = await ui.getObservedCalls('mcpDirectory:importCliServers');
    expect(calls).toHaveLength(1);
    expect(calls[0].params).toEqual({
      ids: [`claude:${CLAUDE_PATH}#acme`],
      scope: 'workspace',
    });

    // Second theme: repaint the same surface and capture it again.
    await page.evaluate(() => {
      document.documentElement.setAttribute('data-theme', 'anubis-light');
    });
    await section.screenshot({
      path: testInfo.outputPath('import-scanned-anubis-light.png'),
    });
  });
});
