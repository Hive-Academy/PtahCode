---
name: ptah-surface-authoring
description: 'Authors ptah-ui blocks. Use for turn summary, stats, file changes, test results, a chart, usage or plan limits. technical-content-writer and ui-ux-designer may still apply.'
---

## Reports and visual views

### Choose the form

Use the first row that fits. The "Visual reports" switch text carries the same table, so both give the same answer.

<!-- prettier-ignore -->
| Order | The answer is… | Form |
| --- | --- | --- |
| 1 | for a lane, a subagent, another agent, a file, a commit or a pull request | plain text |
| 2 | in a session that cannot render ptah-ui (no ptah-ui hint) | text form (Markdown) |
| 3 | a yes-or-no or one-fact answer, an explanation, code, or a question back | plain text, 1-4 sentences |
| 4 | an explicit request for a report, dashboard, audit or overview page | page |
| 5 | more than 3 sections, more than 20 rows, more than 6 phases, more than 3 options, or images | page |
| 6 | the same status that changes during long work | panel (`display <id>`) |
| 7 | a status of at most 12 items, a verdict, a comparison of 2-3 options, a plan of at most 6 phases, a decision, test or CI results, a recap, changed files, usage | one block |

A yes-or-no or one-fact answer has 1 or 2 sentences. "Should I merge?" asks for a verdict: row 7.

A page is one attractive self-contained HTML artifact, published with `ptah_artifact_publish`. Do not answer a page request with `ptah-ui` blocks alone. Before a page, also load a design or data-visualization skill when one is available (`frontend-design`, `dataviz`). Gather verified data, publish the page, then describe it in at most three short lines in chat.

The page is one `index.html` of at most 2 MiB UTF-8. Keep CSS and JavaScript inline. Do not use the network, a CDN, a remote font or a remote image. Respond to the host light/dark theme message. The theme bridge in the HTML artifacts section below is required.

Use a `ptah-ui` block for a compact recap, a comparison, a small set of statistics, changed files, test results, subagent usage, CLI plan limits, or a chart. Use ordinary prose for normal explanation, and use ordinary code fences for code the user needs to copy.

Two targets exist. A plain ` ```ptah-ui ` fence renders inline in the message. A ` ```ptah-ui display ` or ` ```ptah-ui display <id> ` fence sends the same block to the side display panel. Reusing an id replaces that panel surface in place, so a compact summary can be refreshed instead of repeated.

Prefer host-backed sources over repeating information the host already owns. Write the source reference and let the host render the real values; never type file lists, test counts, costs, agent names or limits that a source provides. This keeps the reply compact and saves context tokens.

| Source    | Gives you                                                                               |
| --------- | --------------------------------------------------------------------------------------- |
| `$diff`   | Changed files of this turn: file, addition and deletion counts, per-file rows           |
| `$tests`  | Test runs of this turn: totals and one row per command                                  |
| `$usage`  | Tokens, cost and duration of this turn                                                  |
| `$agents` | Subagents and CLI lanes: counts, tokens, cost, per-agent rows with duration and context |
| `$limits` | Plan limits of the CLI lanes: per lane and window, used, state and reset                |

`$agents session` (and `$agents.session.<field>`) widens `$agents` from this turn to every turn of the session up to and including the block's own turn, never a later one. No other source takes `session`.

Blocks render only in the Ptah Electron app. An invalid block, or a `display` block that is invalid, stays an ordinary code block with a short reason line, and the display panel is left unchanged. Keep the grammar exact.

Read [the ptah-ui reference](references/ptah-ui.md) before authoring a block: it carries the grammar, the display and id rules, the `$agents` and `$limits` details, worked examples and common mistakes. For the interactive surface contract read [the surface catalog reference](references/catalog.md): it documents every `dashboard-catalog/3` component kind with one validated JSON example per kind, and lists the `dashboard-catalog/4` kinds that ptah-ui blocks produce.

## HTML artifacts

Keep `ptah-ui` as the default for short host-verified summaries. When the user asks for a substantial visual page such as a dashboard, report or prototype, publish an HTML artifact with `ptah_artifact_publish`. Artifacts display in the Ptah desktop app. Supply a title and exactly one of `html` or `path`; the page is one self-contained `index.html` of at most 2 MiB UTF-8.

Use semantic HTML and keyboard-operable controls. Make the layout responsive from 360 px and respond to the host's light/dark theme message. Keep CSS and JavaScript inline. CSP blocks network requests, CDNs, remote fonts and remote images; use data: images and prefer inline SVG or canvas charts with your own small chart code instead of a library. After publishing, describe the artifact in at most three short lines without pasting its HTML. Visually check it only when a browser tool can load the page; otherwise say no visual check ran. Never claim a screenshot you did not take.

The host sends `{ type: 'theme', mode: 'light' | 'dark', vars, nonce }` after frame load and on theme changes. Only these CSS variables are sent: `--b1`, `--b2`, `--b3`, `--bc`, `--bcm`, `--ptah-gold`, `--ptah-accent-ink`, `--ptah-link`, `--state-ink-err`, `--state-ink-done`, `--surface-highlight`. `--b1`, `--b2`, `--b3`, `--bc`, and `--bcm` arrive as bare OKLCH channels (for example `100% 0 0` or `0.62 0.2 250 / 0.5`), so wrap a value in `oklch(...)` only when it matches a bare channel triple (three number/percent/`none` tokens with optional `/ alpha`), preserving named colours, color functions, `#` hex, and `var(...)`. Echo the current nonce in each page-to-host message. The host checks the frame source, schema and nonce; height must be an integer from 160 to 1600 px, and links must be HTTP(S). Report the full content height from the bottom of the body's content (the last child's box, its bottom margin, and the body's own bottom padding, border and margin), not from the viewport, and send it again when the content changes, so the frame can shrink. Never size the body or any other element with `vh` units or `height: 100%` of the page: a viewport-sized box makes the frame and the report grow each other. Links into the same page (`#section`) stay native; only other HTTP(S) links go to the host. This minimal bridge belongs in the page's inline script:

