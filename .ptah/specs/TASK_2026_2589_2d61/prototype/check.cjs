#!/usr/bin/env node
'use strict';

const fs = require('fs');
const path = require('path');
const { pathToFileURL } = require('url');
const { chromium } = require('playwright');

function getArgValue(flag) {
  const idx = process.argv.indexOf(flag);
  return idx !== -1 && process.argv[idx + 1] ? process.argv[idx + 1] : null;
}

const PROTO_PATH = path.resolve(getArgValue('--file') || path.resolve(__dirname, 'index.html'));
const SCREENSHOTS_DIR = path.resolve(__dirname, 'screenshots');
const TAKE_SCREENSHOTS = process.argv.includes('--screenshots');
const QUICK_MUTATION_MODE = process.argv.includes('--quick');

function assert(cond, msg) {
  if (!cond) {
    throw new Error(`ASSERTION FAILED: ${msg}`);
  }
}

async function checkAccessibilityContrastAndCounts(page, label, expectedOpenRunning = null) {
  const report = await page.evaluate((expRun) => {
    const overflow = document.documentElement.scrollWidth > document.documentElement.clientWidth + 1;
    const frame = document.getElementById('app-frame');
    const frameOverflow = frame ? frame.scrollWidth > frame.clientWidth + 1 : false;

    // 1. Computed accessible names: verify aria-labelledby actually resolves to non-empty text!
    const unlabeled = [];
    for (const b of document.querySelectorAll('button')) {
      const rect = b.getBoundingClientRect();
      if (rect.width === 0 || rect.height === 0) continue;
      const st = getComputedStyle(b);
      if (st.visibility === 'hidden' || st.display === 'none') continue;
      const aria = (b.getAttribute('aria-label') || '').trim();
      const labelledByIds = (b.getAttribute('aria-labelledby') || '').trim().split(/\s+/).filter(Boolean);
      const labelledByText = labelledByIds.map(id => (document.getElementById(id)?.innerText || document.getElementById(id)?.textContent || '').trim()).join(' ').trim();
      const txt = (b.innerText || b.textContent || '').trim();
      if (!aria && !labelledByText && !txt) {
        unlabeled.push(b.outerHTML.slice(0, 120));
      }
    }

    // 2. Independent running count check against visible open rail cards!
    const rail = document.querySelector('.session-rail');
    const railExpanded = rail && !rail.classList.contains('is-collapsed');
    let countError = null;
    if (railExpanded && expRun !== null) {
      const railCountEl = document.querySelector('[data-testid="rail-running-count"]');
      const chipRunEl = document.querySelector('[data-testid="chip-running"]');
      if (!railCountEl || !chipRunEl) {
        countError = 'Missing rail-running-count or chip-running while rail expanded';
      } else {
        const m1 = railCountEl.textContent.match(/(\d+)\s*\/\s*\d+\s*running/i);
        const m2 = chipRunEl.textContent.match(/Running\s*\((\d+)\)/i);
        const domActiveCards = Array.from(document.querySelectorAll('.rail-card')).filter(c => {
          const st = c.getAttribute('data-state');
          return st === 'running' || st === 'needs';
        }).length;
        if (!m1 || !m2) {
          countError = `Unmatched format: header="${railCountEl.textContent.trim()}", chip="${chipRunEl.textContent.trim()}"`;
        } else if (Number(m1[1]) !== expRun || Number(m2[1]) !== expRun || domActiveCards !== expRun) {
          countError = `Expected running=${expRun}, header=${m1[1]}, chip=${m2[1]}, visibleActiveCards=${domActiveCards}`;
        }
      }
    }

    // 3. True sRGB contrast via offscreen canvas (converts oklch, rgb, hex accurately — never skips light theme!)
    const canvas = document.createElement('canvas');
    canvas.width = 1;
    canvas.height = 1;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    function toRgb(color) {
      ctx.clearRect(0, 0, 1, 1);
      ctx.fillStyle = '#000000';
      ctx.fillStyle = color;
      ctx.fillRect(0, 0, 1, 1);
      const d = ctx.getImageData(0, 0, 1, 1).data;
      return { r: d[0], g: d[1], b: d[2], a: d[3] / 255 };
    }
    function relLum({ r, g, b }) {
      const f = (c) => {
        const s = c / 255;
        return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
      };
      return 0.2126 * f(r) + 0.7152 * f(g) + 0.722 * 0 + 0.0722 * f(b);
    }
    function ratio(c1, c2) {
      const l1 = relLum(c1);
      const l2 = relLum(c2);
      return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
    }

    const contrastResults = [];
    const sampleSelectors = ['#run-on-select', '#model-select', '#rail-new-session-btn'];
    for (const sel of sampleSelectors) {
      const el = document.querySelector(sel);
      if (!el || el.disabled) continue;
      const cs = getComputedStyle(el);
      const bg = toRgb(cs.backgroundColor === 'rgba(0, 0, 0, 0)' ? getComputedStyle(document.body).backgroundColor : cs.backgroundColor);
      const fg = toRgb(cs.color);
      const bd = toRgb(cs.borderTopColor);
      contrastResults.push({
        sel,
        textRatio: ratio(fg, bg),
        borderRatio: ratio(bd, bg),
      });
    }

    return { overflow, frameOverflow, unlabeled, countError, contrastResults };
  }, expectedOpenRunning);

  assert(!report.overflow && !report.frameOverflow, `[${label}] Horizontal overflow detected`);
  assert(report.unlabeled.length === 0, `[${label}] Unlabeled visible buttons: ${report.unlabeled.join(' | ')}`);
  assert(!report.countError, `[${label}] Running count mismatch: ${report.countError}`);
  assert(report.contrastResults.length > 0, `[${label}] Zero contrast samples collected`);
  for (const cr of report.contrastResults) {
    assert(cr.textRatio >= 4.5, `[${label}] ${cr.sel} text contrast ${cr.textRatio.toFixed(2)} < 4.5`);
    assert(cr.borderRatio >= 3.0, `[${label}] ${cr.sel} border contrast ${cr.borderRatio.toFixed(2)} < 3.0`);
  }
}

