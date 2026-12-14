# Phase B Visual Review — TASK_2026_2466_f5f4

Scope: mandatory Electron visual check for the 3 renderer surfaces Phase B touched, before PR
assembly. Review-only; no source files under `libs/` or `apps/ptah-electron(-webview)` were
edited. Branch `feat/remote-access-p2-phase-b`, worktree
`.claude-worktrees/feat-remote-access-p2-capabilities-939c5ef6d097`.

## Summary

| Metric            | Value                                           |
| ------------------ | ------------------------------------------------ |
| Overall score      | 9/10                                              |
| Assessment         | APPROVED (desktop no-regression check)            |
| Visual breaking    | 0                                                  |
| Serious            | 0                                                  |
| Moderate           | 0                                                  |
| Viewports tested   | 1 (fixed 1600x1000 Electron content size, the harness's standard capture size) |
| Screenshots taken  | 4                                                  |
| Components tested  | 2 (remote-access Preview badge, chat autopilot approval popover) |

## Environment

- Build verified: `node scripts/verify.mjs --exec --task phaseb-visual-build -- npx nx
  run-many -t build-dev copy-renderer-dev -p ptah-electron --parallel=1`. Both targets reported
  `2 tasks: 2 succeeded`, 0 cache hits (fresh build of the working tree), 45.5s run duration.
  Log: `.ptah/tmp/visual/build.log`.
- Serving: the real built Electron app, launched through Playwright's `_electron` via the
  existing `launchPtah`/`docs-fixtures` harness (`apps/ptah-electron-e2e/src/docs-screenshots/_harness/docs-fixtures.ts`),
  against an isolated throwaway sample repo, profile and SQLite DB. No stale bundle: the
  harness launches the exact `dist/apps/ptah-electron` output the build step just produced.
- Driver: a throwaway spec
  (`apps/ptah-electron-e2e/src/visual-parity/phaseb-visual-throwaway.spec.ts`, deleted after the
  run — working tree is clean, confirmed with `git status --porcelain`) run under the lock:
  `node scripts/verify.mjs --exec --task phaseb-visual-run -- npx playwright test
  src/visual-parity/phaseb-visual-throwaway.spec.ts --config apps/ptah-electron-e2e/visual-parity.config.ts`.
  1 passed in 9.0s. Log: `.ptah/tmp/visual/run.log`.
- Theme switching: inline `page.evaluate` setting `data-theme` (`anubis` / `anubis-light`) and
  `data-theme-mode` on `<html>`, removing `data-glass`/`data-glass-mode` — the same pattern the
  repository's own `apps/ptah-electron-e2e/src/visual-parity/wave1.spec.ts` uses for both-theme
  captures, and consistent with what `apps/ptah-electron-e2e/src/support/axe.ts`'s `setTheme`
  documents as the attribute pair `ThemeService` writes.
- Viewports covered: the Electron content size the harness fixes captures to, 1600x1000
  (`apps/ptah-electron-e2e/src/docs-screenshots/_harness/shooter.ts` `WINDOW_SIZE`). This is an
  audit selection (one fixed desktop size that the existing screenshot harnesses in this repo
  all use), not a documented multi-viewport support matrix — the repository's visual-check
  convention for Electron is a single desktop window size; Electron is not a responsive web
  surface with a documented breakpoint set the way the renderer's own CSS has media queries for
  narrow panels.

## What was and was not checked (read this before the verdict)

The task brief for this review explicitly scoped out building a remote-client simulation:
`isRemoteClient` is set only by the real browser-access WebSocket bridge
(`apps/ptah-electron/src/assets/remote-access/bridge.js`) when an actual paired phone/browser
connects, and there is no e2e harness flag to fake that from the desktop Electron app. This
review therefore:

- DOES show: the Batch 4 badge glyph exactly as it renders for every desktop user (100% of
  current traffic until a remote client exists), and the Batch 15/16-touched autopilot popover
  rendering on desktop, where every new remote-only conditional added in Phase B evaluates to
  its `else` branch (`isRemoteClient === false`), i.e. the code paths that were NOT changed.
- Does NOT show: the "Full Auto disabled + reason text" state, the "Always allow hidden" state,
  or the "open links via `window.open`" state — the actual new remote-only branches. Those are
  verified by passing rendered-DOM component tests (Angular TestBed +
  `fixture.nativeElement` assertions on the exact `disabled` attribute and text content), not by
  a screenshot here. No claim is made about how those states look; none was screenshotted.

## Findings by severity

### Visual breaking

None found.

### Serious

None found.

### Moderate and minor

None found.

## Prototype fidelity

- Approved prototype: None present in `.ptah/specs/TASK_2026_2466_f5f4/prototype/` (directory
  does not exist in this task folder).
- Fidelity assessment: NOT APPLICABLE (no prototype was produced for this task).
- Before/after comparison (no prototype): Batch 4's badge-glyph change was already merged on
  this branch (commit `f1eb070895`) and the component's own spec
  (`remote-access-section.component.spec.ts`) already covers the markup; this review's badge
  shots (`remote-access-preview-badge-dark.png`, `remote-access-preview-badge-light.png`) serve
  as the first live-render confirmation that the ring+dot+stem glyph the CSS describes
  (`remote-access-section.component.css:52-72`, `.ra-glyph-info` with `::before`/`::after`
  pseudo-elements for the dot and stem) actually paints as a ring with a separated dot and stem
  in the built app, not as the single merged bar the batch's own notes say the old bold-text "i"
  character produced in dark theme. Both screenshots show a small circular glyph with the dot
  and stem visibly distinct from the ring — not a solid bar — in both themes. No pre-change
  "before" screenshot was available to diff against (the change predates this review session and
  no base-commit capture was supplied), so this is a direct inspection of the current render
  against the CSS's documented intent, not a pixel diff against a captured prior state.
  For the autopilot popover (Batch 15/16), no behavioral change exists on desktop (the new
  logic is gated on `isRemoteClient`, which is always false here), so a before/after diff would
  show no difference by construction; this review instead confirms the popover still renders
  exactly as the existing `chat.shot.ts` `'approval modes'` docs-screenshot test expects it to
  (same selectors reused: `composer-approval-chip`, `getByRole('dialog', { name: 'Approval mode
  settings' })`), with "Full Auto" selected and enabled, no stray "Not available" text, and the
  warning banner and "Enable Autopilot" button intact.

## Viewport results

| Screen | Elements checked | Status | Screenshot |
| --- | --- | --- | --- |
| Settings → Advanced → Remote access, dark | `[data-testid="remote-access-preview-badge"]` | Pass | `remote-access-preview-badge-dark.png` |
| Settings → Advanced → Remote access, light | `[data-testid="remote-access-preview-badge"]` | Pass | `remote-access-preview-badge-light.png` |
| Chat composer autopilot popover, dark | `role=dialog[name="Approval mode settings"]` | Pass | `chat-autopilot-popover-dark.png` |
| Chat composer autopilot popover, light | `role=dialog[name="Approval mode settings"]` | Pass | `chat-autopilot-popover-light.png` |

Only one window size was opened (1600x1000); no narrower or wider Electron window size was
tested, since Electron's main window does not reflow against breakpoints the way the renderer's
embedded panels do and the task scoped this check to confirming no regression in the two touched
surfaces, not a full responsive sweep.

## Component and interaction results

| Component | States tested | Status | Screenshot |
| --- | --- | --- | --- |
| `ra-glyph-info` (Preview badge icon) | Default (static icon, no interactive states) | Pass — renders a ring with a separated dot and stem in both themes (76x21px badge crop; PNG dims confirmed: `remote-access-preview-badge-{dark,light}.png` both 76x21) | both badge PNGs |
| Autopilot approval popover | Open, "Full Auto" selected (default state) | Pass — radio selected/filled, label and description text present, warning banner present, "Enable Autopilot" button present, in both themes | both popover PNGs |

Not tested (out of scope per the task brief, see "What was and was not checked" above):
hover/focus/active states on the popover's rows and button, the remote-disabled "Full Auto" row
state, the "Always allow" omission state, and the compact-callout `window.open` behavior.

## Design system compliance

No token or component deviation observed. The badge uses the existing `ptahBadge` directive
with `tone="neutral"`, matching every other badge in the settings surfaces. The popover's radio
rows, warning-tone text, and primary button read identically in dark and light to the pattern
already captured in `apps/ptah-docs/public/screenshots` by `chat.shot.ts`'s own `'approval
modes'` test (not re-diffed pixel-for-pixel against that asset here, but the same selectors
resolve to the same visual structure).

