/**
 * Senior review gate for the inspector prototypes.
 *
 *   node .ptah/specs/TASK_2026_2492_b6ba/review.mjs [file ...]
 *
 * With no argument it checks every `v*.html` in `prototypes/`. It reads
 * files only and starts no browser, so it is cheap to run after each edit.
 */
import { readFile, readdir } from 'node:fs/promises';
import { dirname, join, basename } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const protoDir = join(here, 'prototypes');

const targets = process.argv.slice(2).length
  ? process.argv.slice(2)
  : (await readdir(protoDir))
      .filter((n) => /^v\d+(\.\d+)?(\.intern)?\.html$/.test(n))
      .sort()
      .map((n) => join(protoDir, n));

let failed = 0;

for (const file of targets) {
  const html = await readFile(file, 'utf8');
  const problems = [];
  const notes = [];

  const styleBlocks = html.match(/<style[\s>][\s\S]*?<\/style>/g) ?? [];
  const scriptBlocks = html.match(/<script[\s>][\s\S]*?<\/script>/g) ?? [];
  if (styleBlocks.length !== 1) problems.push(`${styleBlocks.length} style blocks, want 1`);
  if (scriptBlocks.length !== 1) problems.push(`${scriptBlocks.length} script blocks, want 1`);
  const css = styleBlocks.join('\n');

  // 1. Every class used in the markup must have a CSS rule. This is the
  //    check that caught the undefined task-status pills in v1.
  const body = html.replace(/<style[\s\S]*?<\/style>/g, '').replace(/<script[\s\S]*?<\/script>/g, '');
  const used = new Set();
  for (const m of body.matchAll(/class="([^"]+)"/g)) {
    for (const name of m[1].split(/\s+/)) if (name) used.add(name);
  }
  const undefinedClasses = [...used].filter((name) => {
    const safe = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    return !new RegExp(`\\.${safe}(?![\\w-])`).test(css);
  });
  if (undefinedClasses.length) {
    problems.push(`class used with no CSS rule: ${undefinedClasses.join(', ')}`);
  }

  // 2. No raw colour value outside the copied token block.
  const tokenEnd = css.indexOf('--inspector-width');
  const ownCss = tokenEnd >= 0 ? css.slice(css.indexOf('}', tokenEnd)) : css;
  const rawColours = [...ownCss.matchAll(/#[0-9a-fA-F]{3,8}\b|\brgba?\(|\bhsla?\(/g)].map((m) => m[0]);
  // tokens.css repeats its dark block after :root, so allow the known token lines.
  const strayColours = rawColours.filter((v) => !/^#(131317|1a1a20|242430|e8e6e1|1e1e26|d1d5db|2563eb|f8f7f4|3b82f6|f97316|ef4444|16a34a|9ca3af)$/i.test(v));
  if (strayColours.length) problems.push(`raw colour outside tokens: ${[...new Set(strayColours)].join(', ')}`);

  // The prototype declares which dataset it was built against. The v2
  // dataset has a different provider list, so checks that name providers
  // must know this before they run. See data-model.md.
  const v2Data = /data-model:\s*v2/.test(html);

  // 3. Every interactive row carries a tooltip and an accessible name.
  //    Only interactive elements are checked: aria-label on a plain
  //    container is ignored by accessibility APIs, so a presentational
  //    wrapper such as .family-row must not be forced to carry one.
  const rowTags = [
    ...body.matchAll(/<(button|div)\b[^>]*class="[^"]*\b(row|cell|chip|trow|task-row)\b[^"]*"[^>]*>/g),
  ].filter((m) => /^<button/.test(m[0]) || /role="button"|tabindex="0"/.test(m[0]));
  const rowsNoTip = rowTags.filter((m) => !/data-tip="/.test(m[0]));
  const rowsNoLabel = rowTags.filter((m) => !/aria-label="/.test(m[0]));
  if (rowTags.length === 0) problems.push('no row elements found');
  if (rowsNoTip.length) problems.push(`${rowsNoTip.length} row(s) without data-tip`);
  if (rowsNoLabel.length) problems.push(`${rowsNoLabel.length} row(s) without aria-label`);

  // 3b. Every button has an accessible name. An icon-only button whose only
  //     content is an aria-hidden SVG is announced as "button" alone, so it
  //     needs aria-label. V2.1 shipped six such disclosures and section 3
  //     missed them, because it matches row classes only.
  const namelessButtons = [];
  for (const m of body.matchAll(/<button\b([^>]*)>([\s\S]*?)<\/button>/g)) {
    if (/aria-label="\s*[^"\s]/.test(m[1])) continue;
    const spoken = m[2]
      .replace(/<svg\b[\s\S]*?<\/svg>/g, ' ')
      .replace(/<[^>]*>/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
    if (!spoken) namelessButtons.push((m[1].match(/class="([^"]*)"/) ?? [, '?'])[1]);
  }
  if (namelessButtons.length) {
    problems.push(`button with no accessible name: ${[...new Set(namelessButtons)].join(', ')}`);
  }

  // 4. No focusable element nested inside a button (invalid HTML).
  for (const m of body.matchAll(/<button\b[^>]*>([\s\S]*?)<\/button>/g)) {
    if (/tabindex="0"|<button|<a\s|<input|<select|<textarea/.test(m[1])) {
      problems.push('focusable element nested inside a <button>');
      break;
    }
  }

  // 4b. A button takes phrasing content only. V2.1 put two <div> family rows
  //     inside a button, which browsers parse into broken markup.
  for (const m of body.matchAll(/<button\b[^>]*>([\s\S]*?)<\/button>/g)) {
    const flow = m[1].match(/<(div|p|section|ul|ol|li|h[1-6]|table)\b/);
    if (flow) {
      problems.push(`flow content <${flow[1]}> inside a <button>`);
      break;
    }
  }

  // 5. The dataset states must all appear. The v2 dataset drops Ollama,
  //    which has no plan window, and adds a second Claude account.
  const neededProviders = v2Data
    ? ['Claude', 'Claude (personal)', 'Codex', 'Antigravity', 'Kimi', 'Zed']
    : ['Claude', 'Codex', 'Antigravity', 'Kimi', 'Ollama', 'Zed'];
  for (const needed of neededProviders) {
    if (!body.includes(needed)) problems.push(`provider missing: ${needed}`);
  }
  for (const [label, re] of [
    ['in_progress', /Run|In progress/],
    ['in_review', /Review/],
    ['blocked', /Blocked/],
    ['done', />Done|Done</],
    ['missing', /Missing/],
  ]) {
    if (!re.test(body)) problems.push(`task state missing: ${label}`);
  }

  // 6. Harness contract.
  if (!/id="theme-toggle"/.test(body)) problems.push('no theme toggle');
  if (!/id="tooltip-toggle"/.test(body)) problems.push('no tooltips-off control');
  if (!/id="tooltip"[^>]*role="tooltip"/.test(body)) problems.push('no role="tooltip" panel');
  if (!/:focus-visible/.test(css)) problems.push('no :focus-visible style');
  if (!/focusin/.test(scriptBlocks.join(''))) problems.push('tooltip does not open on focus');
  if (!/Escape/.test(scriptBlocks.join(''))) problems.push('tooltip does not close on Escape');
  if (!/prefers-reduced-motion/.test(css)) notes.push('no reduced-motion rule');
  if (!/var\(--base-content-muted\)/.test(ownCss)) notes.push('muted token unused');

  // 7. Marks come from the sprite, not from invented paths.
  const uses = [...body.matchAll(/<use href="#(mark-[\w-]+)"/g)].map((m) => m[1]);
  for (const id of new Set(uses)) {
    if (!new RegExp(`id="${id}"`).test(html)) problems.push(`<use> points at a missing symbol: ${id}`);
  }
  if (uses.length === 0) problems.push('no provider mark used from the sprite');

  // 8. Data-model checks. They apply only to a prototype built against
  //    sample-data.v2.json, which the file declares with this marker.
  //    See data-model.md for why each one exists.
  if (v2Data) {
    // 8a. Every window of every provider is rendered, not only the weekly one.
    const windowLabels = [
      ['Claude 5-hour', /5\s*Hour/i],
      ['Claude weekly', /Weekly/i],
      ['Kimi monthly', /Monthly/i],
    ];
    for (const [label, re] of windowLabels) {
      if (!re.test(body)) problems.push(`window kind not rendered: ${label}`);
    }
    // A provider with two windows must show two gauges, so count them.
    const gauges = (body.match(/data-window-key="/g) ?? []).length;
    if (gauges < 10) {
      problems.push(
        `only ${gauges} elements carry data-window-key; sample-data.v2.json has 10 windows across 6 providers (2 + 1 + 1 + 4 + 2 + 0)`,
      );
    }
    // 8b. Family coverage: both Antigravity groups appear, each labelled.
    for (const family of ['Gemini Models', 'Claude and GPT models']) {
      if (!body.includes(family)) problems.push(`family not rendered: ${family}`);
    }
    const familyGroups = new Set(
      [...body.matchAll(/data-family="([^"]+)"/g)].map((m) => m[1]),
    );
    if (familyGroups.size < 2) {
      problems.push(
        `${familyGroups.size} distinct data-family values; Antigravity has 2 model groups`,
      );
    }
    // 8c. The single-window provider must not be padded with a fake gauge.
    if (!/Claude \(personal\)|Claude personal/.test(body)) {
      problems.push('single-window provider (Claude personal) not rendered');
    }
    // 8d. The no-window provider renders an explicit unknown, never a zero.
    if (!/No usage source/i.test(body)) {
      problems.push('no-window provider must state "No usage source"');
    }
    // 8e. At-limit must be driven by state, not percent. Kimi's 5-hour window
    //     reads 0% while its monthly window is limit-reached, so a prototype
    //     that derives state from the worst percent gets this wrong.
    if (!/data-state="limit-reached"/.test(body)) {
      problems.push('no element carries data-state="limit-reached" (Kimi monthly)');
    }
    if (!/data-state="not-confirmed"/.test(body)) {
      problems.push('no element carries data-state="not-confirmed" (Antigravity windows)');
    }
    // 8f. Disclosure accessibility.
    const disclosures = [...body.matchAll(/<button[^>]*aria-expanded="(true|false)"[^>]*>/g)];
    if (disclosures.length === 0) {
      problems.push('no disclosure button with aria-expanded');
    }
    for (const d of disclosures) {
      if (!/aria-controls="/.test(d[0])) {
        problems.push('a disclosure button has no aria-controls');
        break;
      }
    }
    // Each aria-controls target must exist.
    for (const m of body.matchAll(/aria-controls="([^"]+)"/g)) {
      if (!new RegExp(`id="${m[1]}"`).test(body)) {
        problems.push(`aria-controls points at a missing id: ${m[1]}`);
      }
    }
    // A collapsed panel must be hidden, not merely styled away.
    const panels = [...body.matchAll(/<[^>]*class="[^"]*\bdetail-panel\b[^"]*"[^>]*>/g)];
    if (panels.length === 0) {
      notes.push('no element with class detail-panel; disclosure panels are not marked');
    } else if (!panels.some((p) => /\bhidden\b/.test(p[0]))) {
      problems.push('no collapsed detail-panel carries the hidden attribute');
    }
  } else {
    notes.push('no "data-model: v2" marker; data-model checks skipped');
  }

  const status = problems.length ? 'FAIL' : 'PASS';
  if (problems.length) failed++;
  console.log(`\n${status}  ${basename(file)}`);
  for (const p of problems) console.log(`  x ${p}`);
  for (const n of notes) console.log(`  - ${n}`);
}

console.log(`\n${targets.length - failed}/${targets.length} prototypes pass.`);
process.exit(failed ? 1 : 0);
