/** Skill draft review visual gate. The coordinator runs this Electron spec. */
import { mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import type { Page } from '@playwright/test';
import { test, expect } from '../support/fixtures';
import { UI_RPC_ERROR_KEY } from '../support/ui-driver';

const ROOT = resolve(__dirname, '../../../..');
const OUT = resolve(
  ROOT,
  process.env['PTAH_SHOT_DIR'] ?? '.ptah/tmp/skill-drafts-shots',
);
const PHASE = process.env['PTAH_SHOT_PHASE'] ?? 'after';
const WORKSPACE = '/home/dev/demo-workspace';
const jpeg = {
  type: 'jpeg',
  quality: 75,
  scale: 'css',
  animations: 'disabled',
} as const;

function draftContent(name: string, body: string, tools: string[]): string {
  const toolLines =
    tools.length > 0
      ? `\nallowed_tools:\n${tools.map((t) => `  - ${t}`).join('\n')}`
      : '';
  return [
    '---',
    `name: "${name}"`,
    'description: "Checks the changelog before a release."',
    `source: harness${toolLines}`,
    '---',
    '',
    body,
    '',
  ].join('\n');
}

function drafts(now: number) {
  const workspaceBody =
    '# Release check\n\nRead CHANGELOG.md and compare it with the merged pull requests.\n' +
    'List every missing entry.\u200B Do not edit files.\n<b>Plain text only</b>';
  const userBody =
    '# Commit style\n\nWrite commit subjects in the imperative mood. Keep them under 72 characters.';
  const workspaceContent = draftContent('Release check', workspaceBody, [
    'Read',
    'Bash(git log:*)',
  ]);
  const userContent = draftContent('Commit style', userBody, []);
  return [
    {
      draftId: 'draft-release-check',
      skillId: 'release-check',
      name: 'Release check',
      description: 'Checks the changelog before a release.',
      scope: 'workspace',
      workspaceRoot: WORKSPACE,
      workspaceName: 'demo-workspace',
      destinationPath: `${WORKSPACE}/.ptah/plugins/ptah-harness-release-check/skills/release-check/SKILL.md`,
      allowedTools: ['Read', 'Bash(git log:*)'],
      content: workspaceContent,
      contentHash: 'a'.repeat(64),
      hiddenCharacters: [{ codePoint: 'U+200B', count: 1 }],
      proposedBy: {
        kind: 'agent',
        sessionId: '7f3c2a9e-51d4-4b8e-9a60-1c2d3e4f5a6b',
      },
      createdAt: new Date(now - 4 * 60_000).toISOString(),
      conflict: 'none',
    },
    {
      draftId: 'draft-commit-style',
      skillId: 'commit-style',
      name: 'Commit style',
      description: 'Commit message rules for every project.',
      scope: 'user',
      workspaceRoot: null,
      workspaceName: null,
      destinationPath:
        '/home/dev/.ptah/plugins/ptah-harness-commit-style/skills/commit-style/SKILL.md',
      allowedTools: [],
      content: userContent,
      contentHash: 'b'.repeat(64),
      hiddenCharacters: [],
      proposedBy: { kind: 'agent', sessionId: null },
      createdAt: new Date(now - 60 * 60_000).toISOString(),
      conflict: 'exists',
    },
  ];
}

async function settled(page: Page): Promise<void> {
  await expect(page.locator('[aria-busy="true"]')).toHaveCount(0);
  await page.evaluate(async () => {
    await document.fonts.ready;
    await new Promise<void>((done) =>
      requestAnimationFrame(() => requestAnimationFrame(() => done())),
    );
  });
}

async function setTheme(page: Page, theme: 'dark' | 'light'): Promise<void> {
  if ((await page.locator('html').getAttribute('data-theme-mode')) !== theme) {
    await page.getByRole('button', { name: 'Change theme' }).click();
    await page
      .getByRole('tab', {
        name: theme === 'dark' ? 'Dark' : 'Light',
        exact: true,
      })
      .click();
    // The tile list re-renders after the tab switch; wait for it, then pick
    // the first tile of the requested mode.
    await page.waitForTimeout(300);
    if (
      (await page.locator('html').getAttribute('data-theme-mode')) !== theme
    ) {
      await page.locator('button.theme-tile:visible').first().click();
    }
    await page.keyboard.press('Escape');
  }
  await expect(page.locator('html')).toHaveAttribute('data-theme-mode', theme);
}

test('captures the skill draft review section', async ({
  ui,
  mainWindow: page,
}) => {
  test.setTimeout(240_000);
  mkdirSync(OUT, { recursive: true });
  await ui.mockRpc({
    'workspace:getInfo': {
      folders: [WORKSPACE],
      root: WORKSPACE,
      activeFolder: WORKSPACE,
      name: 'demo-workspace',
    },
    // `before` shows the page without pending drafts: the review section is
    // not rendered, which is how the Skills page looked before drafts.
    // `load-error` shows the message and Retry button of a failed list call.
    'harness:skill-drafts-list':
      PHASE === 'load-error'
        ? { [UI_RPC_ERROR_KEY]: 'The draft list is not available right now.' }
        : { drafts: PHASE === 'before' ? [] : drafts(Date.now()) },
  });
  await ui.goto('marketplace');
  await page
    .getByRole('link', { name: /Skills/ })
    .first()
    .click();
  const heading =
    PHASE === 'before'
      ? page.getByRole('heading', { name: 'Skills & Plugins' }).first()
      : PHASE === 'load-error'
        ? page.getByText('Could not load skill drafts for review').first()
        : page.getByText('Waiting for your review').first();
  await expect(heading).toBeVisible();

  const cdp = await page.context().newCDPSession(page);
  const resize = async (width: number, height = 1200): Promise<void> => {
    await cdp.send('Emulation.setDeviceMetricsOverride', {
      width,
      height,
      deviceScaleFactor: 1,
      mobile: false,
    });
    await expect.poll(() => page.evaluate(() => window.innerWidth)).toBe(width);
    await settled(page);
  };
  const shot = async (name: string): Promise<void> => {
    await settled(page);
    await heading.scrollIntoViewIfNeeded();
    await page.screenshot({
      ...jpeg,
      path: join(OUT, `skill-drafts-${name}-${PHASE}.jpg`),
    });
  };
  const openContent = async (): Promise<void> => {
    const toggle = page.getByRole('button', { name: /full content/i }).first();
    if (await toggle.isVisible()) await toggle.click();
  };

  try {
    await setTheme(page, 'dark');
    await resize(1440);
    await shot('closed-dark-1440');
    await openContent();
    await shot('dark-1440');
    await resize(390, 1400);
    await shot('dark-390');
    await resize(1440);
    await setTheme(page, 'light');
    await shot('light-1440');
    await resize(390, 1400);
    await shot('light-390');
  } finally {
    await cdp
      .send('Emulation.clearDeviceMetricsOverride')
      .catch(() => undefined);
    await cdp.detach().catch(() => undefined);
  }
});
