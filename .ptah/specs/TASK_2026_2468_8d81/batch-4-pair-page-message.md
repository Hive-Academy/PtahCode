# Batch 4 — the pairing page tells the truth about a wrong address

Task: `TASK_2026_2468_8d81`. Scope: the browser pairing page only. The host side of the
`wrong-address` reply is another agent's work and was not touched.

## Copy

Two new strings in the `COPY` object of `pair.js`, placed directly after `rejected` so the
two refusal messages read side by side:

```js
wrongAddress: 'This code is correct. It is for a different address.',
wrongAddressHint:
  'Open the address that Ptah shows with the code. Then enter the code again.',
```

Rendered together the banner reads: _This code is correct. It is for a different address.
Open the address that Ptah shows with the code. Then enter the code again._

Why the wording is true and safe:

- **It says the code is correct.** "This code is correct." is the first sentence, so the
  user stops re-reading the characters. Reaching this reply needs the correct live code,
  so the statement is accurate for every caller who can see it.
- **It says the address is the wrong one for that code.** "It is for a different address."
  attributes the mismatch to the address, not to the code or to the user's typing.
- **It says what to do.** "Open the address that Ptah shows with the code." points at the
  one place that knows the answer — the desktop, which prints the code and its address
  together. "Then enter the code again." is needed because the field is cleared at
  dispatch, so the user must retype even though the code was right.
- **It names nothing the page cannot know.** The page sees a status and a reason, never an
  authority or a class. The copy therefore names no URL, no host, no port and no scope
  word (no "tailnet", "loopback", "local", "LAN", "Wi-Fi"). A test pins this.
- **Tone matches the neighbours.** Compare the existing `notAllowed` /`notAllowedHint`
  pair: a short statement, then an imperative hint that sends the user to the desktop.
- **Simplified Technical English.** Four short sentences, one clause each. No
  contractions, no semicolons, no passive voice. "Open" and "enter" are the same verbs the
  page already uses.
- **Nothing new is disclosed and nothing is stored.** The copy contains no code material,
  and no new logging, display or storage of the submitted code was added anywhere.

## Presentation

**Chosen: `showBanner('warn', 'alert', COPY.wrongAddress, COPY.wrongAddressHint, true)`.**
Not `showCodeError`.

- `showCodeError` writes into `#pair-code-error` and sets `aria-invalid="true"` on the code
  field. That is the page's vocabulary for "what you typed is wrong" — exactly the lie this
  task exists to remove. It is also self-erasing: `onCodeInput` clears a field error on the
  next keystroke, so the explanation would vanish the moment the user started retyping the
  same correct code. A banner survives until the next submit.
- The code field is left clean: this branch never calls `showCodeError`, and `onSubmit`
  already ran `clearCodeError()` at dispatch, so `aria-invalid` is absent and
  `#pair-code-error` is empty. A test asserts both.
- `warn` tone, not `err`: nothing failed on the desktop and nothing is lost. This matches
  the `paused` banner, which is also a recoverable "try elsewhere or later" state. `err` is
  reserved on this page for storage and transport failures.
- Accessibility follows the established banner pattern exactly, with no new element, no new
  class and no HTML or CSS change. `showBanner` inserts a **new** node each time and sets
  `role="alert"`, which is an implicitly assertive live region, so the message is announced
  even when the previous banner carried the same text. `tabIndex = -1` plus the `focus`
  argument moves focus onto the banner, so a screen-reader user lands on the explanation
  and reads the hint line in the same node, instead of being dropped on a field that now
  looks unlabelled. This is the same `('role', 'alert') + focus` treatment the `paused`
  (429) and `notAllowed` (403) branches use — the two other refusals that are not typing
  mistakes. The hint is a second `<p class="pair-banner-hint">` inside the same banner, as
  in the 403 case.
- All DOM writes stay `textContent` and attributes.

## Fallbacks

The reason is read defensively and nothing else about the 400 path changed:

```js
const reason =
  status === 400 && body && typeof body.reason === 'string' ? body.reason : '';
```

| 400 body shape | Result |
| --- | --- |
| `{"reason":"wrong-address"}` | the new banner |
| `{"reason":"rejected"}` | unchanged: `showCodeError(COPY.rejected)` + focus the code field |
| absent or empty body | `response.json()` rejects, `done(400, null)`, `body` is null, generic |
| present but not JSON | `response.json()` rejects the same way, generic |
| JSON `null` | `body &&` guards the property read, generic |
| a bare JSON string or number | `.reason` is `undefined`, no throw, generic |
| `{"reason":"something-else"}` | not equal to `wrong-address`, generic |
| `{"reason":42}` | `typeof` check rejects it, generic |
| status 401 with any body | unchanged: the reason is only read for 400, generic |

No shape can throw: the only unguarded read would be a property of `null`, and `body &&`
covers that. A throw would also be visible to the tests, because the generic error would
never be written.

Busy and abort behaviour is unchanged. `finish()` still runs once, before the status
branch, so the form is re-enabled and the code field cleared identically on every 400. The
abort controller and the 15 s timeout are untouched: the timeout stays armed while the 400
body is read, exactly as it already did for the 200 body, so a stalled 400 body still
releases the form into the unreachable (F10) state rather than hanging.

## Change per file

