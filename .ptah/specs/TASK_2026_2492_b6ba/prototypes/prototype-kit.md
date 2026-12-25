# Prototype kit — the harness every `vN.html` must use

This kit holds the parts that are the same in all four prototypes. Copy them
verbatim. Spend your effort on the concept layout, not on the harness.

## Files in this folder

| File | Use |
| --- | --- |
| `tokens.css` | Real Ptah theme token values, light and dark. Copy the whole file into the `<style>` block of your prototype. Do not edit the values. |
| `provider-marks.svg.html` | An SVG sprite with the real vendored provider marks. Paste it as the first element inside `<body>`. |
| `provider-marks.json` | The same path data as JSON, if you need a single mark. |
| `sample-data.json` | The rows every prototype must render. Render all of them. |

## Hard rules

1. One file per prototype. It must open in a browser with no server, no build
   step and no network. All CSS is inline in one `<style>` block. All
   JavaScript is inline in one `<script>` block.
2. Do not use a CSS framework, a CDN link, a font link or an external image.
3. Use only the variables from `tokens.css`. Do not write a raw colour value
   such as `#888` or `rgba(...)` anywhere in your CSS.
4. Muted text uses `var(--base-content-muted)`. Never use `--base-content`
   at an opacity for muted text.
5. The sidebar frame is exactly `var(--inspector-width)` (336 px) wide.
6. Render every row of `sample-data.json`, with the same values and the same
   order. The four prototypes must stay comparable.
7. Write nothing outside this `prototypes/` folder. Do not run `git`, `npm`,
   `npx` or `nx`.

## Required page skeleton

```html
<!doctype html>
<html lang="en" data-theme-mode="light">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>Inspector concept V1 — <concept name></title>
<style>
/* 1. Paste the whole contents of tokens.css here. */
/* 2. Then the harness CSS below. */
/* 3. Then your concept CSS. */
</style>
</head>
<body>
<!-- Paste provider-marks.svg.html here. -->

<header class="harness-bar">
  <h1 class="harness-title">V1 — <concept name></h1>
  <button type="button" id="theme-toggle" class="harness-button" aria-pressed="false">
    Dark theme
  </button>
</header>

<main class="harness-stage">
  <aside class="inspector" aria-label="Session inspector">
    <!-- Your two sections go here: plan limits, then tasks. -->
  </aside>
</main>

<div id="tooltip" role="tooltip" class="tooltip" hidden></div>

<script>
/* Paste the harness script below. */
</script>
</body>
</html>
```

## Harness CSS (copy verbatim)

```css
*, *::before, *::after { box-sizing: border-box; }
html { color-scheme: light; }
html[data-theme-mode='dark'] { color-scheme: dark; }
body {
  margin: 0;
  background: var(--surface-2);
  color: var(--base-content);
  font-family: ui-sans-serif, system-ui, -apple-system, 'Segoe UI', sans-serif;
  font-size: var(--ptah-text-label-size);
  line-height: 1.45;
}
.harness-bar {
  display: flex; align-items: center; justify-content: space-between;
  gap: var(--ptah-space-3);
  padding: var(--ptah-space-3) var(--ptah-space-4);
  border-bottom: 1px solid var(--surface-border);
  background: var(--surface-1);
}
.harness-title { margin: 0; font-size: 0.8125rem; font-weight: 600; }
.harness-button {
  padding: var(--ptah-space-1) var(--ptah-space-3);
  border: 1px solid var(--surface-border-strong);
  border-radius: var(--rounded-btn);
  background: var(--surface-0);
  color: var(--base-content);
  font: inherit;
  cursor: pointer;
}
.harness-button:focus-visible {
  outline: 2px solid var(--base-content);
  outline-offset: 2px;
}
.harness-stage { padding: var(--ptah-space-6); }
.inspector {
  width: var(--inspector-width);
  border: 1px solid var(--surface-border);
  border-radius: var(--rounded-box);
  background: var(--surface-0);
  overflow: hidden;
}
/* Provider mark. Always 14 px, always currentColor. */
.mark { width: 14px; height: 14px; display: block; flex: 0 0 auto; }
.monogram {
  width: 14px; height: 14px; display: grid; place-items: center; flex: 0 0 auto;
  border: 1px solid currentColor; border-radius: 3px;
  font-size: 7px; font-weight: 700; line-height: 1; letter-spacing: -0.02em;
}
/* Tooltip panel. Mirrors ptah-tooltip-panel: neutral fill, hint-size text. */
.tooltip {
  position: fixed; z-index: 50; max-width: 272px;
  padding: var(--ptah-space-2) var(--ptah-space-3);
  border-radius: var(--rounded-btn);
  background: var(--neutral);
  color: var(--neutral-content);
  font-size: var(--ptah-text-hint-size);
  line-height: 1.4;
  box-shadow: var(--elev-shadow-raised);
  pointer-events: auto;
}
.tooltip[hidden] { display: none; }
.sr-only {
  position: absolute; width: 1px; height: 1px; padding: 0; margin: -1px;
  overflow: hidden; clip: rect(0 0 0 0); white-space: nowrap; border: 0;
}
```

