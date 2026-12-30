// Phase 1 helper (not product code): builds publish.html = index.html plus a
// "Today in Electron" strip with 3 real screenshots (invented data) as data: URIs.
//   node .ptah/specs/TASK_2026_2646_36a8/mockup/build-publish.cjs
const fs = require('node:fs');
const path = require('node:path');

const dir = __dirname;
const shots = path.join(dir, '..', 'shots', 'current');
const html = fs.readFileSync(path.join(dir, 'index.html'), 'utf8');
const marker = '  <!-- ============ 1. Status board ============ -->';
if (!html.includes(marker)) throw new Error('insertion marker not found');

const figures = [
  ['2-nested-release-dark-1440.jpg', 'Nested layout: cards in cards, an empty owner card, the warning label far from its text.', 'A release overview block in the Electron dark theme with three levels of nested boxes.'],
  ['8-source-no-data-dark-1440.jpg', 'Host sources with no data: "unavailable" looks like a value, and "Tests passed 0" shows when no tests ran.', 'Three stat tiles: Files changed unavailable, Tests passed 0, Prompt cost unavailable.'],
  ['7-invalid-block-dark-1440.jpg', 'An invalid block: raw code and a muted reason line. The agent is never told.', 'A code block with a muted line that says the block did not render.'],
];

const items = figures.map(([file, caption, alt]) => {
  const data = fs.readFileSync(path.join(shots, file)).toString('base64');
  return `      <figure style="margin:0;display:flex;flex-direction:column;gap:8px">
        <img src="data:image/jpeg;base64,${data}" alt="${alt}" style="width:100%;height:auto;border-radius:10px;border:1px solid color-mix(in oklab, currentColor 18%, transparent)">
        <figcaption style="font-size:13px;line-height:1.45;opacity:.85">${caption}</figcaption>
      </figure>`;
}).join('\n');

const strip = `  <!-- ============ 0. Today in Electron ============ -->
  <section class="sit wrap" id="s0" aria-labelledby="s0-h">
    <h2 id="s0-h">Before: how blocks render in Electron today</h2>
    <p class="ask">Real screenshots of the current renderer (Electron, dark theme, invented data). The 6 situations below compare today's text answers with the proposed visuals.</p>
    <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,300px),1fr));gap:20px;align-items:start">
${items}
    </div>
  </section>

`;

const unknown = (text) => `<span class="st box s-unknown"><svg class="ic" aria-hidden="true"><use href="#i-unknown"/></svg>${text}</span>`;
const notRun = `<span class="st box s-skipped"><svg class="ic" aria-hidden="true"><use href="#i-skipped"/></svg>not run</span>`;
const cell = 'padding:10px 12px;border-top:1px solid color-mix(in oklab, currentColor 14%, transparent);vertical-align:top';
const rows = [
  ['Loading', 'The fence is still streaming, or a source reads <code>pending</code>.', `<span style="display:inline-block;width:180px;height:12px;border-radius:6px;background:color-mix(in oklab, currentColor 14%, transparent)"></span> <span style="opacity:.7">Parallel work · loading</span>`],
  ['Live', 'A panel surface that the agent updates by id.', '<b>Parallel work</b> <span style="opacity:.7">· Updated 21:42 · version 3</span>'],
  ['Stale', 'An old block after reload, or a live-only source.', '<span style="opacity:.7">as of 21:40 · snapshot of turn 12</span>'],
  ['Empty', 'A source with no data in this turn, for example no test ran.', `Tests passed ${notRun}`],
  ['Unknown, with a reason', 'The host cannot read the value.', `${unknown('unknown: gh not signed in')} ${unknown('unknown: offline')} ${unknown('unknown: GitHub rate limit')}`],
  ['Invalid after one correction', 'The block stays invalid after the single correction.', '<span style="opacity:.85">Text form of the block, then: <i>Not rendered: depth 3 where 2 is expected (line 7)</i></span>'],
  ['Copy, voice, VS Code, CLI, bots', 'The host cannot render blocks.', '<code style="white-space:pre-wrap">Parallel work: 1 blocked, 1 review, 1 running, 1 done. Risk: PR #46 CI not run.</code>'],
];
const states = `  <!-- ============ 7. States ============ -->
  <section class="sit wrap" id="s7" aria-labelledby="s7-h">
    <h2 id="s7-h">7. States that every block and page shows</h2>
    <p class="ask">The same words and marks in every component. A missing value is never 0 and never green.</p>
    <div class="tw" style="overflow-x:auto">
      <table style="width:100%;border-collapse:collapse;font-size:14px;line-height:1.45">
        <caption class="sr-only">States of blocks and pages</caption>
        <thead><tr><th scope="col" style="text-align:left;padding:8px 12px">State</th><th scope="col" style="text-align:left;padding:8px 12px">When</th><th scope="col" style="text-align:left;padding:8px 12px">What the user sees</th></tr></thead>
        <tbody>
${rows.map(([s, w, v]) => `          <tr><th scope="row" style="${cell};text-align:left;white-space:nowrap">${s}</th><td style="${cell}">${w}</td><td style="${cell}">${v}</td></tr>`).join('\n')}
        </tbody>
      </table>
    </div>
  </section>

`;
// ============ 8. Decision log (invented data only) ============
const chip = (cls, icon, text) => `<span class="st box ${cls}"><svg class="ic" aria-hidden="true"><use href="#${icon}"/></svg>${text}</span>`;
const line = 'border-top:1px solid var(--line);padding-top:10px;margin-top:10px';
const decision = (d) => `        <article class="blk" aria-labelledby="${d.id}-h" style="display:grid;gap:8px${d.wait ? ';border-color:color-mix(in oklch, var(--s-blocked) 55%, var(--line))' : ''}">
          <div class="blk-h"><h4 id="${d.id}-h" style="font-size:14px;font-weight:650;margin:0">${d.n} · ${d.q}</h4>${d.chip}</div>
          <p class="meta" style="margin:0">${d.meta}</p>
          ${d.body}
        </article>`;
