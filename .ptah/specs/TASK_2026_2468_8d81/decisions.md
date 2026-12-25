# Decisions — TASK_2026_2468_8d81

| # | Decision | Evidence | Step |
| - | -------- | -------- | ---- |
| 1 | Type BUGFIX, depth Partial. The root cause is unknown, so the flow starts with a research phase (static trace) and a diagnostic phase before any fix. | The request names one endpoint and five re-checks. Earlier rounds already produced a 200 for a direct loopback pairing, so the happy path is intact. | 1 Evidence |
| 2 | CLI lanes `enabled`, approval mode `lane-review`. | `ptah_memory_search` for an execution preference returned no hits, so the no-preference default applies. `ptah_agent_list` shows codex with confirmed room, so a capable cross-family lane is spawnable. | 1 Evidence |
| 3 | The static trace runs on the codex lane, not a Claude subagent. | codex is the only cross-family lane with confirmed room. kimi and antigravity Claude/GPT are at their limit. An independent non-Claude reading is the purpose of the phase. | 1 Evidence |
| 4 | Batch 1 adds a host-side diagnostic BEFORE any fix attempt. | Seven paths answer the identical 400 and none records which fired (`pairing-endpoint.ts:105-141`). The independent codex trace reached the same conclusion: "No log event distinguishes A from B-G." Several earlier rounds failed to pin the cause for this reason. | 1 Evidence + 2 Peer |
| 5 | The diagnostic changes no HTTP status and no response body. The stage goes only to the host log. | An unauthenticated client must learn nothing about host admission state. The existing `host-observation` event is the precedent for a host-only diagnostic. | 1 Evidence |
| 6 | The log field is `reason`, not `stage`. | `createRemoteLog()` silently drops any key outside its allowlist (`log.ts:4-25`). `reason` is allowlisted; `stage` is not. | 1 Evidence |
| 7 | Fix the misleading "paired" display for a rejected exchange, as its own batch. | `pairing-endpoint.ts:112` calls `onExchangeRejected` for a rejected exchange, `remote-access-status.ts:181` maps it to `end('consumed')`, and the panel maps `consumed` to `end('paired')` (`remote-access-pairing-panel.component.ts:577,637`). The host therefore shows "paired" while the browser received 400. The independent codex trace found the same defect and proposed the same remedy. This is what makes the user believe the code matched, so it belongs to the reported bug. | 1 Evidence + 2 Peer |
| 8 | Real-run observation uses a dev Electron instance (ports 47821/47822), never the user's app (packaged ports 47811/47812). | `remote-access.constants.ts:1-4` separates the dev and packaged port pairs, so a dev instance cannot take the running app's port. The instruction forbids touching the running app. | 1 Evidence |

| 9 | **Root cause, proven.** `PairingCodeManager.attempt()` treats a correct code at the wrong authority scope exactly like a wrong code: stage `code`, HTTP 400 `rejected`, one attempt consumed and one global failure added. Five such tries destroy the code and ten start the ten-minute global pause. | `batch-2-stage-evidence.md`, scenarios 2, 3, 4a, 4b and 4c, all proven through the real service over a real loopback socket. | 1 Evidence |
| 10 | The scope check itself stays exactly as it is. Only its accounting and its reporting change. | Commit `d4e7763cdb` requires an exact scope match because Tailscale Serve preserves the Host header, so a tailnet peer can present a loopback Host. Relaxing it would let that peer redeem a tailnet-scoped code as a loopback device. | 1 Evidence |
| 11 | The reported 400 is NOT the rewritten Tailscale serve Host case. | `batch-2-stage-evidence.md`, scenarios 5b to 5d: a rewritten loopback Host with proxy headers answers 403 and emits no refusal event, because `classifyRequest` refuses it before the endpoint runs. | 1 Evidence |
| 12 | A scope mismatch answers 400 with a DISTINCT reason, so the pairing page can name the real problem instead of saying "wrong code". | Security disclosure decision, reserved for the user. Asked and answered: "Tell the browser the address is wrong". To reach that answer the caller must already hold the correct code, so the reply reveals nothing the caller does not have. | 3 User |

