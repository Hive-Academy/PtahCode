// Screenshots, overflow, rendered contrast, page heights and behavior checks for the static prototype.
// Usage: node capture.js [--fast]   (resolves playwright from the worktree node_modules; --fast skips the screenshots and the contrast pass)
const path = require('path');
const fs = require('fs');
const { chromium } = require(require.resolve('playwright', { paths: [__dirname] }));

const FAST = process.argv.includes('--fast');
const SHOTS = ['c-missing', 'c-installing', 'c-failed', 'c-ready', 'c-switch', 'c-codex-code', 'c-fifth-open', 'p-nofolder', 'p-folder', 'p-opening', 'p-openfail',
  'p-background', 'g-missing', 'g-code', 'g-browser', 'k-list', 'k-selected', 'k-running', 'k-consent', 'k-longname', 'n-form', 'n-invalid', 'n-more-public', 'n-clonefail', 'l-default', 'l-failed', 'l-none', 'h-folder', 'h-nofolder', 'h-longname'];
const MAIN = ['c-missing', 'c-ready', 'p-nofolder', 'p-folder', 'k-list', 'k-selected', 'n-form', 'l-default', 'l-none', 'h-folder', 'h-nofolder'];

// In the page: one entry for each visible line of text, with its color and rectangle.
function textRects() {
  const out = [];
  const add = (el, rect, text) => out.push({ x: rect.left + scrollX, y: rect.top + scrollY, w: rect.width, h: rect.height, color: getComputedStyle(el).color, text: text.trim().slice(0, 40) });
  const walk = document.createTreeWalker(document.getElementById('app'), NodeFilter.SHOW_TEXT);
  while (walk.nextNode()) {
    const n = walk.currentNode, el = n.parentElement;
    if (!n.textContent.trim() || el.closest('.sr,[aria-disabled="true"],option')) continue;
    const cs = getComputedStyle(el); if (cs.clip !== 'auto' || (el.closest('.st') && getComputedStyle(el.closest('.st')).clip !== 'auto')) continue;
    const r = document.createRange(); r.selectNodeContents(n);
    for (const q of r.getClientRects()) {
      const c = el.closest('.trunc,.st span,.st b'), k = c ? c.getBoundingClientRect() : q; // clipped text: measure the visible part
      const v = { left: q.left, top: q.top, height: q.height, width: Math.min(q.right, k.right) - q.left };
      if (v.width > 2 && v.height > 2) add(el, v, n.textContent);
    }
  }
  for (const el of document.querySelectorAll('#app input[type=text],#app select')) {
    const q = el.getBoundingClientRect();
    out.push({ x: q.left + scrollX + 12, y: q.top + scrollY + 6, w: Math.min(q.width - 24, 80), h: q.height - 12, color: el.value ? getComputedStyle(el).color : getComputedStyle(el, '::placeholder').color, text: 'field ' + el.id });
  }
  return out;
}
// In a helper page: worst contrast of each entry against every rendered background pixel under it.
async function worst({ png, rects }) {
  const img = new Image(); img.src = 'data:image/png;base64,' + png; await img.decode();
  const cv = document.createElement('canvas'); cv.width = img.width; cv.height = img.height;
  const cx = cv.getContext('2d', { willReadFrequently: true }); cx.drawImage(img, 0, 0);
  const one = document.createElement('canvas').getContext('2d', { willReadFrequently: true });
  const lum = (r, g, b) => [r, g, b].map((v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }).reduce((s, v, i) => s + v * [0.2126, 0.7152, 0.0722][i], 0);
  return rects.map((q) => {
    one.clearRect(0, 0, 1, 1); one.fillStyle = q.color; one.fillRect(0, 0, 1, 1);
    const f = one.getImageData(0, 0, 1, 1).data, L = lum(f[0], f[1], f[2]);
    const x = Math.max(0, Math.round(q.x)), y = Math.max(0, Math.round(q.y)), w = Math.min(Math.round(q.w), img.width - x), h = Math.min(Math.round(q.h), img.height - y);
    if (w < 1 || h < 1) return { text: q.text, ratio: 99 };
    const d = cx.getImageData(x, y, w, h).data; let min = 99;
    for (let i = 0; i < d.length; i += 4) { const B = lum(d[i], d[i + 1], d[i + 2]); const r = (Math.max(L, B) + 0.05) / (Math.min(L, B) + 0.05); if (r < min) min = r; }
    return { text: q.text, ratio: +min.toFixed(2) };
  });
}

