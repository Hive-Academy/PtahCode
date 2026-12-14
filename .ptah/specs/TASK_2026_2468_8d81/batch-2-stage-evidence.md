# Batch 2 stage evidence - TASK_2026_2468_8d81

All cases run the real `RemoteAccessService` over a real loopback socket. No production file changed. Only `libs/backend/remote-access/src/lib/remote-access-host.integration.spec.ts` was edited. The log format was checked against `log.ts`: the line is `[remote-access] pair-refused reason=<stage>`, and the helper `refusalStages(cursor)` matches it.

## Stage table

| # | Scenario | HTTP status | Stage list | Test |
|---|----------|-------------|------------|------|
| 1 | Loopback-scoped code, loopback Host | 200 (token in body) | `[]` | `TASK_2026_2468_8d81 a real loopback pairing succeeds and refuses nothing` |
| 2 | Tailnet-scoped code, loopback Host | 400 | `['code']` | `TASK_2026_2466_f5f4 rejects a tailnet-scoped code redeemed from loopback` (extended) |
| 3 | Loopback-scoped code, tailnet Host | 400 | `['code']` | `TASK_2026_2466_f5f4 rejects a loopback-scoped code redeemed from tailnet` (extended) |
| 4a | One scope mismatch with the correct code, then the same code at the right authority | 400, then 200 | `['code']` | `... does not consume the code on its first attempt` |
| 4b | Five scope mismatches with the correct code, then the correct authority | 400 x5, then 400 | `code` x6 | `... five scope mismatches ... destroy it, and ten push the host into the global pause` |
| 4c | Continuing 4b: a fresh code mismatched 3 more times, then once more, then from the right authority | 400 x3, 429, 429 | `code` x9 in total, then `paused`, `paused` | same test |
| 5a | Tailnet peer, preserved Host (`node.ts.net:47822`), tailnet-scoped code | 200 | `[]` | `... preserved Host header pairs a tailnet-scoped code` |
| 5b | Rewritten loopback Host plus `x-forwarded-for` | 403 | `[]` | `... rewritten loopback Host with x-forwarded-for ...` |
| 5c | Rewritten loopback Host plus `x-forwarded-proto: https` and `x-forwarded-host: <dns>:<port>` | 403 | `[]` | `... with x-forwarded-host and proto ...` |
| 5d | Rewritten loopback Host plus `tailscale-user-login` | 403 | `[]` | `... with tailscale-user-login ...` |
| 6 | `signOutAllDevices()` while the device save is in flight | 400, no `ptr1.` in the body | `['admission-generation']` | `... a manual sign-out during the device save refuses the exchange at admission-generation` |

## Findings

- **A real 400 with a matching code is a scope mismatch.** Scenarios 2 and 3 return 400 `{"reason":"rejected"}` with the stage `code`. The host log cannot tell a wrong code from a right code at the wrong authority. `PairingCodeManager.attempt()` treats both as one non-matching outcome.
- **A mismatch spends the code's budget (scenario 4).**
  - The first mismatch does not destroy the code. The same code still pairs from the right authority and returns 200 (4a).
  - Each mismatch increments `attempts` and adds a global failure, even though the code characters are correct. After 5 mismatches (`attemptsPerCode`) the code is destroyed. The correct code at the correct authority then returns 400 `code` (4b).
  - A second code with a few more mismatches reached `globalFailureLimit` (10 failures). The host then answered 429 `paused` to every request, including the correct authority (4c).
  - A user who retries a correct code at the wrong address can therefore burn the code and push the host into the 10-minute global pause. This is demonstrated, not inferred.
- **A rewritten Host does not reach the pairing endpoint (scenario 5).**
  - With the Tailscale serve Host preserved, a tailnet-scoped code pairs (200, no refusal).
  - With the Host rewritten to loopback plus proxy headers (`x-forwarded-for`, `x-forwarded-host`/`x-forwarded-proto`, `tailscale-user-login`), the request returns 403 and no `pair-refused` event. `route-table.ts` `classifyRequest` refuses it before the endpoint runs.
  - Each 5b-5d test also shows the code was never attempted. Posting the same code with the tailnet Host afterwards returns 200.
  - So the reported 400 is not the rewritten-Host case. That case would give 403, which is a different symptom.
- **Success is silent.** Scenarios 1, 5a and the retries after 5b-5d emit no `pair-refused` event.
- **The post-exchange stage is reachable.** Scenario 6 shows `admission-generation` end to end. It is a different symptom from the report: it needs a sign-out during the save window. Only a mismatch, a wrong code, or a destroyed or expired code accounts for a plain 400 after a "match". Of these, the scope mismatch is the one where the user sees the correct characters.

## Not reachable

- `epoch`, `code-generation`, `unavailable` and `response-destroyed` were not driven as their own stages. In scenario 6 the generation check fires first and the others sit behind it in the same ordered chain. Isolating them would need either a production hook or timing races. I did not add a flaky test for them.
- `admission-closed`, `store-failed`, `too-large` and `unsupported-media-type` are outside the realistic "code matched" scenario and were not added.
- Scenario 6 uses the existing harness pattern: a `jest.spyOn` wrapper on the private `service['devices'].createDevice` holds the save open, and the public `service.signOutAllDevices()` runs inside it. The window is deterministic (the test awaits an `entered` promise and gates on a `release` promise). It reaches a private field, as the neighbouring test at the same file already does.

## Verification

- `npx jest --config libs/backend/remote-access/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/remote-access/src/lib/remote-access-host.integration.spec.ts` -> `Tests: 36 passed, 36 total`. This includes every pre-existing test. The first run failed one new test because my count was off by one (the pause starts on the fourth extra attempt, not the fifth). I corrected the expectation, not a product behavior. The final run passes.
- `npx tsc --noEmit --project libs/backend/remote-access/tsconfig.spec.json` -> exit 0, no output.
- `npx eslint libs/backend/remote-access/src/lib/remote-access-host.integration.spec.ts` -> exit 0, no output.
- Logs: `.ptah/tmp/b2-jest.log`, `.ptah/tmp/b2-tsc.log`, `.ptah/tmp/b2-eslint.log`.