## Correction accepted from the independent trace

C short-circuits F, so `admission-generation` and `epoch` cannot both be reported; the first true
condition wins. An earlier note in `context.md` that a manual sign-out makes "C and F fire together"
is wrong and the codex trace corrected it (`root-cause-trace-codex.md`, answer 4).

| 13 | The pull request targets `feat/remote-browser-access`, not `main`. | `main` is not an ancestor of this branch, and a pull request against `main` would propose 92 commits of unrelated remote-access P1 and P2 work. The prior round's 9 commits on this branch are already merged upstream as PR #1814, and this branch is exactly 6 commits ahead of `origin/feat/remote-browser-access`. PRs #1810, #1812 and #1814 all used that base, and `.github/workflows/ci.yml` on this line was configured to run the CI gate for pull requests into it. The request said `main`, so the conflict went to the user, who chose `feat/remote-browser-access`. | 3 User |

## Named follow-up, not part of this fix

**A rejected exchange still displays as "paired".** `pairing-endpoint.ts` calls `onExchangeRejected`,
`remote-access-status.ts:181` maps it to `end('consumed')`, and the pairing panel maps `consumed` to
`end('paired')` (`remote-access-pairing-panel.component.ts:577,637`). The desktop therefore claims
the device paired while the browser received 400. The independent codex trace found the same defect.

It stays out of this task for a reason that the root cause changed. A scope mismatch is a
PRE-exchange failure, so it calls `onPairingChanged`, not `onExchangeRejected`. After the scope fix,
the misleading display only affects the rare post-exchange paths (`admission-closed`,
`admission-generation`, `unavailable`, `code-generation`, `epoch`, `response-destroyed`), each of
which needs a sign-out or a listener stop during the device save.

The fix needs a new end reason in two shared unions (`RemoteAccessStatusView.pairing.state` and the
`REMOTE_ACCESS_PAIRING_CODE_ENDED` reason), the mapping in `PairingStatus.callbacks()`, and a new
panel end state with its own copy. It changes a rendered surface, so it also needs a visual check in
both themes.

## Open runtime questions the diagnostic must answer

1. Did a desktop sign-out overlap the exchange? A `signed-out` event with reason `manual` would show it.
2. Was there exactly one completed pairing request, and did a device-paired notification accompany
   the panel transition?
3. Did the selected code scope and the browser's actual authority class agree?

## Decision 14 — neutral home segments in the committed task files

CI run 49285470815 failed the `checks` job at its first step,
`check-home-paths (privacy guard + self-test)`, with 4 hits. Every later step of that job
(di-lint, degradation-audit, role-census, validate-skill, ui-class-audit, `scripts/` tests,
`nx affected -t build`, lint, validate-deps, the eager-closure gate) was **skipped**, so the
run proves nothing about them. The `main` job only aggregates: its log reads
`checks=failure docs-build=success typecheck=success test-shard=success`.

The guard allows a home path only with a neutral segment (`ALLOWED_SEGMENTS`, which is why the
`/home/amun/...` stubs already on `main` pass). The 4 hits all carry a real account name, which
the task brief forbids.

- `batch-4-pair-page-message.md:103,117` — the two `MODIFIED` entries became repository-relative
  paths. A document should name a file that way in any checkout.
- The two `subagent-handoff-backend-developer-*.md` stubs — the account segment became `<user>`.
  The stubs say "Never edit this file", but the guard's own message ("Replace the user segment
  with `dev` or `<user>`") is the project rule that governs a committed file, and the repository
  convention is to commit these stubs. Both records are already `status: dismissed` and both live
  under the git-ignored `.ptah/subagent-handoffs/`, so no clone could follow the pointer anyway.
  Deleting the stubs would have broken the convention for no gain.

Verified locally: `node --test scripts/check-home-paths.test.mjs` 14/14 pass, and
`node scripts/check-home-paths.mjs --all` exits 0 with no hits. Because the ratchet that governs
the swallowed `catch` added to `reply()` never ran in CI, `degradation-audit:self-test` and
`degradation-audit:lint` were also run locally; both exit 0. Lint, build and validate-deps stay
unverified until the next CI run reaches them.
