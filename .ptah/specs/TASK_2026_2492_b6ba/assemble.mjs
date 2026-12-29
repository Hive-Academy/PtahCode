/**
 * Join a prototype from its parts.
 *
 *   node .ptah/specs/TASK_2026_2492_b6ba/assemble.mjs <parts-dir> <output>
 *   node assemble.mjs parts-v3 v3.html
 *
 * Parts are joined in file-name order, so the numeric prefixes decide the
 * document order (`08-script.html` before `08b-note.html` before
 * `09-foot.html`). Both paths are relative to `prototypes/`.
 *
 * This replaces the long `cat` command the intern lanes run, and it is the
 * reproducible record of how each prototype was put together.
 */
import { readFile, writeFile, readdir } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const proto = join(here, 'prototypes');

const [partsDir, output] = process.argv.slice(2);
if (!partsDir || !output) {
  console.error('usage: node assemble.mjs <parts-dir> <output-file>');
  process.exit(2);
}

const dir = join(proto, partsDir);
const names = (await readdir(dir)).filter((n) => n.endsWith('.html')).sort();
if (!names.length) {
  console.error(`no parts in ${dir}`);
  process.exit(1);
}

let html = '';
for (const name of names) {
  const part = await readFile(join(dir, name), 'utf8');
  console.log(`  ${name.padEnd(18)} ${part.length} chars`);
  html += part;
}

const target = join(proto, output);
await writeFile(target, html);
console.log(`\n${names.length} parts -> ${output} (${html.length} chars)`);
