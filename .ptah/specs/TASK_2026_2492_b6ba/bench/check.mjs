/**
 * Benchmark gate for the intern settings comparison.
 *
 *   node .ptah/specs/TASK_2026_2492_b6ba/bench/check.mjs <file>
 *
 * The task is deliberately small and fixed, so two runs differ only in the
 * inference settings. Every rule below is mechanical: a run either passes or
 * it does not, with no judgment from the senior.
 */
import { readFile } from 'node:fs/promises';
import { dirname, join, basename } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const target = process.argv[2];
if (!target) {
  console.log('FAIL  no file given');
  process.exit(1);
}

const data = JSON.parse(await readFile(join(here, 'data.json'), 'utf8'));
let html = '';
try {
  html = await readFile(target, 'utf8');
} catch {
  console.log(`FAIL  ${basename(target)} does not exist`);
  process.exit(1);
}

const problems = [];
if (html.length < 400) problems.push(`file is ${html.length} bytes, want at least 400`);
if (!/<!-- bench: v1 -->/.test(html)) problems.push('missing the marker comment <!-- bench: v1 -->');

for (const row of data.rows) {
  const tag = new RegExp(`<button[^>]*data-row-key="${row.key}"[^>]*>`).exec(html);
  if (!tag) {
    problems.push(`no <button> carries data-row-key="${row.key}"`);
    continue;
  }
  if (!new RegExp(`data-state="${row.state}"`).test(tag[0])) {
    problems.push(`row ${row.key} must carry data-state="${row.state}"`);
  }
  if (!/aria-label="[^"]{10,}"/.test(tag[0])) {
    problems.push(`row ${row.key} needs an aria-label that states its status`);
  }
  if (!/data-tip="/.test(tag[0])) problems.push(`row ${row.key} needs a data-tip`);
  if (row.percent !== null && !new RegExp(`aria-label="[^"]*${row.percent}`).test(tag[0])) {
    problems.push(`row ${row.key} must state ${row.percent} in its aria-label`);
  }
}

if (/>0%|>0 percent|"0 percent/.test(html) && /echo/.test(html)) {
  const echo = /<button[^>]*data-row-key="echo"[^>]*>/.exec(html);
  if (echo && /0/.test(echo[0].replace(/data-row-key="echo"/, ''))) {
    problems.push('the no-source row must not state a zero');
  }
}

for (const m of html.matchAll(/<button\b[^>]*>([\s\S]*?)<\/button>/g)) {
  if (/<(div|p|section|ul|ol|li|table)\b/.test(m[1])) {
    problems.push('flow content inside a <button>');
    break;
  }
}

// A numeric HTML entity such as &#8212; is not a colour, so the "#" must not
// follow an "&".
const raw = html.match(/(?<!&)#[0-9a-fA-F]{3,8}\b|\brgba?\(|\bhsla?\(/g);
if (raw) problems.push(`raw colour value: ${[...new Set(raw)].join(', ')}`);

console.log(`\n${problems.length ? 'FAIL' : 'PASS'}  ${basename(target)}`);
for (const p of problems) console.log(`  x ${p}`);
process.exit(problems.length ? 1 : 0);