async function runCorePathsOnConfig(browser, viewport, theme) {
  const cfgLabel = `${viewport.width}x${viewport.height}-${theme}`;
  const context = await browser.newContext({ viewport });
  const page = await context.newPage();

  const consoleErrors = [];
  const pageErrors = [];
  const externalRequests = [];

  page.on('console', (msg) => {
    if (msg.type() === 'error') consoleErrors.push(msg.text());
  });
  page.on('pageerror', (err) => pageErrors.push(String(err)));
  page.on('request', (req) => {
    const u = req.url();
    if (!u.startsWith('file://') && !u.startsWith('data:')) externalRequests.push(u);
  });

  await page.goto(pathToFileURL(PROTO_PATH).href, { waitUntil: 'load' });
  if (theme === 'light') {
    await page.click('[data-proto-theme="anubis-light"]');
  }

  // Initial default dataset has exactly 3 running/waiting open tabs (tab-dar-2hwa, tab-dar-api, tab-2hwa-ops)
  await checkAccessibilityContrastAndCounts(page, `${cfgLabel}:initial`, 3);

  // Hover & focus contrast check on #run-on-select
  await page.locator('#run-on-select').hover();
  await page.locator('#run-on-select').focus();
  await checkAccessibilityContrastAndCounts(page, `${cfgLabel}:select-hover-focus`, 3);

  // --- S9: At 720px, collapsed rail has header Close on New chat AND Expand actually sets aria-expanded="true" ---
  if (viewport.width === 720) {
    assert(await page.isVisible('.pane-header [data-tab-close="tab-new"]'), `[${cfgLabel}] New chat missing compact header Close tab button`);
    await page.click('[data-action="toggle-rail-collapse"]');
    const expandedAttr = await page.getAttribute('[data-action="toggle-rail-collapse"]', 'aria-expanded');
    assert(expandedAttr === 'true', `[${cfgLabel}] Rail expand at 720px failed (aria-expanded=${expandedAttr})`);
    await checkAccessibilityContrastAndCounts(page, `${cfgLabel}:720-expanded`, 3);
    // Collapse back for compact checks
    await page.click('[data-action="toggle-rail-collapse"]');
  }

  // --- B1 (Round 2): Welcome -> Open Chat MUST keep This PC selected, NEVER remote-pc! ---
  await page.selectOption('#fixture-select', 'new-chat-no-folder');
  await page.click('[data-action="open-remote-chat-no-folder"]');
  const welcomeTarget = await page.inputValue('#run-on-select');
  assert(welcomeTarget === 'local', `[${cfgLabel}] Welcome Open Chat implicitly selected remote target: ${welcomeTarget}`);
  assert((await page.textContent('[data-testid="composer-send-reason"]')).includes('Open a local folder to run on This PC'),
    `[${cfgLabel}] Welcome no-folder chat missing expected This PC folder reason`);

  // Reload default dataset for end-to-end paths
  await page.selectOption('#fixture-select', 'default');

  // --- KEYBOARD FOCUS CHECKS: Mode menu & Notification Center ---
  await page.click('#mode-chip-btn');
  await page.waitForSelector('#ptah-mode-popover');
  assert(await page.evaluate(() => Boolean(document.getElementById('ptah-mode-popover')?.contains(document.activeElement))),
    `[${cfgLabel}] Focus did not move into Mode popover on open`);
  await page.keyboard.press('Escape');
  assert(await page.evaluate(() => document.activeElement?.id === 'mode-chip-btn'),
    `[${cfgLabel}] Focus did not return to #mode-chip-btn on Escape`);

  await page.click('#notif-bell-btn');
  await page.waitForSelector('#ptah-notification-center-panel');
  assert(await page.evaluate(() => Boolean(document.getElementById('ptah-notification-center-panel')?.contains(document.activeElement))),
    `[${cfgLabel}] Focus did not move into Notification Center on open`);
  await page.keyboard.press('Escape');
  assert(await page.evaluate(() => document.activeElement?.id === 'notif-bell-btn'),
    `[${cfgLabel}] Focus did not return to #notif-bell-btn on Escape`);

  // --- S10: Previous sessions -> Refresh -> Tab stays trapped -> Escape returns to #rail-prev-sessions-btn (NEVER BODY!) ---
  await page.click('#rail-prev-sessions-btn');
  await page.waitForSelector('[data-testid="previous-sessions-modal"]');
  await page.click('[data-action="refresh-session-list"]');
  await page.keyboard.press('Tab');
  assert(await page.evaluate(() => Boolean(document.activeElement?.closest('[role="dialog"]'))),
    `[${cfgLabel}] Tab escaped Previous sessions modal after Refresh`);
  await page.keyboard.press('Escape');
  assert(await page.evaluate(() => document.activeElement?.id === 'rail-prev-sessions-btn'),
    `[${cfgLabel}] Escape from Previous sessions did not return focus to #rail-prev-sessions-btn`);

  // --- PATH 1 (B1): New chat starts on This PC; type & press Enter -> local chat, NEVER remote-pc ---
  assert((await page.inputValue('#run-on-select')) === 'local', `[${cfgLabel}] Initial new chat did not select This PC`);
  await page.fill('#composer-textarea', 'Local path alpha check');
  await page.press('#composer-textarea', 'Enter');
  assert((await page.textContent('[data-testid="header-machine"]')).includes('This PC'), `[${cfgLabel}] Path 1 header not This PC`);
  assert(!(await page.textContent('[data-testid="header-machine"]')).includes('remote-pc'), `[${cfgLabel}] Path 1 leaked remote-pc`);
  assert((await page.textContent('[data-testid="transcript-messages"]')).includes('Local path alpha check'), `[${cfgLabel}] Path 1 missing prompt`);

  // --- PATH 2 (B1 + Two-workspace isolation + S7 Haiku effort + M2 file drop refusal) ---
  await page.click('#rail-new-session-btn');
  await page.selectOption('#run-on-select', 'remote-pc');
  const wsOptions = await page.$$eval('#workspace-select option', opts => opts.map(o => o.textContent));
  assert(wsOptions.some(t => t.includes('~/repos/2hwa')) && wsOptions.some(t => t.includes('~/repos/ptah-api')),
    `[${cfgLabel}] remote-pc missing two workspaces`);
  await page.selectOption('#workspace-select', 'ws-ptah-api');
  // Test Haiku unsupported effort (S7)
  await page.selectOption('#model-select', 'claude-haiku-4-5');
  assert((await page.textContent('#effort-select')).includes('No effort levels'), `[${cfgLabel}] Haiku did not show No effort levels`);
  // Test remote file drop refusal (M2)
  await page.evaluate(() => {
    const dt = new DataTransfer();
    dt.items.add(new File(['hello'], 'drop.txt', { type: 'text/plain' }));
    const ev = new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: dt });
    document.getElementById('composer-textarea').dispatchEvent(ev);
  });
  assert((await page.textContent('#toast-root')).includes('Not available for sessions on remote-pc yet'),
    `[${cfgLabel}] Remote file drop was not refused with machine reason`);

  await page.fill('#composer-textarea', 'Remote beta task in ptah-api');
  await page.press('#composer-textarea', 'Enter');
  assert((await page.textContent('[data-testid="header-machine"]')).includes('remote-pc'), `[${cfgLabel}] Path 2 missing remote-pc`);
  assert((await page.textContent('[data-testid="header-workspace"]')).includes('~/repos/ptah-api'), `[${cfgLabel}] Path 2 missing ~/repos/ptah-api`);
  assert((await page.textContent('[data-testid="transcript-messages"]')).includes('Remote beta task in ptah-api'), `[${cfgLabel}] Path 2 missing prompt`);
  const topStripHaiku = await page.textContent('[data-testid="composer-top-strip"]');
  assert(topStripHaiku.includes('Confirmed: claude-haiku-4-5') && !topStripHaiku.includes('Medium'),
    `[${cfgLabel}] Haiku wrongly confirmed unsupported effort: ${topStripHaiku}`);

  // Running count is now 4 (3 original + 1 new remote-pc tab)
  await checkAccessibilityContrastAndCounts(page, `${cfgLabel}:path2-running`, 4);

  // Permission card appears -> Allow -> outcome recorded & turn finishes (running count drops back to 3!)
  await page.waitForSelector('[data-req-kind="permission"]');
  await page.click('[data-action="perm-allow"]');
  assert((await page.textContent('[data-testid="inline-cards-slot"]')).includes('Allowed by this app'), `[${cfgLabel}] Path 2 Allow outcome missing`);
  assert(!(await page.$('#stop-turn-btn')), `[${cfgLabel}] Path 2 turn did not finish after Allow`);
  await checkAccessibilityContrastAndCounts(page, `${cfgLabel}:path2-finished`, 3);

  // --- PATH 3 (B2): Open waiting request from Bell AND Session List -> verify exact prompt, workspace, AND focus! ---
  await page.click('#notif-bell-btn');
  await page.waitForSelector('[data-notif-req="req-dar-bg-q1"]');
  const notifCardText = await page.textContent('[data-notif-req="req-dar-bg-q1"]');
  assert(notifCardText.includes('remote-pc') && notifCardText.includes('~/repos/2hwa') && notifCardText.includes('Database schema cleanup'),
    `[${cfgLabel}] Path 3 bell entry missing machine/workspace/title`);
  await page.click('[data-notif-req="req-dar-bg-q1"] [data-action="notif-open"]');
  assert((await page.textContent('.pane-header__title')).includes('Database schema cleanup'), `[${cfgLabel}] Path 3 bell opened wrong session`);
  assert((await page.textContent('[data-req-id="req-dar-bg-q1"]')).includes('How should deprecated 2hwa audit tables be archived?'),
    `[${cfgLabel}] Path 3 exact question prompt missing`);
  assert(await page.evaluate(() => Boolean(document.querySelector('[data-req-id="req-dar-bg-q1"]')?.contains(document.activeElement))),
    `[${cfgLabel}] Path 3 focus did not land inside opened request card req-dar-bg-q1`);

  // Open from Previous sessions list -> verify exact session & exact Bash command + focus!
  await page.click('#rail-prev-sessions-btn');
  await page.waitForSelector('[data-testid="previous-sessions-modal"]');
  await page.click('[data-list-session-key="remote-pc::sess-dar-api-02"] [data-action="list-open"]');
  assert((await page.textContent('.pane-header__title')).includes('Migrate API auth middleware'), `[${cfgLabel}] Path 3 list opened wrong session`);
  assert((await page.textContent('[data-req-id="req-dar-api-2"]')).includes('src/auth/middleware.spec.ts'),
    `[${cfgLabel}] Path 3 list did not show exact auth middleware command`);
  assert(await page.evaluate(() => Boolean(document.querySelector('[data-req-id="req-dar-api-2"]')?.contains(document.activeElement))),
    `[${cfgLabel}] Path 3 list did not focus exact request card req-dar-api-2`);

  // --- PATH 4 (B3 + B2 + S10): Close tab Cancel focus return, Keep running -> Background -> List Stop clears Background + preserves local draft ---
  // Put sentinel draft on local tab first to verify zero cross-talk
  await page.click('[data-tab-select="tab-local-1"]');
  await page.fill('#composer-textarea', 'local sentinel draft');

  await page.click('[data-tab-select="tab-dar-2hwa"]');
  await page.click('[data-tab-close="tab-dar-2hwa"]');
  await page.waitForSelector('[data-testid="close-tab-dialog"]');
  const closeDlgText = await page.textContent('[data-testid="close-tab-dialog"]');
  assert(closeDlgText.includes('Audit 2hwa webhook retries') && closeDlgText.includes('remote-pc') && closeDlgText.includes('~/repos/2hwa'),
    `[${cfgLabel}] Path 4 close dialog missing session/machine/workspace`);
  assert(await page.evaluate(() => document.activeElement?.textContent?.trim() === 'Cancel'), `[${cfgLabel}] Path 4 Cancel not focused first`);
  await page.keyboard.press('Escape');
  // S10: Focus MUST return to the real Close button (NOT BODY!)
  assert(await page.evaluate(() => document.activeElement?.tagName === 'BUTTON' && document.activeElement?.getAttribute('data-tab-close') === 'tab-dar-2hwa'),
    `[${cfgLabel}] S10 Escape from Close dialog did not return focus to close button (got ${await page.evaluate(() => document.activeElement?.tagName)})`);

  // Keep it running in background -> appears in Previous sessions with Background -> List Stop clears Background badge!
  await page.click('[data-tab-close="tab-dar-2hwa"]');
  await page.click('[data-action="close-tab-keep"]');
  assert(!(await page.$('[data-tab-select="tab-dar-2hwa"]')), `[${cfgLabel}] Path 4 Keep did not remove tab`);
  await page.click('#rail-prev-sessions-btn');
  const keptRowBefore = await page.textContent('[data-list-session-key="remote-pc::sess-shared-01"]');
  assert(keptRowBefore.includes('Background') && keptRowBefore.includes('~/repos/2hwa'), `[${cfgLabel}] Path 4 kept row missing Background/workspace`);
  await page.click('[data-list-session-key="remote-pc::sess-shared-01"] [data-action="list-stop"]');
  const keptRowAfter = await page.textContent('[data-list-session-key="remote-pc::sess-shared-01"]');
  assert(!keptRowAfter.includes('Background') && keptRowAfter.includes('Idle'), `[${cfgLabel}] B2 Stopped background row still displays Background badge: ${keptRowAfter}`);
  await page.keyboard.press('Escape');

  // Verify local sentinel draft was preserved!
  await page.click('[data-tab-select="tab-local-1"]');
  assert((await page.inputValue('#composer-textarea')) === 'local sentinel draft', `[${cfgLabel}] Local sentinel draft was lost`);

  // --- S5 (Round 2 Blocking): Pre-ID start NEVER accepts continuation after Stop + 8.3 Result unknown flow ---
  await page.selectOption('#fixture-select', 'connection-recovery');
  await page.click('#rail-prev-sessions-btn');
  await page.click('[data-list-session-key="remote-pc::wk-preid-99"] [data-action="list-open"]');
  assert(await page.isVisible('[data-req-id="req-preid-1"]'), `[${cfgLabel}] S5 pre-ID start missing waiting request card`);
  assert(!(await page.$('[data-req-id="req-preid-1"] [data-action="perm-always"]')), `[${cfgLabel}] S5 pre-ID card wrongly offered Always in session`);
  // Exercise 8.3 Result unknown first
  await page.click('[data-action="sim-preid-unknown"]');
  const unkBanner = await page.textContent('.banner-slot');
  assert(unkBanner.includes('Result unknown. Your draft is saved.') && unkBanner.includes('Start again may create a second session'),
    `[${cfgLabel}] S5/8.3 missing exact Result unknown / Start again warning`);
  // Reload connection-recovery and Stop the pre-ID start -> Send MUST stay disabled & Enter MUST NOT continue!
  await page.selectOption('#fixture-select', 'connection-recovery');
  await page.click('#rail-prev-sessions-btn');
  await page.click('[data-list-session-key="remote-pc::wk-preid-99"] [data-action="list-open"]');
  await page.click('#stop-turn-btn');
  await page.fill('#composer-textarea', 'continue NO ID');
  assert(await page.isDisabled('#send-btn'), `[${cfgLabel}] S5 Send remained enabled on ended pre-ID start!`);
  await page.press('#composer-textarea', 'Enter');
  const preTranscript = await page.textContent('[data-testid="transcript-messages"]');
  assert(!preTranscript.includes('continue NO ID') && !preTranscript.includes('Continued on remote-pc'),
    `[${cfgLabel}] S5 Ended pre-ID start fabricated a continuation!`);

  // --- S3 (Round 2): After CronCreate Sim 0s, Notification Center disables Allow & Deny ---
  await page.selectOption('#fixture-select', 'perms-questions');
  await page.click('[data-req-id="req-pq-cron"] [data-action="sim-req-zero"]');
  await page.click('#notif-bell-btn');
  assert(await page.isDisabled('[data-notif-req="req-pq-cron"] [data-action="notif-allow"]'),
    `[${cfgLabel}] S3 Bell still enabled Allow on 0s expired CronCreate`);
  assert(await page.isDisabled('[data-notif-req="req-pq-cron"] [data-action="notif-deny"]'),
    `[${cfgLabel}] S3 Bell still enabled Deny on 0s expired CronCreate`);
  assert((await page.textContent('[data-notif-req="req-pq-cron"]')).includes('Waiting for remote-pc to confirm'),
    `[${cfgLabel}] S3 Bell missing Waiting for remote-pc to confirm at 0s`);
  await page.keyboard.press('Escape');

  // --- PATH 6 (S1): Live pending, refused, unconfirmed -> open fresh tab after EACH failure to verify default unchanged! ---
  await page.selectOption('#fixture-select', 'default');
  await page.click('[data-tab-select="tab-dar-2hwa"]');
  await page.click('#mode-chip-btn');
  await page.click('[data-action="mode-highlight"][data-level="yolo"]');
  await page.click('[data-action="mode-enable-pending"]');
  assert((await page.textContent('#ptah-mode-popover')).includes('Requested: Full Auto') && (await page.textContent('#ptah-mode-popover')).includes('Last confirmed: Manual'),
    `[${cfgLabel}] S1 Pending mode missing Requested + Last confirmed`);
  // Open fresh tab after pending -> must STILL be Manual!
  await page.click('#rail-new-session-btn');
  assert((await page.textContent('[data-testid="mode-chip-label"]')).trim() === 'Manual', `[${cfgLabel}] S1 Pending mode leaked into new tab default`);

  await page.click('[data-tab-select="tab-dar-2hwa"]');
  await page.click('#mode-chip-btn');
  await page.click('[data-action="mode-highlight"][data-level="yolo"]');
  await page.click('[data-action="mode-enable-refuse"]');
  await page.click('#rail-new-session-btn');
  assert((await page.textContent('[data-testid="mode-chip-label"]')).trim() === 'Manual', `[${cfgLabel}] S1 Refused mode leaked into new tab default`);

  await page.click('[data-tab-select="tab-dar-2hwa"]');
  await page.click('#mode-chip-btn');
  await page.click('[data-action="mode-highlight"][data-level="yolo"]');
  await page.click('[data-action="mode-enable-unconfirmed"]');
  await page.click('#rail-new-session-btn');
  assert((await page.textContent('[data-testid="mode-chip-label"]')).trim() === 'Manual', `[${cfgLabel}] S1 Unconfirmed mode leaked into new tab default`);

  // Now confirm Full Auto -> new tab MUST inherit Full Auto!
  await page.click('[data-tab-select="tab-dar-2hwa"]');
  await page.click('#mode-chip-btn');
  await page.click('[data-action="mode-highlight"][data-level="yolo"]');
  await page.click('[data-action="mode-enable"]');
  await page.click('#rail-new-session-btn');
  assert((await page.textContent('[data-testid="mode-chip-label"]')).includes('Full Auto'), `[${cfgLabel}] S1 Confirmed mode did not update PC default`);

  // --- PATH 5 (B3): Exact grouped Quit rows, 2.1.4 exclusion, saved Stop-them pref, and 0-machine local draft Quit ---
  await page.selectOption('#fixture-select', 'default');
  await page.click('#proto-quit-btn');
  await page.waitForSelector('[data-testid="quit-app-dialog"]');
  const quitGroups = await page.$$eval('[data-testid="quit-items-list"] .detail-card', cards => cards.map(c => c.innerText.replace(/\s+/g, ' ').trim()));
  assert(quitGroups.length === 2, `[${cfgLabel}] Path 5 expected exactly 2 machine groups in Quit (got ${quitGroups.length})`);
  assert(quitGroups[0].includes('remote-pc') && quitGroups[0].includes('Audit 2hwa webhook retries') && quitGroups[0].includes('~/repos/2hwa')
    && quitGroups[0].includes('Migrate API auth middleware') && quitGroups[0].includes('~/repos/ptah-api')
    && quitGroups[0].includes('Database schema cleanup'),
    `[${cfgLabel}] Path 5 remote-pc Quit group mismatch: ${quitGroups[0]}`);
  assert(quitGroups[1].includes('2hwa') && quitGroups[1].includes('Check deploy pipeline scripts') && quitGroups[1].includes('~/repos/2hwa-ops'),
    `[${cfgLabel}] Path 5 2hwa Quit group mismatch: ${quitGroups[1]}`);
  assert(!quitGroups.join(' ').includes('Release packaging notes'), `[${cfgLabel}] Path 5 Quit wrongly included watch-only`);
  await page.keyboard.press('Escape');

  // Saved Quit -> Stop them with clean tabs stops cleanly WITHOUT prompting!
  await page.click('#nav-settings-btn');
  await page.selectOption('#setting-quit-behavior', 'stop');
  await page.click('#proto-quit-btn');
  assert(!(await page.$('[data-testid="quit-app-dialog"]')), `[${cfgLabel}] B3 Saved Quit Stop-them still prompted on clean tabs`);
  assert((await page.textContent('#toast-root')).includes('Quit preference "Stop them" applied'), `[${cfgLabel}] B3 Missing saved Quit Stop-them toast`);

  // Zero machines + local draft -> local dirty-draft quit prompt ONLY (never "0 sessions ... across 0 machines"!)
  await page.selectOption('#fixture-select', 'new-chat-no-machines');
  await page.fill('#composer-textarea', 'unsent local draft');
  await page.click('#proto-quit-btn');
  await page.waitForSelector('[data-testid="quit-local-drafts-dialog"]');
  const draftQuitTxt = await page.textContent('[data-testid="quit-local-drafts-dialog"]');
  assert(draftQuitTxt.includes('Quit Ptah with unsent drafts?') && !draftQuitTxt.includes('0 sessions') && !draftQuitTxt.includes('Stop them'),
    `[${cfgLabel}] B3 Zero-machine draft Quit showed remote Stop prompt: ${draftQuitTxt}`);
  await page.keyboard.press('Escape');

  // 2.1.4 fixture: Quit has ONLY remote-pc group (1 group, ZERO 2hwa), exact decided 2.1.4 copy, and list offers Stop turn!
  await page.selectOption('#fixture-select', 'new-chat-214');
  const expected214 = 'Update Ptah on 2hwa. Found 2.1.4. Install the updated Ptah package on 2hwa and restart its worker. This tab will check again when it reconnects.';
  assert((await page.textContent('.banner-slot')).includes(expected214), `[${cfgLabel}] Missing exact 2.1.4 copy`);
  await page.click('#rail-prev-sessions-btn');
  assert(await page.isVisible('[data-list-session-key="2hwa::sess-2hwa-03"] [data-action="list-stop"]'),
    `[${cfgLabel}] S6 2.1.4 session row missing current-turn Stop in Previous sessions`);
  await page.keyboard.press('Escape');
  await page.click('#proto-quit-btn');
  await page.waitForSelector('[data-testid="quit-app-dialog"]');
  const quit214Groups = await page.$$eval('[data-testid="quit-items-list"] .detail-card', cards => cards.map(c => c.innerText));
  assert(quit214Groups.length === 1 && quit214Groups[0].includes('remote-pc') && !quit214Groups[0].includes('Check deploy pipeline scripts'),
    `[${cfgLabel}] Path 5 2.1.4 Quit wrongly included 2hwa group`);
  await page.keyboard.press('Escape');

  // --- PATH 7 (Machines tab + Settings + S8 Run on filtering) ---
  await page.selectOption('#fixture-select', 'default');
  await page.click('#nav-settings-btn');
  const hookOpts = await page.$$eval('#setting-hook-deadline option', opts => opts.map(o => Number(o.value)));
  assert(hookOpts.every(v => v > 0 && v <= 3570) && hookOpts.includes(3570), `[${cfgLabel}] Invalid hook deadline options: ${hookOpts}`);

  await page.click('[data-nav-view="machines"]');
  await page.click('#machines-new-chat-btn');
  assert((await page.inputValue('#run-on-select')) === 'remote-pc', `[${cfgLabel}] Path 7 New chat on this machine did not select remote-pc`);

  await page.click('[data-nav-view="machines"]');
  await page.click('#machines-remove-btn');
  await page.waitForSelector('[data-testid="remove-machine-dialog"]');
  await page.click('[data-action="confirm-remove-machine"][data-stop-first="0"]');
  await page.click('[data-nav-view="chat"]');
  // S8: Removed machine MUST NOT appear in Run on!
  await page.click('#rail-new-session-btn');
  const runOnOptsAfterRemove = await page.$$eval('#run-on-select option', opts => opts.map(o => o.textContent));
  assert(!runOnOptsAfterRemove.some(t => t.includes('remote-pc')), `[${cfgLabel}] S8 Removed remote-pc still listed in Run on: ${runOnOptsAfterRemove.join(', ')}`);

  assert(consoleErrors.length === 0, `[${cfgLabel}] Console errors: ${consoleErrors.join('; ')}`);
  assert(pageErrors.length === 0, `[${cfgLabel}] Page errors: ${pageErrors.join('; ')}`);
  assert(externalRequests.length === 0, `[${cfgLabel}] External network requests: ${externalRequests.join('; ')}`);

  await context.close();
  console.log(`PASS ${cfgLabel}`);
}

