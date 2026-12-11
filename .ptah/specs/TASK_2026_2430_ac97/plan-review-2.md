VERDICT: APPROVED

Re-review of implementation-plan.md (221 lines) against Revision 1 (plan-review.md:50-61). Scoped to F1-F8 plus wave/dependency consistency; no new file anchors introduced except two, both verified on disk.

- F1 resolved: settings table default `true` with the D8 zero-when-unknown constraint (plan:75); O-6 rewritten quoting D8 (plan:193); item 2 acceptance reworded with `burnRatePenalty=false` escape hatch (plan:99); B2 carries a default-on `score.spec.ts` case and golden-watch (plan:98,202); O-1/O-2/O-4 cite D7 (plan:188-191).
- F2 resolved: B6 split into B6a (items 7+8, deps B1), B6b (cron cap + Electron DI, deps B5+B6a), B6c (item 9, deps B7); headings, Depends-on and ordering text all updated (plan:114,138,143,148,206-208,211).
- F3 resolved: `durationMs` optional in `deriveLaneHealth` input (plan:65) and at the port (plan:96); missing = not a fast failure; B1 verify adds `lane-routing,vscode-lm-tools,platform-cli,cli-engine` typecheck (plan:201); blast-radius note consistent (plan:83).
- F4 resolved: waves W1 {B1,B7}, W2 {B2,B6a}, W3 {B3,B6c}, W4 {B4,B5}, W5 {B6b} — checked project-by-project, no wave has two batches editing the same Nx project; dependency order holds (B2 after B1, B3 after B2, B4 after B2, B5 after B3, B6b after B5+B6a, B6c after B7); wave-end union typecheck rule covers read-only dependents seeing in-flight edits (plan:212-218).
- F5 resolved: health is runtime output text only; no `agentLimits` schema field; B4 explicitly forbidden from tool descriptions/schemas and the sweep spec (plan:104,204).
- F6 resolved: `toLaneCandidate` builds facts without health (`{state:'healthy', failures:0}`); `applyLaneHealth` is the only writer of `facts.health`; `recentOutcomesForHealth` dropped (plan:95,102); integration data flow agrees (plan:170).
- F7 resolved: A1 recorded as resolved with the port kept as deliberate decoupling (plan:40); A4 points at `phase-2-libraries.ts:161` with a phase-order check for B6b (plan:43); `expected-resolvable.ts` not edited — verified its :226-263 comments do say optional ports stay out (handler-class list, smoke reads `.name`); binding pinned in `container.smoke.spec.ts` with the workspace-watcher precedent at :1489-1500, which exists (plan:117,207,220).
- F8 resolved: all five path fixes are in the text (`di/tokens.ts:16` plan:26, `VLT/mcp-core/agent-limit.state.ts` plan:162, `applyRecentLimits` :65 plan:19,102, `interfaces/workspace-provider.interface.ts:24` plan:133, `spawnGateVerdict` :61 plan:103).

New-issue scan: `mcp-contract.sweep.spec.ts` is split B6a (cron descriptions) / B6c (delivery text) in different waves — no conflict. B4's `+ lane-routing typecheck` while B5 edits lane-routing in W4 is covered by the wave-end union rule. Minor wording tension only: plan:36 still says "defaults keep today's behaviour (goldens unchanged)" — true for goldens via the D8 zero-when-unknown constraint and qualified by the golden-watch (plan:98), so not a contradiction; no change requested.

No Blocking or Serious issues remain. Plan is ready for dispatch.
