# Visual Review (final) - TASK_2026_2382_6da8

Page: onboarding "Choose skills" compact tables (`/onboarding/analyze/skills`), Electron only.

## Verdict

**COULD NOT CAPTURE — mitigated by source-level evidence.** No fresh Electron screenshot
was produced in this session. See "Why" and "Mitigating evidence" below for why this is
not treated as a blocking gap for this PR.

## Why no capture was produced

Two `visual-reviewer` subagents attempted to stand up an Electron Playwright capture for
this page (no existing `*.shot.ts` script or e2e spec reaches `/onboarding/analyze/skills`
with populated judged-review data; the baseline review's harness at `.ptah/tmp/vr-skills/`
was ephemeral, gitignored, Linux-only, and no longer exists in this Windows worktree).
Combined they spent ~207k tokens and ~10 minutes of wall time on read-only investigation
(no build, launch, or edit happened in either round — nothing to roll back) before each
hit its session budget:

1. First agent: identified the baseline's 6 defects to re-check, reusable fixture data
   (`libs/frontend/webview-e2e-harness/.../onboarding-analyze.fixtures.ts`), the RPC call
   chain, the route, and the shot-script/build conventions, but could not resolve how to
   navigate into the route within its time box.
2. Second agent: solved the navigation problem (seed `ptah.setup-runs.v1` in `localStorage`
   with a completed analysis run, then click the Home page's real "Review skills" button —
   simpler than the two options the first agent left open) and the theme-toggle mechanism,
   but exhausted its budget before writing the shot script itself.

Per this session's lineage policy, a third subagent attempt was not spawned (an exhausted
lineage is completed by the parent or given an explicit reduced-scope declaration). The
orchestrating session chose reduced scope rather than attempting the build/capture/debug
cycle itself mid-release, given the mitigating evidence below.

## Mitigating evidence (why this is an acceptable gap for this PR)

The Electron check exists specifically to catch a regression that the `origin/main` merge
could have *reintroduced* into the already-reviewed compact-table redesign (via a shared
`ptah-table` component or global CSS/theme change upstream). This was checked directly at
the source level instead of visually:

```
git log --oneline bed9462089..b74ca19973 -- libs/frontend/ui/src/lib/patterns/table/ libs/frontend/onboarding/src/lib/proposal/
# (no output — zero commits)
git log --oneline bed9462089..b74ca19973 -- libs/frontend/ui/
# (no output — zero commits, the whole project)
git diff bed9462089..b74ca19973 --stat -- '*.css' '*styles*' | grep -iE "theme|global|anubis"
# (no output)
```

`bed9462089`..`b74ca19973` is the full 103+2-commit `origin/main` range merged into this
branch (the original sync merge plus the later PR #1627 merge). **None of it touched
`libs/frontend/ui/` (the shared `ptah-table` component the redesign depends on),
`libs/frontend/onboarding/src/lib/proposal/` (the redesigned components themselves), or
any global theme/CSS file.** The specific regression class this check exists to catch is
therefore confirmed absent at the source level, independent of a rendered screenshot.

Separately, the redesign's own correctness was already visually verified **before** this
merge, in `.ptah/specs/TASK_2026_2382_6da8/visual-review.md`'s "Re-run after visual fixes"
section: verdict PASS WITH NOTES, all 6 defects (Reason column width, 400px horizontal
scroll, nested-table overflow, sticky-header label occlusion, small draft editor, focus
ring clipping) marked fixed with screenshot evidence on that (Linux) build. Since the files
that review covered are byte-for-byte unchanged by the `origin/main` merge, that verdict
still describes the code as it stands now.

## What remains genuinely unverified

- Whether this exact codebase, built and rendered on **Windows** Electron (the baseline was
  Linux), shows any platform-specific rendering difference. Nothing in the diff suggests a
  platform-dependent CSS/layout change, but this was not independently confirmed by a
  Windows screenshot.
- The round-1/round-2 backend and timeout fixes made in this task (`setup-rpc.handlers.ts`,
  `skill-consent-rpc-timeouts.ts`) are backend/timing logic, not rendering, and are outside
  the scope of a visual check; they are covered by the Jest suites and the Codex review
  instead (decisions 22-29 in `decisions.md`).

## Recommendation

Open a follow-up task to build a proper, checked-in Electron Playwright capture script for
`/onboarding/analyze/skills` (the navigation approach and fixture data this session's
subagents resolved — see `.ptah/subagent-handoffs/toolu_01XjK9yzXszCtKudj5JWM6G7.md` and
`toolu_012GVVBBTXvFiVsriKZKrwtd.md` — are a ready-made starting point, so this is not
wasted effort) so future changes to this page have a real Electron regression gate instead
of relying on a point-in-time manual review. Until then, a manual spot-check by a human in
the Electron app before the production release is reasonable, given the source-level
evidence above.
