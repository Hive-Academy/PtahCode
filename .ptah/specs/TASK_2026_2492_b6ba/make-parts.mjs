/**
 * Cut the finished V2 prototype into the reusable parts of V2.1.
 *
 *   node .ptah/specs/TASK_2026_2492_b6ba/make-parts.mjs
 *
 * The intern writes only the two parts that the revision actually changes:
 * `03-css-new.html` and `06-limits.html`. Everything else is sliced from
 * `v2.html`, so the Tasks section, the token block, the harness and the
 * tooltip script are byte-identical to V2 by construction, and no lane has
 * to open a 33 KB file to reuse them.
 *
 * Attempt 3b died because the lane read the sprite and the design brief into
 * its context window. Pre-cutting the parts removes that whole failure mode.
 */
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const proto = join(here, 'prototypes');

// A lane may be writing its two parts right now, so the variant is explicit
// and the generator never touches a part it does not own.
// `laneOwns` names the parts the generator must NOT create: the lane writes
// them. A part the lane writes must not exist first, because the host then
// refuses the lane's Write until it reads the file (attempt 4 lost three
// calls to this).
const variants = {
  v21: {
    dir: 'parts-v21',
    title: 'V2.1 — Concept B: Dials, every window',
    laneOwns: ['03-css-new.html', '06-limits.html'],
  },
  v3: {
    dir: 'parts-v3',
    title: 'V3 — Concept C: Ticker, every window',
    laneOwns: ['03-css-new.html', '06-limits.html'],
  },
  // V4 redesigns the Tasks section as well, so the lane owns three parts and
  // the closing tags move from 07-tasks into 09-foot.
  v4: {
    dir: 'parts-v4',
    title: 'V4 — Concept D: Ledger, every window',
    laneOwns: ['03-css-new.html', '06-limits.html', '07-tasks.html'],
    footHoldsClose: true,
  },
};
const key = process.argv[2];
const variant = variants[key];
if (!variant) {
  console.error(`usage: node make-parts.mjs <${Object.keys(variants).join('|')}>`);
  process.exit(2);
}
const out = join(proto, variant.dir);

const v2 = (await readFile(join(proto, 'v2.html'), 'utf8')).split('\n');
const sprite = await readFile(join(proto, 'provider-marks.svg.html'), 'utf8');
const script = await readFile(join(proto, 'harness-script.html'), 'utf8');

/** 1-based inclusive line range of v2.html, retitled for this revision. */
const slice = (from, to) =>
  v2
    .slice(from - 1, to)
    .join('\n')
    .replace(/V2 — Concept B: Dials/g, variant.title)
    .replace(/<title>[^<]*<\/title>/, `<title>${variant.title}</title>`) + '\n';

// The disclosure handler. A <button> handles Enter and Space itself, so no
// key handler is needed; stopPropagation keeps the cell's own click quiet.
const disclosure = `
  document.addEventListener('click', function (event) {
    var btn = event.target instanceof Element ? event.target.closest('.disclose') : null;
    if (!btn) return;
    event.stopPropagation();
    var panel = document.getElementById(btn.getAttribute('aria-controls'));
    if (!panel) return;
    var open = btn.getAttribute('aria-expanded') === 'true';
    btn.setAttribute('aria-expanded', String(!open));
    panel.hidden = open;
  });
`;

const marker = '})();';
const at = script.lastIndexOf(marker);
if (at < 0) throw new Error('harness-script.html has no IIFE close');
const scriptWithDisclosure = script.slice(0, at) + disclosure + script.slice(at);

await mkdir(out, { recursive: true });

const parts = {
  // doctype, head, the meta tags, the title, and the opening <style>
  '01-head.html': slice(1, 7),
  // the whole token block and every CSS rule of V2, with no closing tag
  '02-css-base.html': slice(8, 292),
  // 03-css-new.html — written by the intern
  '04-sprite.html': sprite,
  // the harness bar, the stage, and the opening <aside class="inspector">
  '05-shell.html': slice(320, 328),
  // 06-limits.html — written by the intern
  // the tasks comment, the whole TASKS section, then </aside> and </main>
  '07-tasks.html': variant.footHoldsClose ? slice(346, 357) : slice(346, 359),
  // the tooltip panel, then the harness script with the disclosure handler
  '08-script.html': slice(369, 369) + scriptWithDisclosure,
  '09-foot.html': variant.footHoldsClose
    ? '  </aside>\n</main>\n</body>\n</html>\n'
    : '</body>\n</html>\n',
};

for (const name of variant.laneOwns) delete parts[name];

for (const [name, content] of Object.entries(parts)) {
  await writeFile(join(out, name), content);
  console.log(`${name.padEnd(18)} ${content.length} bytes`);
}