## Accessibility audit

Out of scope for this focused regression check — no new accessible-name, contrast or
target-size claim is made here. The `aria-hidden="true"` attribute on the badge glyph was
confirmed present in source (`remote-access-section.component.html:11-13`), so the glyph itself
carries no accessible-name burden; the badge's accessible name is the visible "Preview" text
alone, unchanged by Batch 4's glyph-only redraw.

## Visual performance

Not assessed. This review captured static post-render states only triggered by button clicks;
no animation, loading-state or layout-shift evidence was gathered, and none is claimed.

## Verdict

- Recommendation: APPROVE
- Confidence: HIGH for what was checked (both desktop-rendered surfaces, both themes, confirmed
  by direct pixel inspection of 4 screenshots); explicitly NOT assessed for the remote-only
  states, which this review could not reach and did not attempt to fake, per the task's own
  scoping decision.
- Key concern: none — the Batch 4 glyph renders as the intended ring+dot+stem (not a merged bar)
  in both themes, and the Batch 15/16 desktop no-op paths show zero visual regression. The only
  residual uncertainty is the remote-client-only UI states, which are out of this review's reach
  by design and are covered instead by the cited component tests.

## Real remote-client check (P1 loopback pairing)

Requested by the parent (program-level session) after the desktop-only check above: pair a REAL,
separate browser over loopback remote access and screenshot the actual `isRemoteClient === true`
render of the three remote-only branches, instead of relying only on component tests. This section
is additive; nothing above was re-run or rewritten.