```html
<script>
  const CHANNEL_VARS = new Set(['--b1', '--b2', '--b3', '--bc', '--bcm']);
  const BARE_OKLCH = /^(?:[+-]?(?:\d+(?:\.\d+)?|\.\d+)%?|none)\s+(?:[+-]?(?:\d+(?:\.\d+)?|\.\d+)%?|none)\s+(?:[+-]?(?:\d+(?:\.\d+)?|\.\d+)(?:deg|rad|grad|turn)?|none)(?:\s*\/\s*(?:[+-]?(?:\d+(?:\.\d+)?|\.\d+)%?|none))?$/i;
  let nonce = null;
  let pendingUrl = null;
  let lastSent = '';
  const textRange = document.createRange();
  const lowest = (nodes) => {
    let max = 0;
    for (const node of nodes) max = Math.max(max, bottomOf(node));
    return max;
  };
  const halfLeading = (style) => {
    const lineHeight = parseFloat(style.lineHeight);
    if (!lineHeight) return 1;
    return Math.max(0, (lineHeight - (parseFloat(style.fontSize) || 0)) / 2);
  };
  const bottomOf = (node) => {
    if (node.nodeType === Node.TEXT_NODE) {
      if (!node.nodeValue.trim()) return 0;
      textRange.selectNodeContents(node);
      return textRange.getBoundingClientRect().bottom + scrollY + halfLeading(getComputedStyle(node.parentElement));
    }
    if (node.nodeType !== Node.ELEMENT_NODE) return 0;
    const style = getComputedStyle(node);
    if (style.display === 'none' || style.position === 'fixed') return 0;
    if (style.display === 'contents') return lowest(node.childNodes);
    const box = node.getBoundingClientRect();
    const end = box.top + scrollY + Math.max(box.height, node.scrollHeight);
    if (style.display === 'inline') return end + halfLeading(style);
    return end + (parseFloat(style.marginBottom) || 0);
  };
  const contentHeight = () => {
    const body = document.body;
    const own = getComputedStyle(body);
    const bottom = lowest(body.childNodes);
    const tail = ['paddingBottom', 'borderBottomWidth', 'marginBottom'].reduce((sum, key) => sum + (parseFloat(own[key]) || 0), 0);
    return Math.ceil(bottom + tail);
  };
  const sendHeight = () => {
    if (!nonce) return;
    const px = Math.max(160, Math.min(1600, contentHeight()));
    const key = nonce + ':' + px;
    if (key === lastSent) return;
    lastSent = key;
    parent.postMessage({ type: 'height', px, nonce }, '*');
  };
  addEventListener('message', (event) => {
    if (event.source !== parent) return;
    const data = event.data;
    if (data?.type !== 'theme' || !['light', 'dark'].includes(data.mode) || typeof data.nonce !== 'string' || !data.nonce || !data.vars || typeof data.vars !== 'object') return;
    nonce = data.nonce;
    document.documentElement.dataset.theme = data.mode;
    for (const [name, value] of Object.entries(data.vars)) {
      if (typeof value !== 'string') continue;
      const trimmed = value.trim();
      const resolved = CHANNEL_VARS.has(name) && BARE_OKLCH.test(trimmed) ? `oklch(${trimmed})` : value;
      document.documentElement.style.setProperty(name, resolved);
    }
    sendHeight();
    if (pendingUrl) {
      parent.postMessage({ type: 'open-link', url: pendingUrl, nonce }, '*');
      pendingUrl = null;
    }
  });
  new ResizeObserver(sendHeight).observe(document.body);
  new MutationObserver(sendHeight).observe(document.body, {
    subtree: true,
    childList: true,
    characterData: true,
    attributes: true,
  });
  addEventListener('click', (event) => {
    if (parent === window) return;
    const link = event.target instanceof Element ? event.target.closest('a[href]') : null;
    if (!link) return;
    const url = new URL(link.href, location.href);
    if (!['http:', 'https:'].includes(url.protocol)) return;
    if (url.href.split('#')[0] === location.href.split('#')[0]) return;
    event.preventDefault();
    if (nonce) {
      parent.postMessage({ type: 'open-link', url: url.href, nonce }, '*');
    } else {
      pendingUrl = url.href;
    }
  });
</script>
```