const optRow = (n, label, detail, extra = '') => `<li style="display:grid;grid-template-columns:24px 1fr;gap:8px;align-items:start;min-height:44px"><span class="opt-n" aria-hidden="true">${n}</span><span class="opt-b"><span class="opt-l">${label}${extra}</span><span class="opt-w">${detail}</span></span></li>`;
const rec = '<span class="rec"><svg class="ic" aria-hidden="true"><use href="#i-star"/></svg>Recommended</span>';
const waits = decision({
  id: 'd17', n: 'D-17', q: 'Publish version 2.4 to the store?', wait: true,
  chip: chip('s-blocked', 'i-blocked', 'Waits for you · release'),
  meta: 'Session checkout-redesign · task demo-114 · asked 2026-12-29 09:12',
  body: `<div class="opts" role="group" aria-labelledby="d17-h">
            <button type="button" class="opt" aria-pressed="false"><span class="opt-n" aria-hidden="true">1</span><span class="opt-b"><span class="opt-l">Publish after PR #52 merges ${rec}</span><span class="opt-w">All checks pass on PR #52. The release notes are ready.</span></span></button>
            <button type="button" class="opt" aria-pressed="false"><span class="opt-n" aria-hidden="true">2</span><span class="opt-b"><span class="opt-l">Wait for the next release</span><span class="opt-w">Multi-currency totals ship 2 weeks later.</span></span></button>
          </div>
          <p class="hint" style="margin:0">A release always waits for you. The work on other paths continues.</p>`,
});
const taken = decision({
  id: 'd16', n: 'D-16', q: 'Which pull request merges first?',
  chip: chip('s-done', 'i-done', 'Taken by the agent'),
  meta: 'Session checkout-redesign · PR #51 · 2026-12-29 08:40 · change until PR #51 merges',
  body: `<ol style="list-style:none;margin:0;padding:0;display:grid;gap:6px">
            <li style="display:grid;grid-template-columns:24px 1fr;gap:8px;align-items:start;background:var(--pick);border-radius:8px;padding:6px;box-shadow:inset 3px 0 0 var(--ptah-gold)"><span class="opt-n" aria-hidden="true">1</span><span class="opt-b"><span class="opt-l">Merge PR #51 first, then rebase PR #52 ${rec} <span class="meta">· chosen</span></span><span class="opt-w">Smaller change, 3 files.</span></span></li>
            ${optRow(2, 'Merge PR #52 first, then rebase PR #51', 'Conflict size on PR #51 is unknown.')}
          </ol>
          <p style="margin:0;font-size:13px"><b>Why:</b> the smaller change goes in first, so the conflict is easier to check.</p>
          <div style="display:flex;flex-wrap:wrap;gap:8px;align-items:center;${line}"><button type="button" class="opt" style="padding:8px 14px;min-height:44px;display:inline-flex;align-items:center;white-space:nowrap">Choose another option</button><span class="hint">A change asks you to confirm, then goes to the session as your answer.</span></div>`,
});
const changed = decision({
  id: 'd12', n: 'D-12', q: 'Round cart totals per line or per order?',
  chip: chip('s-review', 'i-review', 'Changed by you'),
  meta: 'Session cart-tests · task demo-109 · changed 2026-12-28 17:03 · delivered to the session',
  body: `<ol style="list-style:none;margin:0;padding:0;display:grid;gap:6px">
            ${optRow(1, 'Per line', 'Agent choice on 2026-12-28 15:20. Matches the old invoices.', ' <span class="meta">· was chosen</span>')}
            <li style="display:grid;grid-template-columns:24px 1fr;gap:8px;align-items:start;background:var(--pick);border-radius:8px;padding:6px;box-shadow:inset 3px 0 0 var(--ptah-gold)"><span class="opt-n" aria-hidden="true">2</span><span class="opt-b"><span class="opt-l">Per order <span class="meta">· your choice</span></span><span class="opt-w">One rounding step. Totals can differ by 1 cent from old invoices.</span></span></li>
          </ol>`,
});
const counts = [['s-blocked', 'i-blocked', '1', 'waits for you'], ['s-done', 'i-done', '5', 'taken by the agent'], ['s-review', 'i-review', '1', 'changed by you'], ['s-skipped', 'i-skipped', '2', 'closed']];
const decisions = `  <!-- ============ 8. Decision log ============ -->
  <section class="sit wrap" id="s8" aria-labelledby="s8-h">
    <h2 id="s8-h">8. Decision log: choices the agent made without a stop</h2>
    <p class="ask">The agent takes the recommended option, records it and continues. Choices that must wait show first. Opened from the Decisions tab of the Tasks page, or with "show my decisions" in chat.</p>
    <div class="proposed">
      <p class="col-l"><b>Proposed:</b> decision page (published from host data, updates in place)</p>
      <div class="chat" style="display:grid;gap:14px">
        <div class="blk-h"><h3 style="font-size:16px;font-weight:700;margin:0">Decisions · storefront-demo</h3><span class="meta">9 decisions · updated 2026-12-29 09:12</span></div>
        <ul style="list-style:none;margin:0;padding:0;display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,150px),1fr));gap:10px">
${counts.map(([c, i, v, l]) => `          <li class="blk" style="margin:0"><span class="st ${c}" style="font-size:22px;font-weight:700"><svg class="ic" aria-hidden="true" style="width:18px;height:18px"><use href="#${i}"/></svg>${v}</span><span class="meta" style="display:block">${l}</span></li>`).join('\n')}
        </ul>
        <div role="group" aria-label="Filter decisions" style="display:flex;flex-wrap:wrap;gap:6px">
          <button type="button" class="opt" aria-pressed="true" style="padding:6px 14px;min-height:44px;display:inline-flex;align-items:center;white-space:nowrap">All</button>
          <button type="button" class="opt" aria-pressed="false" style="padding:6px 14px;min-height:44px;display:inline-flex;align-items:center;white-space:nowrap">Waits</button>
          <button type="button" class="opt" aria-pressed="false" style="padding:6px 14px;min-height:44px;display:inline-flex;align-items:center;white-space:nowrap">Taken</button>
          <button type="button" class="opt" aria-pressed="false" style="padding:6px 14px;min-height:44px;display:inline-flex;align-items:center;white-space:nowrap">Changed</button>
          <button type="button" class="opt" aria-pressed="false" style="padding:6px 14px;min-height:44px;display:inline-flex;align-items:center;white-space:nowrap">This task</button>
        </div>
        <h3 style="font-size:13.5px;font-weight:650;margin:4px 0 0">Waits for you</h3>
${waits}
        <h3 style="font-size:13.5px;font-weight:650;margin:4px 0 0">Taken by the agent · newest first</h3>
${taken}
        <p class="meta" style="margin:0">4 more taken decisions · D-15, D-14, D-13, D-11</p>
        <h3 style="font-size:13.5px;font-weight:650;margin:4px 0 0">Changed by you</h3>
${changed}
        <p class="hint" style="margin:0">Never in the log: tool permissions (they stay on the permission cards), secrets, home paths.</p>
      </div>
    </div>
  </section>

`;

if (!html.includes('</main>')) throw new Error('main end not found');
const out = html.replace(marker, strip + marker).replace('</main>', states + decisions + '</main>');
fs.writeFileSync(path.join(dir, 'publish.html'), out);
console.log('publish.html bytes:', Buffer.byteLength(out));