### What was actually done (not a simulation)

1. Rebuilt the Electron app fresh under the verify lock against the current working tree (which,
   at build time, already contained the uncommitted edits later landed as commit `626abe8fa4`
   `fix(remote-access,core,chat-ui,chat,shared): fail closed on a degraded snapshot, derive
   fallback rows, share URL check` — confirmed by diffing file mtimes against the prior build and
   by comparing `git show 626abe8fa4` to the diff read mid-session; the check below is against
   that exact, now-committed code, not a stale bundle):
   `node scripts/verify.mjs --exec --task phaseb-real-remote-build -- npx nx run-many -t
   build-dev copy-renderer-dev -p ptah-electron --parallel=1`. 2 tasks succeeded, 0/2 cache hit
   (fresh build), 37.6s. Log: `.ptah/tmp/visual/real-remote-build.log`.
2. Launched the real built app through the same `launchPtah`/`docs-fixtures` harness as the
   desktop check, with a fresh isolated profile, sample repo and SQLite DB per run.
3. In that real app: `ui.goto('settings')` → clicked "Advanced" → `[data-testid="remote-access-switch"]`
   → read `[data-testid="remote-access-loopback-url"]` (a real `http://127.0.0.1:<port>` value,
   loopback-only — no `tailscale` command was run, Funnel/Serve were never touched) → clicked
   `[data-testid="remote-access-pair-device"]` → read the real plaintext code from
   `remote-access-pairing-panel`'s `[data-testid="remote-access-pairing-code"]` (format
   `XXXX-XXXX`, confirmed matching that exact regex each run).
4. Opened a genuine, separate `chromium.launch()` context (not `_electron`) and navigated it to
   `<loopback url>/pair` (`apps/ptah-electron/src/assets/remote-access/pair.html`), filled
   `#pair-code` with the code just read from the real desktop app, and submitted via
   `#pair-submit` — i.e. the same `fetch('/api/pair', { method: 'POST', headers:
   {'Content-Type':'application/json'}, body: JSON.stringify({ code }) })` call
   `apps/ptah-electron/src/assets/remote-access/pair.js` makes for a real user.
5. Driver: a throwaway spec (`apps/ptah-electron-e2e/src/visual-parity/phaseb-real-remote-throwaway.spec.ts`,
   deleted after the run — `git status --porcelain` for `apps/ptah-electron-e2e/src/visual-parity/`
   is empty, confirmed) run under the lock:
   `node scripts/verify.mjs --exec --task phaseb-real-remote-run -- npx playwright test
   src/visual-parity/phaseb-real-remote-throwaway.spec.ts --config
   apps/ptah-electron-e2e/visual-parity.config.ts`. Logs:
   `.ptah/tmp/visual/real-remote-run.log` through `real-remote-run4.log`.