### Page kit and report templates

Do not write a report page from nothing. Copy a template, replace its one `const DATA = {...}` object, and publish the copy with `path`. This costs about 1-2 k output tokens and keeps the theme bridge, the type scale and the states the same on every page.

1. Pick the template that fits the question:

<!-- prettier-ignore -->
| Question | Template | Main visual (`DATA.visual.type`) |
| --- | --- | --- |
| Where does the work stand? | [report-status.html](references/report-status.html) | `segments` or `bars` |
| Is this change ready? What did the review find? | [report-review.html](references/report-review.html) | `findings` |
| Which option? | [report-comparison.html](references/report-comparison.html) | `compare` |
| What is the plan and where are we in it? | [report-plan.html](references/report-plan.html) | `steps` |

2. `cp` the template to `.ptah/tmp/<name>.html` in the workspace. Do not read the whole file: find the data block with `grep -n "ptah-page-kit:data" <file>`, read only that line range, and use the Edit tool inside it (the script and CSS stay untouched). [page-kit.html](references/page-kit.html) shows every component and the full `DATA` shape (`tiles`, one `visual`, `needs`, `risks`, `details`, `sources`, `notChecked`, `asOf`); every template also accepts `type: 'line'`, but only page-kit.html has a sample of it.
3. Fill `DATA` with verified values. A value you do not know is `null` (shown as "unknown"), never `0`. Write "(estimate)" in the text of an estimate. Set `asOf` to the time of the data. List what you did not check in `notChecked`; the items of `sources` and `notChecked` are texts or numbers; a number above 9007199254740991 is a fault. Chart values are numbers, or a numeric text such as `'42'` or `'42 (estimate)'`; any other text is shown as unknown, and a number above 9007199254740991 is a fault. A value that comes from an estimate keeps "(estimate)", and shares are unknown while one part is unknown. `risks[].text` and `needs[].title` are required. A part of `DATA` with the wrong shape shows a fault line on the page: correct it before you publish. Words such as "not run", "could not verify", "no data", "missing", "pending", "skipped", "N/A" and "TBD", and a lone dash, take the success mark away. A steps visual needs at least one step and a comparison needs at least one row. The page shows a fault for either empty list. A `findings` verdict with the state `ok` is green only when the items are readable, at least one exists, and none is blocking or unknown. Inside a text, write each `<` as `\u003c` (so a closing script tag starts with `\u003c/script`); a literal closing script tag breaks the page.
4. Keep the order the kit gives: headline, key numbers, one main visual, Needs you, Risks, details, footer. Risks are always visible. A needed decision goes in `needs`. Mark at most one option of each decision as `recommended`: two marks in one decision are a fault, and then the page marks none.
5. Do not edit the CSS or the script between the `ptah-page-kit` markers; the five files carry the same text there. Change it only when no template fits, and then follow the design rules in the switch text (one accent, light and dark, 360 px, keyboard, reduced motion).
6. Publish with `ptah_artifact_publish { title, path }`, then describe the page in at most three lines. A new publish is a new page.

For a page that no template fits, write free HTML with the theme bridge above.