## Harness script (copy verbatim)

It copies the behaviour of `libs/frontend/ui/src/lib/button/tooltip.directive.ts`.
Any element with a `data-tip` attribute gets a tooltip. The element must be
focusable: give it `tabindex="0"`, or make it a `<button>`.

```js
(function () {
  var SHOW_DELAY = 250;
  var LEAVE_GRACE = 100;
  var panel = document.getElementById('tooltip');
  var host = null;
  var timer = null;
  var openedByFocus = false;
  var overHost = false;
  var overPanel = false;

  function clearTimer() { if (timer) { clearTimeout(timer); timer = null; } }

  function place() {
    if (!host) return;
    var box = host.getBoundingClientRect();
    var size = panel.getBoundingClientRect();
    var left = box.left + box.width / 2 - size.width / 2;
    left = Math.max(8, Math.min(left, window.innerWidth - size.width - 8));
    var top = box.top - size.height - 8;
    if (top < 8) top = box.bottom + 8;
    panel.style.left = left + 'px';
    panel.style.top = top + 'px';
  }

  function show(target, fromFocus) {
    clearTimer();
    var text = target.getAttribute('data-tip');
    if (!text) return;
    host = target;
    openedByFocus = !!fromFocus;
    panel.textContent = text;
    panel.hidden = false;
    place();
    // aria-describedby, unless the tooltip repeats the accessible name.
    var name = (target.getAttribute('aria-label') || target.textContent || '').trim();
    if (name !== text) target.setAttribute('aria-describedby', 'tooltip');
  }

  function hide() {
    clearTimer();
    openedByFocus = false;
    overPanel = false;
    panel.hidden = true;
    if (host) host.removeAttribute('aria-describedby');
    host = null;
  }

  function scheduleHide() {
    clearTimer();
    if (!openedByFocus) timer = setTimeout(hide, LEAVE_GRACE);
  }

  document.addEventListener('pointerenter', function (event) {
    var target = event.target instanceof Element ? event.target.closest('[data-tip]') : null;
    if (!target || event.pointerType === 'touch') return;
    overHost = true;
    clearTimer();
    if (panel.hidden) timer = setTimeout(function () { show(target, false); }, SHOW_DELAY);
  }, true);

  document.addEventListener('pointerleave', function (event) {
    if (!(event.target instanceof Element) || !event.target.closest('[data-tip]')) return;
    overHost = false;
    // WCAG 1.4.13: stay open while the pointer is on the host or the panel.
    if (!openedByFocus && !overPanel) scheduleHide();
  }, true);

  document.addEventListener('focusin', function (event) {
    var target = event.target instanceof Element ? event.target.closest('[data-tip]') : null;
    if (!target || !target.matches(':focus-visible')) return;
    show(target, true);
  });

  document.addEventListener('focusout', function () {
    if (!openedByFocus) return;
    if (overHost || overPanel) openedByFocus = false;
    else hide();
  });

  document.addEventListener('keydown', function (event) {
    if (event.key === 'Escape' && !panel.hidden) { event.preventDefault(); hide(); }
  });

  panel.addEventListener('pointerenter', function () { overPanel = true; clearTimer(); });
  panel.addEventListener('pointerleave', function () { overPanel = false; if (!overHost) scheduleHide(); });
  window.addEventListener('scroll', place, true);
  window.addEventListener('resize', place);

  var toggle = document.getElementById('theme-toggle');
  toggle.addEventListener('click', function () {
    var dark = document.documentElement.getAttribute('data-theme-mode') === 'dark';
    document.documentElement.setAttribute('data-theme-mode', dark ? 'light' : 'dark');
    toggle.setAttribute('aria-pressed', String(!dark));
    toggle.textContent = dark ? 'Dark theme' : 'Light theme';
  });
})();
```

## Accessibility contract

- Every tooltip trigger is reachable by `Tab` and opens its tooltip on
  `:focus-visible`.
- `Escape` closes an open tooltip.
- A tooltip is hoverable: it stays open while the pointer is over the panel.
- A tooltip never holds the only copy of critical information. The status
  number stays visible in the row.
- Every meter, ring or bar carries `role="progressbar"` with
  `aria-valuenow`, `aria-valuemin="0"`, `aria-valuemax="100"` and an
  `aria-label`. A value that is unknown uses `aria-valuetext="unknown"` and
  omits `aria-valuenow`.
- Colour is never the only signal of state. Pair every state colour with a
  glyph, a shape or a word.
- Each section has a heading and an `aria-labelledby` region.
- Decorative SVG uses `aria-hidden="true"` and `focusable="false"`.