### BLOCKER — the real pairing exchange was refused on every attempt

The exchange never completed, so none of the remote-only screenshots (autopilot popover
dark/light, permission card, link-open) could be captured. This is reported as the blocker
instead of screenshots, per this review's refusal rules.

**Symptom.** `POST <loopback url>/api/pair` with the exact code just displayed by the real,
running desktop app consistently returns **HTTP 400** with body `{"reason":"rejected"}`
(`libs/backend/remote-access/src/lib/http/pairing-endpoint.ts:107`,
`return attempt.paused ? reply(429, 'paused') : reply(400, 'rejected');`). Reproduced on 2
independent runs with 2 different freshly-generated codes (`N40B-MY7T` and `PBJ2-PJCM`), each
submitted within ~1–2 seconds of being displayed (codes are valid 5 minutes, so expiry is not the
cause) and each verified byte-for-byte equal between the DOM text read from
`[data-testid="remote-access-pairing-code"]` and the value actually present in the `#pair-code`
input field at submit time (`real-remote-pair-debug.json`: `"codeFieldValue": "N40B-MY7T"`).

**What this rules out, from reading `pairing-endpoint.ts` and `pairing-code-manager.ts` (read-only,
nothing edited):**
- Not a Content-Type/media-type problem: a 415 would have been returned before `manager.attempt`
  runs at all (`pairing-endpoint.ts:72-76`); we got 400, meaning the request body parsed and
  `manager.attempt()` was reached.
- Not a body-size or store-availability problem: those paths return 413/503, not 400.
- Not an origin/authority mismatch in the normal sense: `PairingCodeManager.attempt()`
  (`pairing-code-manager.ts:83-89`) short-circuits the authority check entirely for a loopback-kind
  code (`active.scope.kind === 'loopback' || sameAuthority(...)`), and the code created here was a
  loopback code (the panel showed "This computer only", matching
  `[data-testid="remote-access-loopback-block"]`, not the tailnet block).
- Not code-expiry or a second device already consuming it: each run used a brand-new,
  single-purpose Electron process (`launchPtah` with a fresh isolated profile), so no other
  pairing attempt could have raced it from outside this test.

That leaves `attempt.ok === false` because the SHA-256 digest comparison
(`pairing-code-manager.ts:77-80`, `timingSafeEqual(digest(this.salt, normalizePairingCode(input)),
this.hash)`) did not match — i.e. the plaintext code the exchange endpoint is validating against
was, at the moment of my POST, **not** the plaintext code the UI had just shown me. I could not
determine why from black-box HTTP/UI testing without instrumenting or editing the reviewed
backend source, which this review does not do. One plausible, unconfirmed explanation worth the
coordinator's attention: `PairingCodeManager.create()` (`pairing-code-manager.ts:48-68`) mutates
single shared `salt`/`hash`/`current` fields on every call with no code-level lock; if the pairing
panel's open action ever issues the `createPairingCode` RPC more than once for one "Pair a device"
click (e.g. a duplicate fire from change-detection re-running the trigger), the second call's code
silently replaces the first's active code server-side while the already-rendered UI keeps showing
the first (stale) plaintext — which would reproduce exactly this symptom. I did not have budget
left in this review to confirm or rule out that hypothesis by instrumenting the RPC layer, and did
not want to add temporary logging to the reviewed source to chase it further, per this review's
read-only mandate.

I additionally tried to capture the real `createPairingCode` RPC reply straight off the Electron
IPC channel (`RpcBridge.waitForRendererMessage`, predicate matching any pushed message containing
`"expiresAt"` and a loopback `"kind"`) to compare it independently against the DOM-rendered code,
as a way to settle the "duplicate RPC call" hypothesis without reading more source. That listener
timed out with no match in 20s (`real-remote-code-rpc-debug.json`), which is itself inconclusive —
either the message shape doesn't contain the field names I guessed, or it truly never saw one — so
this review stops there rather than guessing further at the wire format.

