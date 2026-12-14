# Findings after the CI-green push (head `d314326548`) — FIXED in `85379190dd`

> **Resolution (child session 2026-12-14).** All three findings are fixed. Neither candidate below
> was taken as written: Option A was rejected because the Electron lane composes its own
> environment, so the host's ambient home is not a safe comparison for a lane home. The claim of the
> launch is compared instead, and a changed claim evicts the entry. Decision D-55 records the
> mechanism, the rejected option and the evidence. The analysis below is kept as written for the
> record.


PtahCode Review ran all four lenses on `d314326548` and posted three findings. CI itself is
green. These are NOT yet fixed. The threads are open on pull request 1769.

| Severity | Thread | Path |
| --- | --- | --- |
| Major | `PRRT_kwDOPngTds7DoNpZ` | `apps/ptah-electron/src/di/codex-usage-roots.ts:102` |
| Major | `PRRT_kwDOPngTds7DoNpf` | `apps/ptah-electron/src/di/codex-usage-roots.ts:92` |
| Minor | `PRRT_kwDOPngTds7DoNpm` | `libs/backend/usage-analytics/src/lib/sources/codex.source.ts:178` |

## The two Major findings are one defect

Both describe the same cause from two lines. **A removed named Codex account keeps being
imported, now under the ambient reference.**

### Mechanism, verified in the code

1. `electronCodexUsageRef` (`codex-usage-roots.ts:63`) adds every launched home to
   `ElectronCodexLaunchedHomes`.
2. That set is **append-only**. `codex-usage-roots.ts:26-38` has `add` and `list` and no
   eviction. Only a process restart clears it.
3. The user removes the named Codex account. By recorded user decision U-5, removal **keeps the
   account folder**, so the directory and its rollouts still exist on disk.
4. `electronCodexUsageRoots` (`codex-usage-roots.ts:91-98`) still iterates that retained path and
   calls `registry.identifyHome(home)`.
5. `CodexHomeRegistry.identifyHome` (`codex-home-registry.ts:108-124`) matches the path against
   `usageProfiles()`. The profile is gone, so no match, and **line 120 returns
   `{ kind: 'ambient', canonicalPath, routeFingerprint }`**. It returns `ambient` for ANY home
   that no stored profile claims, whether or not it is the host's real ambient home.
6. Discovery no longer lists the removed home, so `knownHomes` and `knownRoutes` do not contain
   it, and the loop admits it as an import root with the **ambient** account reference.

### Why it matters

The removed account's rollouts were previously stored under its NAMED reference. They are now
re-read under the ambient reference. Replay suppression matches `accountRef` by equality only, so
the named checkpoint cannot match the reclassified rollout. The same thread can be counted twice,
and new replay rows land in the ambient scope. This is the defect class the whole change set
exists to close: one home, two account references.

Note that `identifyHome` returning `ambient` is CORRECT for the launch side. Launching a home
that nothing claims should take the legacy ambient claim. The defect is that Electron's DISCOVERY
side keeps feeding a stale path into that classifier.

### Two candidate fixes; the next session should choose and record it

**Option A, discovery-side guard. Smaller, self-contained, no new plumbing.** In
`electronCodexUsageRoots`, admit a launched home only when `identity.kind === 'named'`, or when
`kind === 'ambient'` AND the home resolves to the host's real ambient home (`CODEX_HOME`, else
`~/.codex`). A path that no profile claims and that is not the ambient home is exactly a removed
named home, so skip it. This also makes the Discoverability rule match its own documented intent
in design note 2.3: it exists for "a signed-in DEFAULT lane that discovery did not list".
Open sub-decision: whether skipping such a home should mark coverage partial. The recommendation
is **no**, because the user removed that account deliberately, so its history is out of scope and
reporting partial would be the false-partial defect of D-46 in a new place.

**Option B, eviction.** Prune the launched-home set when an account is removed. More correct in
principle, because the set stops being stale at the source, but it needs a removal hook from the
account-removal flow into the Electron container, which is new cross-boundary plumbing.

Option A is recommended for this pull request. Option B is the better long-term shape and could
join the admission-subsystem follow-up on issue #1733.

## The Minor finding

`codex.source.ts` around line 178: the `checkedPath` call runs OUTSIDE the per-file recovery
block. If a rollout file disappears between directory enumeration and the read, `realpath`
rejects and the outer per-account handler discards the whole account's result, including model
evidence already collected from other readable threads. One rollout deletion therefore leaves
other threads of the same account unvalued for that request. The fix is to move the path check
inside the per-file try, or to catch per file, so one missing file drops one file.

## What is already done and must not be redone

- All ten batches F1 to F10 are implemented, verified and pushed.
- The seven original review threads are answered and resolved.
- CI on `d314326548` is green: 18 checks pass, 4 skipped by design.
- All nine `checks` gates were run locally in CI form, each exit 0, except
  `nx affected -t build`, which was deliberately not run. See D-53.
- The visual check passed with no visual defect. See D-51.
