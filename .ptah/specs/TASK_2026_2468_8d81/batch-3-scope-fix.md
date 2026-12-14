# Batch 3 — the scope mismatch stops destroying the code

A correct pairing code presented at the wrong authority is still refused, but it is no
longer accounted for as a guess. The scope check itself is untouched.

## Failing first

The regression tests were written and run against the unchanged production code first:
`.ptah/tmp/batch3-failing-first.log`.

```
Test Suites: 3 failed, 3 total
Tests:       13 failed, 47 passed, 60 total
```

```
FAIL remote-access libs/backend/remote-access/src/lib/pairing/pairing-code-manager.spec.ts
  ● normalizes and consumes once, keeping the generation until cancellation
  ● counts a wrong code once and expires the code on the fifth
  ● TASK_2026_2468_8d81 refuses a scope mismatch without spending the code
  ● TASK_2026_2468_8d81 refuses a tailnet code at another authority and keeps it
  ● TASK_2026_2468_8d81 survives a full attempt budget of scope mismatches
  ● TASK_2026_2468_8d81 never pauses on scope mismatches alone
  ● pauses across codes until resume or timeout true
  ● pauses across codes until resume or timeout false
FAIL remote-access libs/backend/remote-access/src/lib/remote-access-host.integration.spec.ts (10.158 s)
  ● TASK_2026_2466_f5f4 rejects a tailnet-scoped code redeemed from loopback
  ● TASK_2026_2466_f5f4 rejects a loopback-scoped code redeemed from tailnet
  ● TASK_2026_2468_8d81 a scope mismatch with the correct code does not consume the code on its first attempt
  ● TASK_2026_2468_8d81 repeated scope mismatches neither destroy the code nor pause the host
FAIL remote-access libs/backend/remote-access/src/lib/http/pairing-endpoint.spec.ts
  ● TASK_2026_2468_8d81 names the scope stage for the right code at the wrong authority
```

The defect itself, stated by the assertions:

```
  ● TASK_2026_2468_8d81 refuses a scope mismatch without spending the code

    expect(received).toEqual(expected) // deep equality

    - Expected  - 1
    + Received  + 0

      Object {
    -   "mismatch": "scope",
        "ok": false,
        "paused": false,
      }

      67 | it('TASK_2026_2468_8d81 refuses a scope mismatch without spending the code', () => {
      68 |   const { code } = manager.create(60, local);
    > 69 |   expect(manager.attempt(code, peer)).toEqual(wrongScope);
         |                                       ^
      70 |   expect(manager.active).not.toBeNull();
```

```
  ● TASK_2026_2468_8d81 repeated scope mismatches neither destroy the code nor pause the host

    expect(received).toBe(expected) // Object.is equality

    Expected: 200
    Received: 400

      584 |     expect((await post(code, loop())).status).toBe(400);
      585 |   // A whole attempt budget of mismatches later, the right address still pairs.
    > 586 |   expect((await post(code, managed)).status).toBe(200);
```

```
  ● TASK_2026_2468_8d81 names the scope stage for the right code at the wrong authority

    expect(jest.fn()).toHaveBeenCalledWith(...expected)

    - Expected
    + Received

      "pair-refused",
      Object {
    -   "reason": "scope",
    +   "reason": "code",
      },

    Number of calls: 1
```

The 8 remaining failures are the pre-existing assertions that pin the `Attempt` shape
(`toEqual({ ok: false, paused: false })`) and the inverted premise of the old
`counts scope failures once and expires on the fifth` test; all were updated in place.

## Change per file

### `libs/backend/remote-access/src/lib/pairing/pairing-code-manager.ts`

- `Attempt`'s failure member gains `mismatch: 'code' | 'scope'`, documented at the type.
- `attempt()` keeps the `timingSafeEqual` call as its first statement and the
  `this.paused` early return before the active-code branch — neither moved. The scope
  predicate is now a local `scoped`, evaluated from `active` and `ctx` only, so nothing
  that depends on the submitted code was reordered.