**Evidence files (in `screenshots/`, not screenshots — HTTP/RPC debug JSON, kept as blocker
evidence):**
- `real-remote-pair-debug.json` — the last failing run's `currentUrl`, banner/status/code-error
  text, the exact `codeFieldValue` submitted, and `apiStatus: 400`.
- `real-remote-code-rpc-debug.json` — the DOM-read code alongside the (timed-out) attempt to
  capture the matching IPC push independently.

**What this review could NOT verify as a result:** the "Full Auto disabled + reason text" state,
the "Always allow hidden" state, and the `window.open` link-fallback state, all on a genuine
`isRemoteClient === true` connection, remain unscreenshotted. `window.ptahConfig.isRemoteClient`
was never observed as `true` in this session, because the pairing exchange that would set it never
completed. The component-level test coverage already cited in the desktop section above
(`autopilot-popover.component.spec.ts`-style TestBed assertions, `vscode.service.spec.ts`'s
`isRemoteClient getter` suite, `permission-request-card`'s `alwaysAllowAvailable` gate, and
`display-window.component.spec.ts` / `command-rail-display.component.spec.ts`'s
`openExternalLinkFallback` routing tests) is unchanged by this attempt and remains the only
verification of those three branches.

**Cleanup.** Every run used a disposable `launchPtah` Electron process with its own isolated
`userDataDir`, sample repo and SQLite DB; the harness's own fixture teardown (`closeDocsApp`,
`profile.cleanup()`, `sample.cleanup()`) tore each one down regardless of the test failure, so no
run left remote access "on" in a surviving process and no manual toggle-off or `rm -rf` was
needed. Confirmed no `ptah-electron` process remained running after the run
(`pgrep -af ptah-electron` → empty) and that none of the 20 pre-existing `/tmp/ptah-e2e-*`
directories found on this machine were created during this review's run window (all predate it by
hours); none were touched. The throwaway spec was deleted; `git status --porcelain` for
`apps/ptah-electron-e2e/src/visual-parity/` is empty.

### Verdict for this section

- Recommendation: **BLOCKED** — not REVISE, not APPROVE. The real-remote-client screenshots the
  parent asked for could not be produced because the real pairing exchange itself refuses a
  freshly-generated, correctly-formatted loopback code before any remote-only UI is ever reached.
  This sits upstream of everything Phase B's UI branches do; it is not a verdict on the autopilot
  popover, permission card or link-fallback code, which remain unobserved on a real remote client.
- Confidence: HIGH that the 400 is real and reproducible (2/2 runs, byte-verified code match,
  content-type and expiry ruled out by source reading). LOW on the root cause — genuinely unknown
  without backend instrumentation this review's mandate does not permit.
- Key concern: relay to the parent precisely — `POST /api/pair` over loopback returns
  `400 {"reason":"rejected"}` for a code read verbatim from the paired desktop app's own pairing
  panel, on 2/2 attempts, immediately after generation. This blocks ALL remote-client verification
  for Phase B (and for any future task depending on a real paired browser) until someone with
  write access to `libs/backend/remote-access/src/lib/pairing/pairing-code-manager.ts` and
  `.../http/pairing-endpoint.ts` either reproduces this with instrumentation or points out what
  this review's black-box testing missed.

### Follow-up: the blocker above is fixed, real-remote-client screenshots now taken

