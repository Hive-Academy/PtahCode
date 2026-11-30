import { randomUUID } from 'crypto';
import { test, expect } from '../../support/fixtures';

/**
 * Agent markdown file links, end to end (TASK_2026_413 Batch 8c, AC 19-22, 27;
 * updated for issue #1524).
 *
 * Every unit spec in this task proves one hop: the marked extension emits the
 * data attribute, the document listener intercepts the click, the router picks
 * a workspace, the display dock opens the file. None of them can prove the
 * chain holds inside the real Electron renderer, where the dock is a LAZY
 * chunk, the transcript is re-rendered on every streaming delta, and a missed
 * `preventDefault()` would navigate the window away from the app — the one
 * failure a unit spec structurally cannot see.
 *
 * So this spec drives real clicks on markdown the agent "wrote", through the
 * same `chat:chunk` seam `empty-assistant-envelope.spec.ts` uses, and asserts
 * on the observed RPC calls plus the window's own URL.
 *
 * Every chat file link — code, markdown, or a file outside the workspace —
 * opens the SAME display dock; none of them ever reaches the Git panel's
 * review shell (issue #1524). A code or other non-binary extension is a
 * `text-file`: the dock reads it through `file:viewContent` and shows it
 * read-only, the same backend call a markdown link already used. A read that
 * fails (outside every open workspace, binary, too large, ...) falls back to
 * the backend's own message, with an "Open in editor" button whenever the
 * backend allows it — covered at the component level
 * (`display-file-viewer.component.spec.ts`), since the button and its
 * outside-workspace confirm step render inside the detached Display window,
 * which this spec does not open. The window is asserted, never resized: the
 * default (1200x800) is the geometry the feature is designed at.
 */

const WORKSPACE = 'C:\\ptah-e2e-ws';
const CHAT_CHUNK = 'chat:chunk';
const ASSISTANT_BUBBLE = '[data-testid="chat-tool-output"]';

/**
 * The agent's reply. Four link shapes plus one inline code span:
 * a relative path with line:column, an absolute drive path to markdown, an
 * http link, and `src/inline.ts:4` in backticks, which must NOT become a link.
 */
const AGENT_MARKDOWN = [
  'See [a](src/a.ts:12:3) for the change.',
  '',
  'The doc is [b](C:\\ptah-e2e-ws\\docs\\readme.md).',
  '',
  'Also `src/inline.ts:4` and [c](https://example.com/a.ts).',
].join('\n');

function chunk(sessionId: string, event: Record<string, unknown>) {
  return { type: CHAT_CHUNK, payload: { sessionId, event } };
}

function assistantText(sessionId: string, text: string) {
  const messageId = randomUUID();
  const t0 = Date.now();
  const base = {
    sessionId,
    messageId,
    source: 'complete' as const,
  };
  return [
    chunk(sessionId, {
      ...base,
      id: randomUUID(),
      eventType: 'message_start',
      timestamp: t0,
      role: 'assistant',
    }),
    chunk(sessionId, {
      ...base,
      id: randomUUID(),
      eventType: 'text_delta',
      timestamp: t0 + 1,
      delta: text,
      blockIndex: 0,
    }),
    chunk(sessionId, {
      ...base,
      id: randomUUID(),
      eventType: 'message_complete',
      timestamp: t0 + 2,
    }),
    chunk(sessionId, {
      id: randomUUID(),
      eventType: 'turn_state',
      timestamp: t0 + 3,
      sessionId,
      messageId: `turn-state-${sessionId}`,
      phase: 'idle',
      revision: 1,
      backgroundTasks: [],
      sessionCrons: [],
      terminalReason: 'completed',
    }),
  ];
}

/**
 * `file:viewContent` stands in for the backend policy. It answers by path so
 * one mock covers the markdown preview, the in-workspace text-file read, and
 * the outside-roots refusal.
 */
