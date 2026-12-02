# Status: TASK_2026_2379_60cb (session after handoff 56638b8f)

- B5c committed: 3d8c5a05e4 (review-b5c.md: APPROVE, resolution appended).
- Merged origin/main: b811083f51. Main took migration 0083 (review_queue_resteer); this branch's
  migrations renumbered to 0084_lane_outcome_route_identity and 0085_routing_bypass_events.
  Pushed b811083f51. Earlier heads (df35..82b2) never got CI because the PR was CONFLICTING.
- B6 codex lane: 5568b6ef-0b74-4970-b877-62d676d5ae23, brief b6-brief.md, deliverable b6-report.md.

## Coordinator rules (from the PR-merge program session, 2026-12-02 ~19:15Z)

1. #1615 is deferred to 2.0.1. Release freeze: do NOT merge #1615 until the coordinator announces
   that electron-v2.0.0 is tagged and published, even if green earlier.
2. Migration numbers: #1626 also claims 0084 and #1433 will renumber. The PR that merges later
   renumbers its migrations to the next free numbers above origin/main's highest at merge time
   (keep order, re-run focused migration specs). Renumber again right before merging #1615.
   Files to touch: migrations/index.ts, the two migration modules + specs, and the specs that
   apply them by version: lane-outcomes sqlite-lane-outcome.store.spec.ts,
   sqlite-routing-bypass.store.spec.ts, rpc-handlers routing-evidence-rpc.handlers.spec.ts,
   apps/ptah-electron/src/di/routing-bypass-composition.spec.ts.

## PR follow-ups to list

- Multi-root evidence reads (primary root only); Windows case-variant workspace test;
  execute_code spawn path; real SDK stream gate for task_started (decision 34 fallback in use).
- Evidence RPC quota lookup is bounded per lane (up to ~12 s on a cold lane), not overall.
- Minor findings left in review-*.md.

## CI on b811083f51 (main check: failure) and fixes

- vscode-lm-tools agent-spawn-accounts.spec: fake lacked `resumeRecord` (B4b dispatcher calls it).
  Fixed in the spec fake (uncommitted until the B6 lane ends; lint-staged would disturb the lane).
- Degradation audit: markers added in subscribe-routing-bypass.ts, routing-evidence.service.ts,
  routing-evidence-rpc.handlers.ts. review-github site is main's defect; coordinator fixes it in
  #1627 — do NOT add a marker here; merge origin/main again after #1627 lands.
- Electron container.smoke RoutingEvidenceRpcHandlers needs a CLI_DETECTION_SERVICE stub, and the
  B6 file host-routing.coordinator.ts:400 needs an audit marker: both queued to the B6 lane
  (message c67e2097); do them yourself if the lane did not.
- 20:24Z: B6 lane 5568b6ef stopped by host restart; resumed as lane 89af9787-ac36-4f1e-8bf7-b92d170e1f30
  (CLI session 01a23830-6438-7d02-adb5-143b0d5d2bb3) with the two CI items in its brief.
- #1627 merged to main (b74ca19973). After B6 is committed: merge origin/main, then push.
- Coordinator reminder: 0084_bots lands in v2; after electron-v2.0.0 is published, renumber our migrations above origin/main's highest (likely 0085/0086) before merging.
- B6 lane finished (89af9787, CLI session 01a2386e-44b9-7a93-8f80-6fa67fa59db8): focused checks green; Claude code-logic-reviewer writing review-b6.md. Then: fix findings, commit B6 + CI fixes, merge origin/main (#1627), push, watch CI.
- B6 committed a54f89662e (review-b6.md: major fixed via root-mismatch contract + test).
  Merged origin/main (#1627) as 8caf78a77d; audit passes locally; pushed. PR body updated
  (REST; `gh pr edit` fails on Projects classic deprecation). PR still draft, CI pending.
- Remaining: CI green on head -> `gh pr ready 1615` -> wait for coordinator's v2.0.0 announce ->
  merge origin/main, renumber migrations above main's highest (0084_bots lands in v2) ->
  focused migration specs -> push -> CI green -> merge with --match-head-commit -> report.
- f036be20a4 (CI fix: contract constants + tmpdir fixtures) pushed. ALL check runs green incl. main.
  PR #1615 marked ready (draft=false), mergeable=true, merge state "blocked" (review required).
  Reported to coordinator via session ptah-ptahcode-chat-be64050000dn02sc1aczu06 (old pipe stale).
- WAITING: coordinator announcement that electron-v2.0.0 is published. Then follow "Remaining".
- Coordinator requires a cross-family (codex) APPROVE on the final head before merge. Codex final review lane 3ff1aecf-40be-45cf-a39f-f4269316c81c -> review-final-codex.md (head f036be20a4).
- review-final-codex.md: REQUEST_CHANGES (2 major: pre-flight budget pointer R2-4/3.17; T2 root seeding R2-6; 1 minor alias). Fix lane 08e04950-d936-4ddf-bd1c-50837a1e09b6 -> b6-fix-report.md. Then: Claude review of fix, commit, push, CI, then codex re-review for APPROVE.
- Codex re-review review-final-codex-r2.md: APPROVE on e5c2eb7cac. Pending: CI on e5c2eb7cac, then coordinator's v2.0.0 announcement.
- CI on e5c2eb7cac: ALL green incl. main. Coordinator informed. Local unpushed: 774a3f3b31 (docs). WAITING for v2.0.0 announcement.
- v2.0.0 published (main 00c3deeeac). Merged origin/main; renumbered to 0085_lane_outcome_route_identity / 0086_routing_bypass_events after 0084_bots; relaxed 0084_bots 'latest' assertion to ordering. Focused checks green.