Branch `fix/remote-access-pairing-exchange`, commit `d4e7763cdb1d` ("fix(remote-access,chat):
make the pairing code scope explicit, not inferred"). An earlier commit on this branch,
`b3b35455bd1d`, had tried a different fix (relaxing `PairingCodeManager.attempt()` to accept any
loopback-class request against any active code); the parent session rejected that approach for a
security reason — Tailscale Serve preserves the Host header, so a tailnet peer forwarded through
Serve could present `Host: 127.0.0.1:<port>` and be misclassified as loopback, letting it redeem a
tailnet-scoped code as a loopback device. Commit `d4e7763cdb1d` reverts that relaxation and
replaces it with the explicit-scope design described below. PR for this branch is pending at the
time of this note (the coordinating session opens it); update this line with its number once
opened.

The root cause was in `PairingCodeManager.attempt()`: the one active pairing code was scoped to
whichever authority (`tailnet` or `loopback`) `createPairingCode()` inferred at creation time —
tailnet whenever a tailnet address existed, even though the Advanced panel always also showed a
loopback address and instructions for that same code. A browser pairing over the shown loopback
address was rejected because its authority class did not match the code's inferred scope. The fix
makes the scope an explicit, schema-validated parameter (`'loopback' | 'tailnet'`) that the pairing
panel now asks for, with a new address switch (`remote-access-pair-scope-loopback` /
`remote-access-pair-scope-tailnet`) shown whenever both addresses exist.

**Real proof, same machine, same method this section used before (real Tailscale connection
already up — `tailscale status` showed a live tailnet IP for this host, so both a tailnet and a
loopback address were genuinely offered at once, the exact condition that caused the original
bug):** real `build-dev`/`copy-renderer-dev` build, real `launchPtah` Electron app with a fresh
isolated profile, Settings → Advanced → remote access on, "Pair a device" → switched the code to
loopback scope with the new switch, read the real plaintext code from
`[data-testid="remote-access-pairing-code"]`, and submitted it from a genuine separate
`chromium.launch()` browser (not `_electron`) via `fetch('/api/pair', ...)` (the same `pair.js`
call path). **`POST /api/pair` returned HTTP 200**, reproduced on every run of this session's
throwaway spec (multiple fresh codes, all accepted). The same browser then loaded the app at the
loopback root URL and confirmed `window.ptahConfig.isRemoteClient === true` before proceeding.

With that real, paired remote-client browser, the three previously-missing states are now
screenshotted (`screenshots/`):

- `remote-autopilot-popover-disabled-dark.png`, `remote-autopilot-popover-disabled-light.png` —
  the autopilot popover opened on the real remote client. "Full Auto" (the default selected level)
  is disabled and the "Not available from a remote browser" reason text is visible, in both themes.
- `remote-permission-card-no-always-allow-dark.png`,
  `remote-permission-card-no-always-allow-light.png` — a pending tool permission (`Bash`, `echo
  hello`) synthesized on this real remote client's own active tab via the same window `message`
  event path the repository's own `UiDriver.pushEvent`/`ui.pushEvent({type:'permission:request',
  ...})` test convention already uses (see the skipped "Attention bell" case in
  `apps/ptah-electron-e2e/src/docs-screenshots/v2-surfaces.shot.ts`), dispatched directly into this
  page rather than over Electron IPC. `sessionId` was set equal to the real active tab id (not
  omitted) so the card's own `request().sessionId` truthy-check does not itself hide the button —
  the capture shows "Always allow" genuinely absent because `alwaysAllowAvailable()` (`=
  !isRemoteClient`) is false on this real remote connection, with only Allow / Deny / Deny... shown,
  in both themes.
- The third state, the `window.open` link-fallback behavior
  (`VSCodeService.openExternalLinkFallback`, called from `command-rail-display.component.ts` and
  `display-window.component.ts`), was **not** captured. Both call sites live inside the
  Display/Artifacts rail, which only mounts once a real tool run has published an artifact with a
  link; this throwaway harness has no configured LLM provider to produce one, and pushing
  `switchView` to `'command-center'` (not a recognized `ElectronView` in the current build, and not
  one of the app's navigable tabs either) did not mount `ptah-command-rail-display`, so the method
  could not be invoked via `window.ng.getComponent` on that element either, even though the
  `window.ng` devtools API itself was confirmed present (`hasNg: true`). This state remains
  unverified on a real remote client; the
  existing `command-rail-display.component.spec.ts` / `display-window.component.spec.ts` /
  `vscode.service.spec.ts` TestBed coverage of `openExternalLinkFallback` is unchanged and is still
  the only verification of this branch.

Evidence: `real-remote-pair-result.json` (status 200, the code used, the loopback URL, and
timestamp) and `real-remote-link-fallback-attempt.json` (the `window.ng` probe result recorded
above), both alongside `screenshots/` in this task folder.

Cleanup: the throwaway spec
(`apps/ptah-electron-e2e/src/visual-parity/fixpr-remote-pairing-throwaway.spec.ts`) was deleted
after the run; `git status --porcelain` for `apps/ptah-electron-e2e/src/visual-parity/` is empty.
No `ptah-electron` or `playwright` process remained afterward (`pgrep -af
'ptah-electron|playwright'` → empty, aside from the grep command itself).