const FILE_VIEW_CONTENT = `(params) => {
  if (params.path.includes('outside')) return {
    success: false,
    reason: 'outside-roots',
    error: 'This file is outside the open workspaces.',
    absolutePath: 'C:\\\\outside\\\\blocked.ts',
    externalOpenAllowed: true
  };
  if (/\\.(md|markdown|mdx)$/i.test(params.path)) return {
    success: true,
    absolutePath: 'C:\\\\ptah-e2e-ws\\\\docs\\\\readme.md',
    workspaceRoot: 'C:\\\\ptah-e2e-ws',
    relativePath: 'docs/readme.md',
    content: '# Rendered preview\\n\\nSafe markdown body.',
    sizeBytes: 39,
    encoding: 'utf-8',
    sha256: 'a'.repeat(64),
    bom: false
  };
  return {
    success: true,
    absolutePath: 'C:\\\\ptah-e2e-ws\\\\src\\\\a.ts',
    workspaceRoot: 'C:\\\\ptah-e2e-ws',
    relativePath: 'src/a.ts',
    content: 'const one = 1;\\nconst two = 2;\\nconst three = 3;',
    sizeBytes: 50,
    encoding: 'utf-8',
    sha256: 'b'.repeat(64),
    bom: false
  };
}`;

test.describe('agent file links', () => {
  test('agent code and markdown links both open the display dock without navigating the window', async ({
    electronApp,
    mainWindow,
    ui,
  }) => {
    // A real `shell.openExternal()` launches xdg-open on Linux. In headless CI
    // that process waits on the unavailable desktop portal and keeps Electron
    // alive during fixture teardown. Capture the handoff in-process so this
    // test still proves the URL was externalized without owning an OS browser.
    await electronApp.evaluate(({ shell }) => {
      const state = globalThis as unknown as {
        __e2eExternalUrls?: string[];
      };
      state.__e2eExternalUrls = [];
      Object.defineProperty(shell, 'openExternal', {
        configurable: true,
        value: async (url: string) => {
          state.__e2eExternalUrls?.push(url);
        },
      });
    });

    await ui.mockRpc({
      'git:info': {
        isGitRepo: true,
        branch: { branch: 'main', upstream: null, ahead: 0, behind: 0 },
        files: [],
      },
      'git:branches': {
        current: 'main',
        local: [{ name: 'main', isCurrent: true }],
        remote: [],
      },
      'git:stashList': { success: true, entries: [], count: 0 },
      'git:lastCommit': { success: false },
      'editor:detectTargets': {
        success: true,
        targets: [{ id: 'kiro', displayName: 'Kiro' }],
      },
      'editor:openFile': { success: true },
      'file:viewContent': FILE_VIEW_CONTENT,
      'displayWindow:open': { ok: true },
      'displayWindow:publishState': { delivered: true },
    });

    await ui.goto('chat');
    const size = await electronApp.evaluate(({ BrowserWindow }) =>
      BrowserWindow.getAllWindows()[0]?.getSize(),
    );
    expect(size).toEqual([1200, 800]);
    const urlBefore = mainWindow.url();

    const sessionId = randomUUID();
    for (const event of assistantText(sessionId, AGENT_MARKDOWN)) {
      await ui.pushEvent(event);
    }

    const bubble = mainWindow.locator(ASSISTANT_BUBBLE).first();
    await expect(bubble).toBeVisible();

    // ---------------------------------------------------------------------
    // 1. Inline code is NOT linkified (AC 20).
    // ---------------------------------------------------------------------
    await expect(bubble.locator('code a')).toHaveCount(0);
    await expect(bubble.getByText('src/inline.ts:4')).toBeVisible();

    // ---------------------------------------------------------------------
    // 2. The Git panel never opens; clicking `a` (a code file, a `text-file`
    //    display kind) opens the display dock instead. The dock reads it
    //    read-only through `file:viewContent`, the backend call every chat
    //    link has always used for text (#1524) — rendering it, the
    //    highlighted line, and the "Open in editor" button are proven at the
    //    component level (`display-file-viewer.component.spec.ts`), since
    //    they render inside the detached Display window this spec never
    //    opens.
    // ---------------------------------------------------------------------
    await expect(mainWindow.locator('ptah-review-shell')).toBeHidden();
    await bubble.getByRole('link', { name: 'a', exact: true }).click();

    await expect
      .poll(async () => (await ui.getObservedCalls('displayWindow:open')).length)
      .toBeGreaterThan(0);
    await expect
      .poll(async () => {
        const published = JSON.stringify(
          await ui.getObservedCalls('displayWindow:publishState'),
        );
        return published.includes('a.ts') && published.includes('text-file');
      })
      .toBe(true);
    // The router resolved the chat tab's workspace, not a guess, and it is
    // `text-file` that reads — the same backend call as `b` below, not the
    // `file:viewBinary` a binary display kind would use.
    await expect
      .poll(async () => ui.getObservedCalls('file:viewContent'))
      .toEqual([
        expect.objectContaining({
          params: expect.objectContaining({
            path: 'src/a.ts',
            workspaceRoot: WORKSPACE,
          }),
        }),
      ]);
    expect(await ui.getObservedCalls('file:viewBinary')).toHaveLength(0);
    // The fix for #1524: the link never reaches the Git panel's review shell.
    await expect(mainWindow.locator('ptah-review-shell')).toBeHidden();
    await expect(mainWindow.locator('ptah-display-panel')).toHaveCount(0);
    expect(mainWindow.url()).toBe(urlBefore);

    // ---------------------------------------------------------------------
    // 3. `b` is markdown: it opens as the selected display-panel file, in the
    //    same dock `a` just opened.
    // ---------------------------------------------------------------------
    // The fake RPC listener of this fixture answers every renderer call, so no
    // native Display window opens here. The assertions are on the open request
    // and on the state that the renderer publishes for that window.
    const viewContentCallsBeforeB = (
      await ui.getObservedCalls('file:viewContent')
    ).length;
    await bubble.getByRole('link', { name: 'b', exact: true }).click();
    await expect
      .poll(async () => (await ui.getObservedCalls('displayWindow:open')).length)
      .toBeGreaterThan(0);
    await expect
      .poll(async () =>
        JSON.stringify(await ui.getObservedCalls('displayWindow:publishState')),
      )
      .toContain('readme.md');
    // `b` reads too, through the same `file:viewContent` call as `a` — one
    // more call than before `b` was clicked.
    await expect
      .poll(async () => (await ui.getObservedCalls('file:viewContent')).length)
      .toBe(viewContentCallsBeforeB + 1);
    await expect(mainWindow.locator('ptah-display-panel')).toHaveCount(0);
    expect(mainWindow.url()).toBe(urlBefore);

    // ---------------------------------------------------------------------
    // 4. The http link is left alone — no read, no navigation (AC 20).
    // ---------------------------------------------------------------------
    const readsBeforeHttp = (await ui.getObservedCalls('file:viewContent'))
      .length;
    // Driven through `page.mouse` rather than `locator.click()` ON PURPOSE.
    // This anchor is NOT intercepted — that is the property under test — so the
    // click schedules a genuine `https://` navigation that Electron's policy
    // hands to the OS and cancels in-window. `locator.click()` blocks waiting
    // for that navigation to settle and times out; a raw mouse click is the
    // same real user input without the wait.
    const httpLink = bubble.getByRole('link', { name: 'c', exact: true });
    // A raw mouse click does not scroll; with the Review dock open the chat
    // tile is narrow enough that the link can sit below its visible area.
    await httpLink.scrollIntoViewIfNeeded();
    const httpBox = await httpLink.boundingBox();
    if (!httpBox) throw new Error('The http link has no bounding box.');
    await mainWindow.mouse.click(
      httpBox.x + httpBox.width / 2,
      httpBox.y + httpBox.height / 2,
    );
    await mainWindow.waitForTimeout(500);
    expect(await ui.getObservedCalls('file:viewContent')).toHaveLength(
      readsBeforeHttp,
    );
    await expect
      .poll(() =>
        electronApp.evaluate(() => {
          const state = globalThis as unknown as {
            __e2eExternalUrls?: string[];
          };
          return state.__e2eExternalUrls ?? [];
        }),
      )
      .toEqual(['https://example.com/a.ts']);
    expect(mainWindow.url()).toBe(urlBefore);
  });

  // Issue #1524: a link outside the open workspaces never reaches the Git
  // panel's own "outside the open workspaces" block-and-confirm flow any
  // more — that flow belonged to `ReviewNavigationService`, which chat links
  // no longer call. The file is still a `text-file` display kind, so the
  // dock attempts the SAME `file:viewContent` read as any other text file;
  // the backend refuses it on path, not on content, so the dock shows the
  // backend's own "outside the open workspaces" message. The "Open in
  // editor" button this failure allows, and its own outside-workspace
  // confirm step (the same `editor:openFile` / `scope: 'external-link'`
  // mechanism the Git panel's spot editor already used), render inside the
  // detached Display window and are proven at the component level
  // (`display-file-viewer.component.spec.ts`), not here.
  test('an outside-root link opens the display dock, not the Git panel (R1, AC 25)', async ({
    mainWindow,
    ui,
  }) => {
    await ui.mockRpc({
      'git:info': {
        isGitRepo: true,
        branch: { branch: 'main', upstream: null, ahead: 0, behind: 0 },
        files: [],
      },
      'git:branches': {
        current: 'main',
        local: [{ name: 'main', isCurrent: true }],
        remote: [],
      },
      'git:stashList': { success: true, entries: [], count: 0 },
      'git:lastCommit': { success: false },
      'editor:detectTargets': {
        success: true,
        targets: [{ id: 'kiro', displayName: 'Kiro' }],
      },
      'editor:openFile': { success: true },
      'file:viewContent': FILE_VIEW_CONTENT,
      'displayWindow:open': { ok: true },
      'displayWindow:publishState': { delivered: true },
    });
    await ui.goto('chat');

    const sessionId = randomUUID();
    for (const event of assistantText(
      sessionId,
      'Look at [blocked](C:\\outside\\blocked.ts).',
    )) {
      await ui.pushEvent(event);
    }

    const bubble = mainWindow.locator(ASSISTANT_BUBBLE).first();
    await expect(mainWindow.locator('ptah-review-shell')).toBeHidden();
    await bubble.getByRole('link', { name: 'blocked', exact: true }).click();

    await expect
      .poll(async () => (await ui.getObservedCalls('displayWindow:open')).length)
      .toBeGreaterThan(0);
    await expect
      .poll(async () => {
        const published = JSON.stringify(
          await ui.getObservedCalls('displayWindow:publishState'),
        );
        return (
          published.includes('blocked.ts') && published.includes('text-file')
        );
      })
      .toBe(true);
    // The dock DID try to read it — the backend is what refuses, on path.
    await expect
      .poll(async () => ui.getObservedCalls('file:viewContent'))
      .toEqual([
        expect.objectContaining({
          params: expect.objectContaining({ path: 'C:\\outside\\blocked.ts' }),
        }),
      ]);

    // Never the Git panel, and nothing opened externally without a click on
    // the (unopened, detached-window) "Open in editor" button.
    await expect(mainWindow.locator('ptah-review-shell')).toBeHidden();
    expect(await ui.getObservedCalls('editor:openFile')).toHaveLength(0);
  });

  // Named for what it proves. It clicks a link rendered from agent markdown
  // (not a `FilePathLinkComponent` tool-call chip — that path has unit
  // coverage only), and it asserts that a renderer reload returns to the
  // same URL, NOT that the dock is restored. See the comment on the reload
  // below (L-12).
  test('a link opens the display dock, and a renderer reload returns to the same URL (A6/A7, D10)', async ({
    mainWindow,
    ui,
  }) => {
    await ui.mockRpc({
      'git:info': {
        isGitRepo: true,
        branch: { branch: 'main', upstream: null, ahead: 0, behind: 0 },
        files: [],
      },
      'git:branches': {
        current: 'main',
        local: [{ name: 'main', isCurrent: true }],
        remote: [],
      },
      'git:stashList': { success: true, entries: [], count: 0 },
      'git:lastCommit': { success: false },
      'editor:detectTargets': { success: true, targets: [] },
      'file:viewContent': FILE_VIEW_CONTENT,
      'displayWindow:open': { ok: true },
      'displayWindow:publishState': { delivered: true },
    });
    await ui.goto('chat');

    const sessionId = randomUUID();
    for (const event of assistantText(sessionId, AGENT_MARKDOWN)) {
      await ui.pushEvent(event);
    }
    const bubble = mainWindow.locator(ASSISTANT_BUBBLE).first();
    await expect(mainWindow.locator('ptah-review-shell')).toBeHidden();
    await bubble.getByRole('link', { name: 'a', exact: true }).click();
    await expect
      .poll(async () => (await ui.getObservedCalls('displayWindow:open')).length)
      .toBeGreaterThan(0);
    // Never the Git panel's review shell (issue #1524).
    await expect(mainWindow.locator('ptah-review-shell')).toBeHidden();

    // A6/A7 + D10: a renderer reload of the app's own document must COMPLETE
    // and land back on the same URL. That is the property the navigation policy
    // has to preserve — an agent `file:` link that slipped past the listener
    // would replace this document, and the app would not come back.
    //
    // Deliberately NOT asserted here: that the dock re-mounts after a bare
    // `page.reload()`. Dock-state restore is proven by
    // `git source-control rail`, which relaunches the whole app — the path the
    // persisted `electron-layout` state is actually designed for.
    const urlBefore = mainWindow.url();
    await mainWindow.reload();
    await mainWindow.waitForLoadState('domcontentloaded');
    await expect(mainWindow.locator('ptah-root')).toBeAttached();
    expect(mainWindow.url()).toBe(urlBefore);
  });
});
