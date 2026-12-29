#!/usr/bin/env node
/**
 * Build the before-and-after comparison page for the compact session
 * inspector (TASK_2026_2492_b6ba).
 *
 * It pairs a capture of the OLD sidebar, rendered from `origin/main`, with a
 * capture of the NEW sidebar, rendered from this branch, for the same five
 * owner states in both themes. Both sides come from the same Playwright
 * scenario, `apps/ptah-electron-e2e/src/design-preview/plan-limits-rail.shot.ts`,
 * at the 360 CSS-pixel dock width, so only the renderer differs.
 *
 * Usage, from the task folder:
 *   node before-after.mjs [--old <dir>] [--new <dir>] [--out <file>]
 *
 * Defaults:
 *   --old  $TMPDIR/ptah-mainshots-2492      (files `old-rail-dense-<state>-<theme>.png`)
 *   --new  <repo>/.ptah/specs/TASK_2026_2482_d8c6/screenshots
 *                                           (files `after-rail-dense-<state>-<theme>.png`)
 *   --out  <repo>/.ptah/tmp/before-after-2492.html
 *
 * The page is self-contained: every image is an inline WebP data URI, so it
 * carries no network request and needs no file next to it.
 */
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const sharp = require('sharp');

const TASK_DIR = resolve(dirname(new URL(import.meta.url).pathname));
const REPO = resolve(TASK_DIR, '../../..');

const STATES = [
  {
    slug: 'at-limit',
    name: 'At limit',
    note: 'A provider has reached its plan limit.',
  },
  {
    slug: 'missing-key',
    name: 'Missing key',
    note: 'A provider needs a sign-in, so it reports no window.',
  },
  { slug: 'no-source', name: 'No source', note: 'No provider reports a usage source.' },
  { slug: 'stale', name: 'Stale', note: 'The newest reading is old.' },
  {
    slug: 'usage-only',
    name: 'Usage only',
    note: 'A provider reports usage from this machine, with no plan window.',
  },
];
const THEMES = ['light', 'dark'];
const WEBP_QUALITY = 80;

function arg(flag, fallback) {
  const at = process.argv.indexOf(flag);
  return at === -1 || at === process.argv.length - 1 ? fallback : process.argv[at + 1];
}

const OLD_DIR = resolve(arg('--old', join(tmpdir(), 'ptah-mainshots-2492')));
const NEW_DIR = resolve(arg('--new', join(REPO, '.ptah/specs/TASK_2026_2482_d8c6/screenshots')));
/** File-name prefix of each side, as the capture scenarios wrote it. */
const OLD_PREFIX = arg('--old-prefix', 'old');
const NEW_PREFIX = arg('--new-prefix', 'after');
/** The TASK section, from `inspector-task-row.shot.ts`, one directory per side. */
const TASK_OLD_DIR = resolve(arg('--tasks-old', join(tmpdir(), 'ptah-taskshots-2492')));
const TASK_NEW_DIR = resolve(arg('--tasks-new', TASK_OLD_DIR));
const OUT = resolve(arg('--out', join(REPO, '.ptah/tmp/before-after-2492.html')));
/** The user's own reference image of the target design; '' leaves it out. */
const REFERENCE = arg(
  '--reference',
  join(REPO, '.ptah/specs/TASK_2026_2492_b6ba/reference/v2-dials-reference.png'),
);

/** Read one PNG, re-encode it as WebP, and return it as a data URI with its size. */
async function dataUri(file) {
  const png = await readFile(file);
  const webp = await sharp(png).webp({ quality: WEBP_QUALITY }).toBuffer();
  const meta = await sharp(png).metadata();
  return {
    uri: `data:image/webp;base64,${webp.toString('base64')}`,
    bytes: webp.length,
    width: meta.width,
    height: meta.height,
  };
}