- `matches && active` now splits: `scoped` pairs as before; otherwise the method returns
  `{ ok: false, paused: false, mismatch: 'scope' }` and returns **before** the
  `++this.attempts`, the `this.failures.push` and the `this.pausedUntil` assignment.
  `this.current` is left in place. A comment at that return says why the attempt budget
  protects nothing there.
- The paused early return and the counted failure path both carry `mismatch: 'code'`, so
  an absent or expired code and a wrong code remain indistinguishable, as before.

### `libs/backend/remote-access/src/lib/http/pairing-endpoint.ts`

- `RefusalStage` gains `'scope'`, next to `'code'`.
- The failed-attempt branch became a statement form: a paused manager still answers
  429 `paused`, and every other refusal answers `reply(400, 'rejected', attempt.mismatch)`.
  The stage string is the only thing that varies; a comment records that the status and
  body are intentionally unchanged pending the user's decision about naming the wrong
  address to the client.
- `deps.onPairingChanged?.()` still fires for every failed attempt, unchanged.

### `libs/backend/remote-access/src/lib/pairing/pairing-code-manager.spec.ts`

Added the shared `wrongCode` / `wrongScope` expectations and the `peer` tailnet context,
imported `PAIRING`, and updated the three pre-existing `toEqual` assertions for the new
field. Replaced `counts scope failures once and expires on the fifth` — whose premise was
the defect — with `counts a wrong code once and expires the code on the fifth`, which
keeps that coverage using wrong codes. New tests: a scope mismatch keeps the code and the
code then pairs at its own scope; a tailnet code at a different port, a different host and
a different kind all refuse as `'scope'` and survive; `PAIRING.attemptsPerCode` mismatches
leave the code pairing; `PAIRING.globalFailureLimit + 1` mismatches leave `paused` false.

### `libs/backend/remote-access/src/lib/http/pairing-endpoint.spec.ts`

`setup()` now supplies `onPairingChanged` (previously absent, so the optional call was a
no-op and no test observed it). One new test posts a tailnet-scoped code through the
loopback listener and asserts stage `scope`, status 400, body `{"reason":"rejected"}`,
exactly one `pair-refused` event, one `onPairingChanged` call, and a surviving
`manager.active`.

### `libs/backend/remote-access/src/lib/remote-access-host.integration.spec.ts`

- The three `refusalStages()` assertions for a scope mismatch now expect `['scope']`
  (the two from `4b4c6ac568` plus the first-attempt test at the same site); their HTTP
  assertions are untouched.
- `five scope mismatches … destroy it, and ten push the host into the global pause` is now
  `repeated scope mismatches neither destroy the code nor pause the host`: same structure
  and cursor-based stage assertions, but after `PAIRING.attemptsPerCode` mismatches the
  code pairs with 200 from the right address, and after `PAIRING.globalFailureLimit + 1`
  mismatches on a second code the right address still answers 200 — no 429 anywhere.
- New: `a scope mismatch leaves the pairing panel active` reads
  `service.getStatus().pairing.state` after the mismatched post. `PairingStatus.callbacks`
  moves `active` to `locked` only when `!this.manager.active`
  (`service/remote-access-status.ts:185`), so the surviving code keeps the panel correct.
- `PAIRING` added to the existing `./remote-access.constants` import.

## Behavior table

A correct code presented at the wrong authority scope:

| | before | after |
| --- | --- | --- |
| HTTP status | 400 | 400 (unchanged) |
| Response body | `{"reason":"rejected"}` | `{"reason":"rejected"}` (unchanged) |
| Host-log stage | `code` | `scope` |
| Attempts consumed (`attemptsPerCode`) | 1 of 5 | 0 |
| Global failures pushed (`globalFailureLimit`) | 1 of 10 | 0 |
| Code survives | destroyed on the 5th | always |
| Panel `pairing.state` | `locked` from the 5th | `active` |
| 10 mismatches | 10-minute 429 pause for every client | no pause |
| `onPairingChanged` | called | called (unchanged) |