(async () => {
  const dir = path.join(__dirname, 'screenshots');
  fs.mkdirSync(dir, { recursive: true });
  const browser = await chromium.launch();
  const page = await browser.newPage({ reducedMotion: 'reduce' });
  const helper = await browser.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
  page.on('request', (r) => !/^(file|data):/.test(r.url()) && errors.push('network request ' + r.url()));
  await page.goto('file://' + path.join(__dirname, 'index.html'));
  await page.addStyleTag({ content: '#demoBtn{visibility:hidden}.notext #app *{color:transparent!important;-webkit-text-fill-color:transparent!important}.notext #app svg,.notext #app input::placeholder{opacity:0!important}' });
  const names = await page.evaluate(() => window.demo.names());
  const overflow = [], low = [], primaries = [], unnamed = [], small = [], heights = {}, minimum = {};
  for (const rt of [false, true]) for (const theme of ['dark', 'light']) for (const width of [1280, 480]) {
    await page.setViewportSize({ width, height: 800 });
    await page.evaluate(([t, r]) => { window.demo.setTheme(t); window.demo.setRT(r); }, [theme, rt]);
    const key = `${theme} ${width}${rt ? ' reduced-transparency' : ''}`;
    for (const name of names) {
      await page.evaluate((n) => window.demo.preset(n), name);
      const r = await page.evaluate(() => {
        const cw = document.documentElement.clientWidth, vis = (e) => e.getClientRects().length && !e.closest('.sr');
        const ctl = [...document.querySelectorAll('#app button,#app a,#app select,#app input')].filter(vis);
        return {
          doc: document.documentElement.scrollWidth - cw, h: Math.ceil(document.querySelector('#app main').getBoundingClientRect().bottom + scrollY + 8),
          out: [...document.querySelectorAll('#app *')].filter((e) => vis(e) && e.getBoundingClientRect().right > cw + 1).slice(0, 2).map((e) => e.tagName + '.' + e.className),
          prim: document.querySelectorAll('#app .btn.primary').length,
          unnamed: ctl.filter((e) => !(e.getAttribute('aria-label') || e.textContent.trim() || (e.labels && e.labels.length))).length,
          small: ctl.filter((e) => e.type !== 'radio').map((e) => e.getBoundingClientRect()).filter((q) => q.width < 23.5 || q.height < 23.5).length,
        };
      });
      if (r.doc > 0 || r.out.length) overflow.push(`${key} ${name}: ${r.doc}px ${r.out.join(', ')}`);
      if (r.prim > 1) primaries.push(`${name}: ${r.prim}`);
      if (r.unnamed) unnamed.push(name);
      if (r.small) small.push(`${key} ${name}: ${r.small}`);
      if (!rt && theme === 'dark') (heights[width] = heights[width] || {})[name] = r.h;
      if (FAST) continue;
      await page.setViewportSize({ width, height: Math.max(800, r.h) }); // full height, so that the sticky footer covers nothing
      if (!rt && SHOTS.includes(name)) await page.screenshot({ path: path.join(dir, `${name}-${theme}-${width}.png`), fullPage: true });
      const rects = await page.evaluate(textRects);
      await page.evaluate(() => document.documentElement.classList.add('notext'));
      const png = (await page.screenshot({ fullPage: true })).toString('base64');
      await page.evaluate(() => document.documentElement.classList.remove('notext'));
      await page.setViewportSize({ width, height: 800 });
      for (const t of await helper.evaluate(worst, { png, rects })) {
        if (t.ratio < (minimum[key] || { ratio: 99 }).ratio) minimum[key] = { ...t, state: name };
        if (t.ratio < 4.5) low.push(`${key} ${name} "${t.text}" ${t.ratio}`);
      }
    }
    if (!rt && !FAST && width === 1280) { await page.evaluate(() => { window.demo.setRT(true); window.demo.preset('l-default'); }); await page.screenshot({ path: path.join(dir, `l-default-${theme}-1280-reduced-transparency.png`) }); await page.evaluate(() => window.demo.setRT(false)); }
  }

  // ---------- behavior ----------
  const checks = [];
  const ok = (name, pass, got = '') => checks.push(`${pass ? 'PASS' : 'FAIL'} ${name}${pass ? '' : ' -> ' + JSON.stringify(got)}`);
  await page.evaluate(() => { window.demo.setRT(false); window.demo.setTheme('dark'); });
  await page.setViewportSize({ width: 1280, height: 800 });
  const preset = (n, o) => page.evaluate(([p, x]) => { window.demo.preset(p); Object.assign(window.demo.state(), x || {}); }, [n, o]);
  const st = () => page.evaluate(() => { const { screen, folder, phase, pv, op, late, gh, connSel, connSaved, skipped, done, acc, dest, off } = window.demo.state(); return { screen, folder, phase, pv, op, late, gh, connSel, connSaved, skipped, done, acc, dest, off }; });
  const f = () => page.evaluate(() => document.activeElement.getAttribute('data-f') || document.activeElement.dataset.dlg || document.activeElement.tagName);
  const click = (k) => page.click(`#app [data-f="${k}"]`);
  const key = async (k) => { await page.focus(`#app [data-f="${k}"]`); await page.keyboard.press('Enter'); };
  const dlg = (v) => page.click(`#dlg [data-dlg="${v}"]`);
  const isOpen = () => page.evaluate(() => document.getElementById('dlg').open);
  const text = (s = '#app') => page.evaluate((q) => document.querySelector(q).innerText, s);
  const wait = (ms) => page.waitForTimeout(ms);
  let s;

  // 1 guarded submit
  await preset('n-empty'); await page.fill('#rname', '-foo'); await page.keyboard.press('Enter'); s = await st();
  ok('1 Enter with an invalid name starts nothing, focuses the name', !s.op && (await f()) === 'rname', [s.op, await f()]);
  await page.fill('#rname', 'good-name'); await page.keyboard.press('Enter'); s = await st();
  ok('1 Enter without a folder starts nothing, focuses Choose folder', !s.op && (await f()) === 'dest' && (await text()).includes('Choose a folder.'), [s.op, await f()]);
  await click('create'); ok('1 click without a folder starts nothing', !(await st()).op);
  await click('dest'); await page.keyboard.press('Escape'); ok('1 picker dismissed returns to its button', (await f()) === 'dest' && !(await st()).dest, await f());
  await click('dest'); await page.click('#dlg [data-pick="/opt/read-only"]'); await click('create');
  ok('1 unwritable folder is refused', !(await st()).op && (await text()).includes('Choose a writable folder.'));
  await click('dest'); await page.click('#dlg [data-pick="/home/octo-user/projects"]'); await key('create');
  ok('1 valid Enter starts one create', (await st()).op?.kind === 'create');
  await preset('k-list'); await page.fill('#q', 'org/..'); s = await text(); ok('1 org/.. is refused', s.includes('Use owner/name') && !s.includes('Choose folder'));
  await page.fill('#q', 'con/CON'); ok('1 reserved local name is refused', !(await text()).includes('Use con/CON'));

  // 2 one leave dialog
  for (const [label, go] of [['skip', 'skip'], ['back', 'back'], ['chat', 'chat'], ['home link', 'home'], ['strip', 'strip:cli']]) {
    await preset('k-selected'); await click('clone'); await key(go); s = await st();
    const opened = await isOpen(), first = await f(); await page.keyboard.press('Escape'); const e = await st();
    ok(`2 ${label}: dialog opens on Stay; Escape commits nothing and restores focus`, opened && first === 'stay' && s.screen === 'project' && e.screen === 'project' && !e.skipped.project && !(await isOpen()) && (await f()) === go, [opened, first, e.skipped, await f()]);
  }
  await preset('k-selected'); await click('clone'); await key('skip'); await wait(1700); await page.keyboard.press('Escape');
  ok('2 focus returns to the opener after a stage change', (await f()) === 'skip', await f());
  await click('skip'); await dlg('keep'); s = await st(); ok('2 Keep running leaves and records the skip', s.screen === 'cli' && s.skipped.project && s.op && !s.op.att, s);
  await wait(4300); s = await st(); ok('2 Keep running never opens the folder', !s.folder && s.late?.phase === 'complete' && s.screen === 'cli', s);
  await click('strip:project'); ok('2 the result waits on Project', (await text()).includes('It is not open.'));
  await click('resume'); await wait(1100); ok('2 Open it opens the folder', (await st()).folder === 'sample-app');
  await preset('p-background'); await page.click('#app [data-f="gh:clone"]', { force: true }); ok('2 no second operation while one runs', (await st()).pv === 'choices');
  await preset('k-selected'); await click('clone'); await wait(1500); await click('skip'); await dlg('cancel');
  ok('2 Cancel shows Stopping first', (await text('#dlg')).includes('Stopping') && (await st()).screen === 'project'); await wait(1100);
  ok('2 Cancel names the kept files', (await text('#dlg')).includes('/home/octo-user/projects/sample-app')); await dlg('leave'); ok('2 Leave after cancel', (await st()).screen === 'cli' && !(await st()).folder);
  await preset('n-form'); await click('create'); await click('stopwork'); await wait(1100); s = await st(); ok('2 cancelled create is unknown, not success', s.phase === 'unknown', s.phase);
  await preset('k-selected', { stopFails: true }); await click('clone'); await click('stopwork'); await wait(1100);
  ok('2 stop failure says work may still be running', (await text()).includes('Work may still be running') && (await st()).op?.ctl === 'stopfail');
  await preset('k-selected'); await click('clone'); await wait(3000); await key('skip'); await wait(1500);
  ok('2 completion closes the open dialog, stays on Project', !(await isOpen()) && (await st()).screen === 'project' && (await st()).folder === 'sample-app');

  // 3 consent
  for (const [label, p, k] of [['listed clone', 'k-selected', 'clone'], ['pasted clone', 'k-paste', 'clone'], ['create', 'n-form', 'create']]) {
    await preset(p, { dest: '/home/octo-user/projects' }); await page.evaluate(() => document.querySelector('#app [data-act="man:gh"]')); await click(k); await wait(5300); s = await st();
    ok(`3 ${label}: asks before a Git settings change, focus on the question`, s.acc === 'setup' && (await f()) === 'ask', [s.acc, await f()]);
  }
  await click('decline'); await click('accrecheck'); await wait(1000); ok('3 Check again after Not now allows nothing', (await st()).acc === 'declined');
  await preset('k-consent'); await click('allow'); await wait(1000); ok('3 Allow then verified', (await st()).acc === 'verified');

  // 4 code cleared on departure
  await preset('g-signedout'); await click('ghsignin'); await wait(60); const live = await page.evaluate(() => document.getElementById('live').textContent); await click('ghopen'); await click('back'); s = await st(); await wait(3300);
  ok('4 leaving clears the GitHub code and ignores the late approval', live.includes('A1B2') && s.gh === 'signedout' && (await st()).gh === 'signedout' && !(await page.evaluate(() => document.body.innerText + document.getElementById('live').textContent)).includes('A1B2'), [live, s.gh, (await st()).gh]);
  await preset('c-codex-code'); await click('skip'); await click('strip:connect'); ok('4 leaving clears the Codex code', !(await text()).includes('B7K2'));

  // 5 home link, strip words, route failure
  await preset('p-nofolder'); await click('home'); ok('5 Home link opens Home', (await st()).screen === 'home');
  const words = {};
  for (const p of ['c-missing', 'p-nofolder', 'p-skipped-strip', 'l-default']) { await preset(p); words[p] = await page.evaluate(() => [...document.querySelectorAll('.strip .w')].map((e) => e.textContent.trim())); }
  ok('5 exactly one Next, the rest To do', Object.values(words).every((w) => w.filter((x) => x === 'Next').length === 1) && words['c-missing'].join() === 'Claude Code: Needs install,Next,To do,To do', words);
  await preset('p-folder', { routeFails: true }); await click('continue'); s = await st(); ok('5 failed step change keeps the page without credit, focus on Retry', s.screen === 'project' && !s.done.project && (await f()) === 'retryroute', s);
  await click('retryroute'); ok('5 Retry moves on', (await st()).screen === 'cli' && (await st()).done.project);

  // 6 connect
  await preset('c-switch', {}); await click('signin:codex'); const pr = await page.evaluate(() => [...document.querySelectorAll('#app .btn.primary')].map((e) => e.dataset.f)); ok('6 one primary while a choice is pending', pr.join() === 'confirm', pr);
  await click('skip'); await click('strip:connect'); s = await st(); ok('6 departure drops the pending choice', s.connSel === 'claude' && s.connSaved === 'claude', s);
  await preset('c-unreadable'); await page.click('#r-codex'); s = await st(); ok('6 unreadable stays unreadable after a radio', s.connSaved === 'unreadable'); await page.click('#app [data-f="confirm"]', { force: true }); ok('6 save lock holds', (await st()).connSaved === 'unreadable');
  await preset('c-check-failed'); s = await text('#det-claude'); ok('6 unknown facts are Not known', (s.match(/Not known/g) || []).length === 3, s);

  // 7 opening
  await preset('p-folder', {}); await click('openfolder'); await page.click('#dlg [data-pick$="notes-site"]'); s = await text(); ok('7 shows Opening, no Continue', s.includes('Opening /home/octo-user/projects/notes-site') && !s.includes('Continue') && (await st()).folder === 'sample-app');
  await wait(1100); ok('7 opens, focus on Continue', (await st()).folder === 'notes-site' && (await f()) === 'continue', await f());
  await click('openfolder'); await page.click('#dlg [data-pick$="broken-app"]'); await wait(1100); ok('7 failure keeps the active folder, focus on Retry', (await st()).folder === 'notes-site' && (await f()) === 'reopen' && (await text()).includes('notes-site is still open'), await f());

  // 9 manual and assisted
  await preset('c-details'); s = await page.evaluate(() => [document.querySelectorAll('[data-card=claude] [data-act^="install:"]').length, document.querySelectorAll('#man-claude [data-act^="install:"]').length]); ok('9 one Install on the card, none in manual help', s.join() === '1,0', s);
  await click('plat:claude:1'); ok('9 install method buttons work', (await text('#man-claude')).includes('install.ps1'));
  await preset('l-default'); await click('install:copilot'); await click('install:agy'); await click('cancel:agy'); await wait(1100); s = await page.evaluate(() => window.demo.state().prov); ok('9 cancelling one install leaves the other running', s.agy === 'missing' && s.copilot === 'installing', s);
  await click('strip:connect'); ok('9 Connect shows the same running install', (await page.evaluate(() => document.querySelector('[data-card=copilot]').innerText)).includes('Installing'));

  // 10, 14 lanes
  for (const p of ['l-default', 'l-none', 'l-partial']) for (const [w, h] of [[1280, 800], [480, 800]]) {
    await page.setViewportSize({ width: w, height: h }); await preset(p);
    ok(`10 ${p} ${w}: Continue and Skip visible without a scroll`, await page.evaluate(() => ['continue', 'skip'].every((k) => { const q = document.querySelector(`#app [data-f="${k}"]`).getBoundingClientRect(); return q.top >= 0 && q.bottom <= innerHeight; })));
  }
  await page.setViewportSize({ width: 1280, height: 800 });
  await preset('l-default'); await key('install:copilot'); await page.focus('#app [data-f="continue"]'); await wait(3800); ok('12 lane completion does not move focus from Continue', (await f()) === 'continue', await f());
  await preset('l-default'); await key('install:copilot'); await wait(3800); ok('12 lane completion follows the installer control', (await f()) === 'test:copilot', await f());

  // 11 home
  await preset('h-folder'); s = await text(); ok('11 Home shortcuts and status', ['Analyze and review skills', 'Only regenerate guidance', 'Analyze another project', 'Workspace analyzed', 'Skip for now', 'Back to chat'].every((t) => s.includes(t)));
  await page.selectOption('#wsw', 'notes-site'); ok('11 switcher shows Opening', (await text()).includes('Opening')); await wait(1100); ok('11 switcher changes the folder', (await st()).folder === 'notes-site' && (await page.inputValue('#wsw')) === 'notes-site');
  await click('another'); await page.click('#dlg [data-pick$="notes-site"]'); ok('11 same folder is not another project', (await st()).screen === 'home');

  // keyboard path: install to clone
  await preset('c-missing'); const trail = []; const press = async (k, ms = 150) => { await key(k); await wait(ms); trail.push(`${k} -> ${await f()}`); };
  await press('install:claude', 3800); await press('signin:claude', 3700); await press('continue'); await press('gh:clone', 1000);
  await page.keyboard.type('sample'); await page.keyboard.press('Tab'); await page.keyboard.press('Space'); trail.push(`repository -> ${await f()}`);
  await key('dest'); await page.keyboard.press('Enter'); await wait(100); trail.push(`folder -> ${await f()}`); await press('clone', 5300); await press('allow', 1000);
  ok('12 keyboard path', trail.join('; ') === 'install:claude -> signin:claude; signin:claude -> continue; continue -> h1; gh:clone -> q; repository -> repo:octo-user/sample-app; folder -> dest; clone -> ask; allow -> continue', trail);

  await browser.close();
  const fit = Object.fromEntries(MAIN.map((n) => [n, `${heights[1280][n]} / ${heights[480][n]}`]));
  console.log(JSON.stringify({ presets: names.length, errors, overflow, primaries, unnamed, small, low, minimum, heights1280and480: fit, over800: Object.entries(heights[1280]).filter(([, h]) => h > 800).join(' '), failed: checks.filter((c) => c.startsWith('FAIL')), passed: checks.length - checks.filter((c) => c.startsWith('FAIL')).length, checks }, null, 1));
})();
