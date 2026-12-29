# Independent architecture re-review · round 1

P refers to implementation-plan.md revision 1, T to task-description.md and A/C to decisions.md. Source paths use P11. The approved scope and design stand.

## Prior findings

| Finding | Result | Evidence and judgment |
| --- | --- | --- |
| F1 Cleanup | Open | P290,313–318 remove sweeps and preserve restart leftovers. The outer inode proves nothing about the contents of .git. Git also cleans up independently. See 1. |
| F2 Publication | Open | P270–292 correctly check raw syntax, preview and collisions. Exclusive mkdir prevents replacement at creation. The later pathname lookup and Git launch do not preserve that guarantee. See 1. |
| F3 Host and account | Open | P214–219,252–264,324–333 pin github.com and paginate. P240 promises a generation absent from P569–580,597–598. Separate identity and write processes can select different accounts. See 2. |
| F4 Uncertain create | Open | P328–353 remove timestamp attribution and automatic retry. P342 keys uncertainty by login too, and P348 can promote a rejected visibility. See 3. |
| F5 Window authority | Open | P395–400,613–615,978 address desktop provenance and relay denial, including the actual sink at EL/ipc/ipc-bridge.ts:290–303 and nested batches at RA/ws/remote-client-hub.ts:13–34. P398 violates A4. See 4. |
| F6 Retention and ordering | Resolved | P414–424,542–567,951,1027,1072 retain A across B, separate access from opening and gate Continue. Full replacement by increasing revision makes tombstones unnecessary. See the delivery detail below. |
| F7 Activation | Open | P439–464 remove premature registration but a timeout can still precede the host commit. See 5. |
| F8 Stop confirmation | Open | P190–199,232–238 fix streaming, deadlines and login credit. P197 allows close alone to undo P196. See 6. |
| F9 Installer | Resolved | P134–151,171,910,961 specify manual redirects, bounded verified extraction and recovery. Copy, flush and one same-volume replacing rename preserve the live path on rename failure. Platform proof remains under C9. See B2b below. |
| F10 Git transport and consent | Open | P301–308 avoid fork fetches and scope the helper to one invocation. P363 validates effective URLs only after clone. P375–377 omit a common helper scope. See 7. |
| F11 Redaction | Resolved | P386–391,1010 replace the premature suffix cut in CAR/cli-setup/cli-install-runner.ts:450–464 with per-stream discard through the terminator and filtering before display. |
| F12 Legacy progress | Resolved | P644–690,1062 separate Home wording from resume, including the mixed skippedAt case. Consistent with ONB/ready/ready-strip-state.ts:15–19 and first-run/onboarding-flag.service.ts:23–32. |
| F13 Settings | Resolved | P705–722,1051–1054,1103–1112 cover acknowledgments, retry, return, query changes, providers and Codex binding. SET/providers/providers-settings.component.ts:1577–1586 currently acknowledges only Gemini. |
| F14 Green batches | Open | P868–892,963–978,1016,1104 fix inert types, atomic registration, barrel compatibility and page providers. CORE/routing/index.ts:34 and ONB/onboarding.routes.ts:57 confirm the dependencies. The proposed sequence still breaks C1 and leaves a live route gap. See 8. |
| F15 Limits and parity | Resolved | P262,276,765,1062,1117–1119,1169–1183 remove artificial limits, condition Next and assign parity, keyboard and measured visual checks. |

## Remaining and new findings, in severity order

