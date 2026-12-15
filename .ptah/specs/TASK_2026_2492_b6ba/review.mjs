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
      .filter((n) => /^v\d+(\.intern)?\.html$/.test(n))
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

  // 3. Every interactive row carries a tooltip and an accessible name.
  const rowTags = [...body.matchAll(/<(button|div)\b[^>]*class="[^"]*\b(row|cell|chip|trow|task-row)\b[^"]*"[^>]*>/g)];
  const rowsNoTip = rowTags.filter((m) => !/data-tip="/.test(m[0]));
  const rowsNoLabel = rowTags.filter((m) => !/aria-label="/.test(m[0]));
  if (rowTags.length === 0) problems.push('no row elements found');
  if (rowsNoTip.length) problems.push(`${rowsNoTip.length} row(s) without data-tip`);
  if (rowsNoLabel.length) problems.push(`${rowsNoLabel.length} row(s) without aria-label`);

  // 4. No focusable element nested inside a button (invalid HTML).
  for (const m of body.matchAll(/<button\b[^>]*>([\s\S]*?)<\/button>/g)) {
    if (/tabindex="0"|<button|<a\s|<input|<select|<textarea/.test(m[1])) {
      problems.push('focusable element nested inside a <button>');
      break;
    }
  }

  // 5. The dataset states must all appear.
  for (const needed of ['Claude', 'Codex', 'Antigravity', 'Kimi', 'Ollama', 'Zed']) {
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

  const status = problems.length ? 'FAIL' : 'PASS';
  if (problems.length) failed++;
  console.log(`\n${status}  ${basename(file)}`);
  for (const p of problems) console.log(`  x ${p}`);
  for (const n of notes) console.log(`  - ${n}`);
}

console.log(`\n${targets.length - failed}/${targets.length} prototypes pass.`);
process.exit(failed ? 1 : 0);