- MODIFIED `/home/abdo/projects/PtahCode/.claude-worktrees/fix-pairing-400-after-code-match-e0f192608ad9/apps/ptah-electron/src/assets/remote-access/pair.js`
  - `COPY`: added `wrongAddress` and `wrongAddressHint` after `rejected`.
  - `onReply`: a new first branch for `reason === 'wrong-address'` that shows the focused
    warn banner; the existing `status === 400 || status === 401` branch is byte-identical
    and now follows it as `else if`.
  - `onSubmit`'s fetch handler: a non-200 reply no longer always discards its body. A 400
    is read with the same `response.json()` two-handler pattern the 200 path uses, so a
    parse failure settles with no body; every other status still settles immediately with
    `null`. One `const status = response.status;` removes the repetition.
  - Updated the `done` comment to say the 200 **or 400** body is read under the armed
    timeout.
  - No change to `pair.html`, `pair.css` or any constant, so
    `remote-access/browser/asset-parity.spec.ts` keeps passing (it reads `STORAGE_KEYS` and
    `UNAUTHORIZED_REASONS`, both untouched and both ahead of `COPY`).
- MODIFIED `/home/abdo/projects/PtahCode/.claude-worktrees/fix-pairing-400-after-code-match-e0f192608ad9/apps/ptah-electron/src/remote-access/browser/pair.spec.ts`
  - Added the `notJson(status)` helper beside `makeResponse`, for a body that is present but
    unparsable. `makeResponse(400)` already covers the absent body, because its `json()`
    rejects.
  - Added to `describe('response map')`, in the existing style and harness:
    - `400 wrong-address says the code is correct and the address is not` — the exact
      banner text and hint, `role="alert"`, focus on the banner, an empty
      `#pair-code-error`, no `aria-invalid`, no generic message anywhere in the document,
      the form re-enabled, the code field empty, and no navigation.
    - `the wrong-address copy names no address and no scope` — the banner text matches
      none of `https?:`, a `:port`, `localhost`, `127.0.0.1`, `loopback`, `tailnet`,
      `tailscale`, `lan`, `wifi`, and does not echo the raw reason string or the code.
    - `400 rejected keeps the uniform field error and raises no banner`.
    - A six-case `it.each` for every other 400 body shape (no body, not JSON, `null`, a bare
      string, an unknown reason, a non-string reason), each asserting the generic message,
      no banner, focus back on the code field and a re-enabled form.
  - No existing test or helper was modified.

## Verification

Both commands run once, from the worktree root, output captured to a log and filtered.

```
npx jest --config apps/ptah-electron/jest.config.ts --runInBand --coverage=false \
  --runTestsByPath apps/ptah-electron/src/remote-access/browser/pair.spec.ts
```

```
Test Suites: 1 passed, 1 total
Tests:       43 passed, 43 total
Time:        1.333 s
```

exit 0. Log: `.ptah/tmp/batch4-pair-jest.log`. 43 tests, nine of them new; every
pre-existing test still passes.

```
npx eslint apps/ptah-electron/src/assets/remote-access/pair.js \
  apps/ptah-electron/src/remote-access/browser/pair.spec.ts
```

exit 0, no output — both files lint clean, so `pair.js` is **not** excluded from eslint.
Log: `.ptah/tmp/batch4-pair-eslint.log`.

`npx prettier` on the two files reports style issues, but a line-by-line diff against
`npx prettier <file>` shows every complaint is on a pre-existing line (for example the
`it.each([400, 401])` header and the `JSON.stringify(label ? ...)` call). None of the lines
this batch added or changed appears in that diff. Both files were already in this state at
`HEAD`, so nothing was reformatted and no unrelated line was rewritten.

Not run, on purpose: `npm run verify`, any `nx` target and any build (focused checks only
per the brief). No check was run against `libs/backend/remote-access` while another agent
edits it; `asset-parity.spec.ts` imports that project and was therefore left unrun, which
is safe because this batch changed no asset constant.

Not applicable: a visual check. The change reuses the existing `pair-banner-warn` element
and classes, adds no element, no class and no CSS, and the host does not yet send the new
reason, so there is no new rendered state to photograph from a build. If the coordinator
wants a screenshot, it needs the host change first.

## Left undone

- **The host still sends `rejected` for this case.** At the time of writing,
  `libs/backend/remote-access/src/lib/http/pairing-endpoint.ts:139` still replies
  `reply(400, 'rejected', attempt.mismatch)`, with a comment calling the disclosure a
  pending product decision. Until the other agent's change lands, the page keeps today's
  behaviour for a scope mismatch, because the new branch simply never fires. No
  coordination beyond the literal `wrong-address` is needed.
- **The `'wrong-address'` literal is not parity-guarded.** `asset-parity.spec.ts` pins the
  asset's copies of host constants (`STORAGE_KEYS`, `UNAUTHORIZED_REASONS`), but the reason
  string is an inline literal on both sides, so a later rename on the host would silently
  fall back to the generic message. Worth exporting it from `remote-access.constants.ts`
  and pinning it in that parity spec. Both files are outside this batch's write set, so
  this is a recommendation for the host agent or the coordinator, not a change made here.
- **401 does not read its body.** The host has no `wrong-address` path on 401, so adding a
  body read there would be speculative. If one ever appears, the condition is one status
  check away.
- **No CSS or HTML change.** The `warn` banner tone and the hint line already exist, so
  neither file needed touching.