1. **Blocking · B4 · Foreign data can be deleted.** P1220 is false. During a slow clone into the visible final folder, another application can save a file there. Failure or a signal can delete that file before Ptah runs P313. Git 2.53 [registers cleanup and keeps only the top directory](https://github.com/git/git/blob/v2.53.0/builtin/clone.c#L1035-L1047), [recursively cleans the worktree](https://github.com/git/git/blob/v2.53.0/builtin/clone.c#L366-L395) and [unlinks entries](https://github.com/git/git/blob/v2.53.0/dir.c#L3197-L3241). Separately, a replacement between P288 and P289 becomes the recorded identity, and P315 can remove unrelated .git contents even if the outer identity never changes.
   Use isolated private staging bound to the verified parent and publish with a proven no-replace operation. Follow A2 on unsupported systems. Retain changed or ambiguous trees and report their paths. Test a concurrent file addition, a replaced child and a changed .git on cancellation and failure (C5, T109–111).

2. **Blocking · B1/B3/B4/B5a · A personal POST still follows mutable CLI state.** P327 reads identity in one process and calls user/repos in another. An external account change in between creates under the new account before P333 detects it. The busy rule covers only Ptah actions. An A→B→A sequence also passes the login-only draft contract.
   Bind dispatch to a verified account through a supported account-bound CLI context, or fail closed when that binding cannot be guaranteed. Keep credentials with gh. Carry a host generation or opaque confirmation through owner reads and submission, invalidate on change, and recheck organization authority at dispatch. Test drift after the last identity read and stale confirmation after switching back.

3. **Serious · B1/B3/B4 · Uncertainty can be bypassed or cleared incorrectly.** Two logins can create in the same organization. P342 lets the second retry an unresolved org/name under a different key. P333 retains an ID for a visibility mismatch, then P348 accepts that same ID and name without checking visibility. P350 also treats elapsed time and two negative reads as proof a timed-out server write finished. P881 carries no response headers for those 404s.
   Block by canonical owner/name across accounts and retain the original actor, visibility and ID independently of dismissal. Require matching identity, ID, owner, name and visibility before credit or clone-only recovery. Preserve unresolved status when completion or access is uncertain. Keep explicit candidate review. Test both accounts, mismatched visibility and a delayed completion after the negative reads.

4. **Serious · B5a/B5c/B6b · New macOS window inherits consent authority.** EL/main.ts:494–505 creates a new BrowserWindow. The absence of an old live window proves no continuity of its sender ID. P398 transfers records, and P373,396,605 then permit the successor to answer an earlier question. A4 permits reattachment only on same-window reload.
   Keep ownership immutable for existing records. Invalidate grants and codes on destruction, isolate outstanding work and refuse successor reads, pushes and actions on it. Allow a fresh explicit checkout review under the new owner. Test destruction separately from reload, including queued pushes.

5. **Serious · B6c/B8b/B12b · Late switch after leaving.** CORE/services/claude-rpc.service.ts:189–202 drops the pending callback on timeout. RH/handlers/workspace-rpc.handlers.ts:381–392 awaits the context switch. libs/backend/vscode-core/src/services/workspace-context-manager.ts:126–141 waits for readiness and activates storage itself. P462 can therefore read the old folder, release P463 and then see the host activate the new folder. A path comparison cannot detect a switch away and back.
   Separate preparation from synchronous activation in the context manager and include it in the write set. Carry a host-checked generation and operation ID through commit. On timeout, await terminal status or acknowledged invalidation before releasing the guard. Test delayed readiness past timeout and an intervening switch away and back.

6. **Serious · B2a/B4/B5a · Late close can release unsafe cleanup.** P197 permits retry and deletion after the parent closes even when the tree kill failed or a descendant survives. platform-core/src/utils/process-tree-reaper.ts:121–124,153–170 reports errors separately and can finish immediately after signaling. Make every transition out of stop-failed require P196 in full. Keep the block and retained path if confirmation remains unavailable. Test late close with a surviving writer.

7. **Serious · B3/B4 · Clone can contact another HTTPS host before validation.** P303 relies on a longer rewrite winning. A read-only local Git check with two equal-length rules for the full URL, the existing mirror first and P303 second, returned the mirror from `ls-remote --get-url`. HTTPS alone allows that result. P308 checks stored text too late. Also, a generic credential.helper applies to GitHub even when neither URL-specific section exists. P376 would allow setup-git to reset that effective chain despite T81.
   Resolve the effective address offline under the exact clone configuration and reject any mismatch before contact. Keep the direct clone and process-only helper. Include generic, matching URL, included and reset entries for both hosts in consent checks. Refuse foreign or ambiguous chains. Test equal-length rewrites and a generic-only helper.

8. **Serious · B5c/B15/B16 · Release sequence breaks a binding gate and existing links.** P979 explicitly schedules shared PR 1985 files before that merge despite C1. P1103–1106 remove the Providers destination while its replacement guard is wired only at P1112. ONB/ready/ready-settings-step.page.ts:304 currently consumes the query. An intermediate build silently lands old Providers links on CLI tools.
   Gate the entire atomic B5c and its dependents on both merges. Keep B15 additive and move the live settings-page cutover and dependent deletions into B16 with guard registration. Test old links on both sides of the cutover.

## Batch check and smaller fixes

- Read-only `gh pr view <n> --json files` returned 100 entries each. Paginated files and changedFiles agree at 417 for 1974 (75fdc1b540) and 231 for 1985 (15e9438376). All 15 “none” write sets in waves 1–4 are clear. B9 reads an unchanged wizard spec touched by 1974. The three premature B5c writes are SH/rpc.types.ts, RA/policy/remote-capability-registry.ts and RA/policy/remote-rpc-gate.spec.ts. Recount after both merges.
- Parallel write sets in P849–859 are disjoint as listed. Independent green status is **not established** for the reasons above. This is a static plan review. No build, tests, sign-in or live operation ran.
- **Moderate · B8a/B9/B10.** B9 requires remote hiding in the same wave as the fix to CORE/services/cli-setup.service.ts:128–129. The guide consumes that flag at SET/providers/cli-setup/cli-setup-guide.component.ts:237. Put B8a before B9 and test missing cliSetup as well as remote Electron. Reuse one availability check.
- **Moderate · B6a/B5b.** Reader-only environment compatibility is reasonable given libs/backend/vscode-core/src/services/git/github-pr-status.reader.ts:632–646. Keep the four P985 variables confined to that child, out of setup and diagnostics. Return a releasable resolver lease or wrap execution so P171 covers actual process close, including timeout. The bare lookup result cannot signal completion.
- **Moderate · B2b.** At P141–146 validate live and backup file ownership and link status, create the backup exclusively, and handle failed first-install probe with no backup and failed restoration explicitly. Preserve the last good backup and block use of a rejected executable until recovery. Keep C9 fallback pending OS proof.
- **Moderate · B5a/B8b.** P414,525,589 allow a code-free read to arrive before the same-revision waiting push. Separate transient delivery by current attempt ID, clear on departure and reject stale attempts. Test both orders without adding a second persistent store.
- **Minor · B16.** P1207 should explicitly use a no-hook dry run and compare refs per P367–369 and N14. Keep the C4 advance warning, A11 authorized spike and C8 independent final review.
- **Simplification · B1/B5c.** Keep the inert shared type file and private operation records. Derive transport unions once where possible and exhaustively map private records at registration. No sweep, timestamp inference, database, extra disclosure store or tombstone stream is needed.

Reviewed-Run: e39d64df-74db-4a20-a9ad-1247dcd9c08b
Verdict: REVISE