async function captureScreenshots(browser) {
  fs.mkdirSync(SCREENSHOTS_DIR, { recursive: true });
  for (const f of fs.readdirSync(SCREENSHOTS_DIR)) {
    if (f.endsWith('.png')) fs.unlinkSync(path.join(SCREENSHOTS_DIR, f));
  }

  const shots = [
    { name: '01-default-new-chat-dark-1440.png', vp: { width: 1440, height: 900 }, theme: 'anubis', fixture: 'default' },
    { name: '02-running-two-workspaces-dark-1440.png', vp: { width: 1440, height: 900 }, theme: 'anubis', fixture: 'default', setup: async (p) => { await p.click('[data-tab-select="tab-dar-2hwa"]'); } },
    { name: '03-perms-questions-dark-1440.png', vp: { width: 1440, height: 900 }, theme: 'anubis', fixture: 'perms-questions' },
    { name: '04-mode-popover-dark-1440.png', vp: { width: 1440, height: 900 }, theme: 'anubis', fixture: 'mode-states' },
    { name: '05-previous-sessions-dark-1440.png', vp: { width: 1440, height: 900 }, theme: 'anubis', fixture: 'default', setup: async (p) => { await p.click('#rail-prev-sessions-btn'); } },
    { name: '06-notification-center-dark-1440.png', vp: { width: 1440, height: 900 }, theme: 'anubis', fixture: 'default', setup: async (p) => { await p.click('#notif-bell-btn'); } },
    { name: '07-quit-dialog-two-machines-dark-1440.png', vp: { width: 1440, height: 900 }, theme: 'anubis', fixture: 'default', setup: async (p) => { await p.click('#proto-quit-btn'); } },
    { name: '08-version-214-dark-1440.png', vp: { width: 1440, height: 900 }, theme: 'anubis', fixture: 'new-chat-214' },
    { name: '09-preid-result-unknown-dark-1440.png', vp: { width: 1440, height: 900 }, theme: 'anubis', fixture: 'connection-recovery', setup: async (p) => { await p.click('#rail-prev-sessions-btn'); await p.click('[data-list-session-key="remote-pc::wk-preid-99"] [data-action="list-open"]'); await p.click('[data-action="sim-preid-unknown"]'); } },
    { name: '10-watch-only-dark-1440.png', vp: { width: 1440, height: 900 }, theme: 'anubis', fixture: 'watch-only' },
    { name: '11-settings-advanced-dark-1440.png', vp: { width: 1440, height: 900 }, theme: 'anubis', fixture: 'settings-machines' },
    { name: '12-machines-tab-dark-1440.png', vp: { width: 1440, height: 900 }, theme: 'anubis', fixture: 'default', setup: async (p) => { await p.click('[data-nav-view="machines"]'); } },
    { name: '13-light-running-1440.png', vp: { width: 1440, height: 900 }, theme: 'anubis-light', fixture: 'default', setup: async (p) => { await p.click('[data-tab-select="tab-dar-api"]'); } },
    { name: '14-light-settings-1440.png', vp: { width: 1440, height: 900 }, theme: 'anubis-light', fixture: 'settings-machines' },
    { name: '15-width-1024-dark.png', vp: { width: 1024, height: 800 }, theme: 'anubis', fixture: 'default', setup: async (p) => { await p.click('[data-tab-select="tab-dar-2hwa"]'); } },
    { name: '16-width-720-dark.png', vp: { width: 720, height: 800 }, theme: 'anubis', fixture: 'default', setup: async (p) => { await p.click('[data-tab-select="tab-dar-2hwa"]'); } },
    { name: '17-width-720-light.png', vp: { width: 720, height: 800 }, theme: 'anubis-light', fixture: 'default', setup: async (p) => { await p.click('[data-tab-select="tab-dar-api"]'); } },
  ];

  for (const s of shots) {
    const ctx = await browser.newContext({ viewport: s.vp });
    const page = await ctx.newPage();
    await page.goto(pathToFileURL(PROTO_PATH).href, { waitUntil: 'load' });
    if (s.theme === 'anubis-light') await page.click('[data-proto-theme="anubis-light"]');
    if (s.fixture && s.fixture !== 'default') await page.selectOption('#fixture-select', s.fixture);
    if (s.setup) await s.setup(page);
    await page.screenshot({ path: path.join(SCREENSHOTS_DIR, s.name), fullPage: false });
    await ctx.close();
  }
  console.log(`Captured ${shots.length} screenshots in ${SCREENSHOTS_DIR}`);
}

async function main() {
  const browser = await chromium.launch({ headless: true });
  try {
    const viewports = QUICK_MUTATION_MODE
      ? [{ width: 1440, height: 900 }]
      : [
          { width: 1440, height: 900 },
          { width: 1024, height: 800 },
          { width: 720, height: 800 },
        ];
    const themes = QUICK_MUTATION_MODE ? ['dark'] : ['dark', 'light'];
    for (const vp of viewports) {
      for (const theme of themes) {
        await runCorePathsOnConfig(browser, vp, theme);
      }
    }
    if (TAKE_SCREENSHOTS) {
      await captureScreenshots(browser);
    }
    console.log('ALL CHECKS PASSED (6 viewport x theme matrices, 7 end-to-end paths, S5/B1/B2/B3/S1/S3/S6/S7/S8/S9/S10/M1/M2).');
  } finally {
    await browser.close();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