A wrong code, a malformed body and an absent or expired code are unchanged in every
column: stage `code`, one attempt, one global failure, destroyed on the fifth.

## Security note

The scope check still refuses, so the Tailscale-Serve concern behind `d4e7763cdb` stands:
a tailnet peer presenting `Host: 127.0.0.1:<port>` is classed loopback and still cannot
redeem a tailnet-scoped code, and vice versa. Only the accounting moved.

Not counting the refusal opens no brute-force path, because the branch is unreachable
without the secret. `mismatch: 'scope'` requires `timingSafeEqual` over the salted digest
to have returned true against a live `active` code — that is, the caller already holds the
full 40-bit code. There is nothing further to guess with it, so the attempt budget would
be rate-limiting a party that has already won the guessing game. An attacker without the
code never reaches the branch: a wrong digest falls through to the counted path with its
unchanged budget of 5 per code and 10 failures per 10-minute window, so the brute-force
cost per code is exactly what it was.

The uncounted path is also bounded by the code's own lifetime (60-900 s) and cannot be
used to keep a code alive forever: a mismatch neither extends `expiresAt` nor resets
`this.attempts`, so a code that is being guessed at its real address still dies on the
fifth wrong try while mismatches are in flight.

What an attacker who does hold the code gains is the ability to learn, from the host log
alone, that the address was wrong — but the log is host-side only and the HTTP reply is
byte-identical to a wrong-code refusal, so nothing new crosses the trust boundary. What
the legitimate user gains is that retrying at the wrong URL no longer burns their code or
locks every device out of pairing for ten minutes.

## Verification

Run from the worktree root; logs in `.ptah/tmp/`.

```
npx jest --config libs/backend/remote-access/jest.config.ts --runInBand --coverage=false \
  --runTestsByPath <the three spec files above>
→ exit 0 — Test Suites: 3 passed, 3 total / Tests: 60 passed, 60 total
  (.ptah/tmp/batch3-jest.log; same 60 tests as the failing-first run, 13 of which failed then)

npx tsc --noEmit --project libs/backend/remote-access/tsconfig.lib.json
→ exit 0, no output (.ptah/tmp/batch3-tsc.log)

npx eslint <the five changed files>
→ exit 0, no output (.ptah/tmp/batch3-eslint.log)
```

After that run, two formatting-only follow-ups: `npx prettier --check` on the five files
reported `remote-access-host.integration.spec.ts` (one `Array<string>(...)` call wrapped
over three lines), fixed with `--write`; and the `reply()` comment in `pairing-endpoint.ts`
was corrected to say that the uncounted `scope` stage is bounded by the code's lifetime
rather than by the attempt budget, re-linted on its own (`exit 0`). Neither touches an
executed statement, so the suite was not re-run.

Not run, per the batch brief and `CLAUDE.md`: `npm run verify`, any `nx` target and any
build. `manager.attempt(` has exactly one production caller, `pairingEndpoint`
(`ptah_grep` over `libs/backend/remote-access/src`), so the type change reaches nothing
else.

## Left undone

- Telling the client that the address, not the code, was wrong. The brief reserves that
  decision for the user; the 400 `rejected` body is unchanged and a comment at the reply
  site records why.
- No UI, RPC or shared-contract change: nothing under `libs/shared/`, `apps/` or any
  renderer path was touched, and `service/remote-access-status.ts` was only read.
- The pairing page still renders this refusal as a wrong code. That copy change depends on
  the pending decision above.
- A tailnet peer that reaches the loopback listener with a preserved Host header now gets
  a free, unlogged-as-guess refusal per attempt; the `pair-refused` event is still emitted
  once per request, which is the existing bound, so no new rate limit was added.