function escapeHtml(text) {
  return text.replace(
    /[&<>"']/g,
    (ch) =>
      ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[ch],
  );
}

async function main() {
  const head = (arg('--head', 'HEAD')).trim();
  const base = (arg('--base', 'origin/main')).trim();
  const pairs = [];
  let total = 0;
  for (const state of STATES) {
    for (const theme of THEMES) {
      const before = await dataUri(
        join(OLD_DIR, `${OLD_PREFIX}-rail-dense-${state.slug}-${theme}.png`),
      );
      const after = await dataUri(
        join(NEW_DIR, `${NEW_PREFIX}-rail-dense-${state.slug}-${theme}.png`),
      );
      total += before.bytes + after.bytes;
      pairs.push({ state, theme, before, after });
    }
  }

  let reference = null;
  if (REFERENCE) {
    try {
      reference = await dataUri(resolve(REFERENCE));
      total += reference.bytes;
    } catch {
      reference = null;
    }
  }

  const taskPairs = [];
  for (const theme of THEMES) {
    const before = await dataUri(join(TASK_OLD_DIR, `${OLD_PREFIX}-task-section-${theme}.png`));
    const after = await dataUri(join(TASK_NEW_DIR, `${NEW_PREFIX}-task-section-${theme}.png`));
    total += before.bytes + after.bytes;
    taskPairs.push({
      state: {
        name: 'Linked task',
        note: `One task in progress, the same fixture on both sides. Section height: ${before.height} pixels before, ${after.height} after.`,
      },
      theme,
      before,
      after,
    });
  }

  const cardOf = (list) =>
    list
      .map(
      ({ state, theme, before, after }) => `
      <article class="pair" data-theme="${theme}">
        <header class="pair-head">
          <h3>${escapeHtml(state.name)} <span class="theme">${theme}</span></h3>
          <p class="note">${escapeHtml(state.note)}</p>
        </header>
        <div class="shots">
          <figure>
            <figcaption><span class="tag tag-before">Before</span> old sidebar, ${escapeHtml(base)}</figcaption>
            <img src="${before.uri}" width="${before.width}" height="${before.height}"
                 alt="Old session inspector, ${escapeHtml(state.name)} state, ${theme} theme" />
          </figure>
          <figure>
            <figcaption><span class="tag tag-after">After</span> new sidebar, ${escapeHtml(head)}</figcaption>
            <img src="${after.uri}" width="${after.width}" height="${after.height}"
                 alt="New session inspector, ${escapeHtml(state.name)} state, ${theme} theme" />
          </figure>
        </div>
      </article>`,
      )
      .join('\n');

  const cards = cardOf(pairs);
  const taskCards = cardOf(taskPairs);

  const html = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>Compact session inspector — before and after</title>
<style>
  :root {
    color-scheme: dark;
    --bg: #0f1115; --panel: #161a20; --line: #272d36;
    --ink: #e6e9ef; --muted: #99a2b2; --before: #c08a3e; --after: #4f9d69;
  }
  * { box-sizing: border-box; }
  body { margin: 0; padding: 24px; background: var(--bg); color: var(--ink);
         font: 14px/1.55 ui-sans-serif, system-ui, -apple-system, Segoe UI, Roboto, sans-serif; }
  h1 { font-size: 20px; margin: 0 0 4px; }
  h2 { font-size: 15px; margin: 28px 0 10px; color: var(--muted);
       text-transform: uppercase; letter-spacing: .08em; }
  .lede { color: var(--muted); max-width: 70ch; margin: 0 0 18px; }
  .meta { border: 1px solid var(--line); border-radius: 10px; padding: 12px 14px;
          background: var(--panel); max-width: 70ch; margin: 0 0 8px; }
  .meta dl { display: grid; grid-template-columns: max-content 1fr; gap: 4px 14px; margin: 0; }
  .meta dt { color: var(--muted); }
  .meta dd { margin: 0; font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 12.5px; }
  .caveats { border: 1px solid var(--line); border-left: 3px solid var(--before);
             border-radius: 10px; padding: 12px 14px; background: var(--panel);
             max-width: 70ch; margin: 0 0 8px; }
  .caveats ul { margin: 6px 0 0; padding-left: 18px; }
  .caveats li { margin: 4px 0; color: var(--muted); }
  .grid { display: flex; flex-wrap: wrap; gap: 18px; }
  .pair { border: 1px solid var(--line); border-radius: 12px; background: var(--panel); padding: 14px; }
  .pair-head h3 { margin: 0 0 2px; font-size: 14px; }
  .pair-head .theme { color: var(--muted); font-weight: 400; text-transform: uppercase;
                      font-size: 11px; letter-spacing: .08em; }
  .pair-head .note { margin: 0 0 10px; color: var(--muted); font-size: 12.5px; }
  .shots { display: flex; gap: 14px; }
  figure { margin: 0; }
  .reference { margin: 0 0 24px; border: 1px solid var(--line); border-radius: 10px;
               overflow: hidden; max-width: 760px; }
  .reference img { display: block; width: 100%; height: auto; }
  figcaption { font-size: 12px; color: var(--muted); margin-bottom: 6px; }
  .tag { display: inline-block; border-radius: 999px; padding: 1px 8px; font-size: 11px;
         font-weight: 600; margin-right: 6px; color: #0f1115; }
  .tag-before { background: var(--before); }
  .tag-after { background: var(--after); }
  img { display: block; width: 360px; height: auto; border: 1px solid var(--line); border-radius: 8px; }
  footer { color: var(--muted); font-size: 12px; margin-top: 28px; }
</style>
</head>
<body>
  <h1>Compact session inspector — before and after</h1>
  <p class="lede">
    The docked session inspector of the Orchestra Canvas rail, at its 360 CSS-pixel
    dock width, in five owner states and both themes. The left image of every pair
    is the old sidebar; the right image is the new one.
  </p>

  <div class="meta">
    <dl>
      <dt>Before</dt><dd>${escapeHtml(base)}</dd>
      <dt>After</dt><dd>${escapeHtml(head)}</dd>
      <dt>Scenarios</dt><dd>design-preview/plan-limits-rail.shot.ts and design-preview/inspector-task-row.shot.ts</dd>
      <dt>Host</dt><dd>Electron, design preview, 1 worker, same stubbed data on both sides</dd>
      <dt>Built</dt><dd>${new Date().toISOString()}</dd>
    </dl>
  </div>

  <div class="caveats">
    <strong>What this page does not show</strong>
    <ul>
      <li>The opened state. Both scenarios capture the closed default. The detail
          panel of a provider cell, and the Documents disclosure of the task card,
          are not captured.</li>
      <li>A height saving in the whole-dock pairs. The dock fills the rail, so every
          dock capture is 360 by about 690 pixels on both sides. The change in
          density is inside the dock, not in its outline. The TASK pairs below are
          element captures, so their height is the real measure.</li>
    </ul>
  </div>

  ${
    reference
      ? `<h2>The target: the user's reference image</h2>
  <p class="lede">
    Prototype V2, "Concept B: Dials". The new PLAN LIMITS section is built to
    this. Each tile holds a ring dial with the percent in its centre, and the
    provider mark and name below. The ring takes its colour from the state, a
    reached limit adds a red dot in the corner, an em dash means the usage is
    unknown and a dashed ring with "n/a" means the provider has no usage
    source.
  </p>
  <figure class="reference">
    <img src="${reference.uri}" width="${reference.width}" height="${reference.height}" alt="The reference image of prototype V2, Concept B: Dials" />
  </figure>`
      : ''
  }

  <h2>Plan limits — whole docked inspector</h2>
  <p class="lede">
    One tile for each provider, one ring dial for each limit window, and a
    disclosure on the tile foot that opens the detail of that provider alone.
    A provider that reports both a 5-hour and a weekly window shows both dials
    side by side, each with its own cap and its own colour. The reason line of
    a provider stays under the grid in every state.
  </p>
  <div class="grid">
${cards}
  </div>

  <h2>Tasks section</h2>
  <p class="lede">
    The TASK section alone, same linked task on both sides, captured by
    <code>inspector-task-row.shot.ts</code>. The section keeps the same structure,
    the same elements and the same behavior. The only change is the lower
    block: the four count cells and the Documents control now fit in two rows,
    with smaller text.
  </p>
  <div class="grid">
${taskCards}
  </div>

  <footer>
    Generated by <code>.ptah/specs/TASK_2026_2492_b6ba/before-after.mjs</code>.
    Inline WebP, quality ${WEBP_QUALITY}.
  </footer>
</body>
</html>
`;

  await mkdir(dirname(OUT), { recursive: true });
  await writeFile(OUT, html, 'utf8');
  console.log(
    `wrote ${OUT}\npairs: ${pairs.length}\nimage bytes: ${(total / 1024).toFixed(0)} KiB\npage bytes: ${(Buffer.byteLength(html, 'utf8') / 1024).toFixed(0)} KiB`,
  );
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
