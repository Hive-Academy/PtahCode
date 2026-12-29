# Plan revision 1 report

Task: TASK_2026_2596_5000. Input: `implementation-plan-review.md` (15 findings, REVISE) and `decisions.md` (A1-A12, C1-C9).
Result: all 15 findings are resolved in the plan. No finding is rejected. Four points use another mechanism than the review names. Section 3 of this report gives the evidence.

## 1. Findings

| # | What changed | Plan section |
| - | ------------ | ------------ |
| 1 | No sweep, marker or age rule. The only ownership proof is the in-memory device, inode and path of a folder that this run created. Ptah checks it again before a deletion. After a restart it deletes nothing and shows the path | 4.7, B4 |
| 2 | No staging folder and no rename. An exclusive `mkdir` reserves the final folder, and Git clones into it. Grant holds window and parent identity. Raw address check before `new URL`. `target-changed` needs a new press. Separate quote rules for POSIX and PowerShell | 4.4, 4.6, 4.7, B3, B4 |
| 3 | `--hostname github.com` on each call. New identity and membership read directly before the write. Account changes and operations exclude each other. All organization pages. Owner, name, visibility and ID checked before the clone | 4.4, 4.5, 4.7, B3, B4 |
| 4 | No time comparison. An unknown create stays blocked across Dismiss, other starts and repeated requests. A namesake is only a candidate. `absent` needs all listed evidence. One `POST` | 4.7, B4 |
| 5 | `RpcSource` gets the window ID. Each method and push needs the main window. Remote, internal and other windows are refused. Reload attaches again as detached. Remote Electron clients get no Install and no GitHub choice. Pushes stay out of the remote hub and the recorder | 4.10, 6, 8.3, B5c, B6b, B8a, B8b |
| 6 | One revision for the full snapshot. One running slot plus retained records. `opened`, `state` and `access` are separate. Continue hidden during the check and the open question. Review on Project and Home | 5, 6, B5a, B8b, B12b |
| 7 | Pick without effect, then one host commit with compare-and-set. One generation for all switches. The leave guard waits for the short commit. Host files are in the write set | 5.1, B6c, B8b |
| 8 | Own streaming process handle with a confirmed stop. `stop-failed` for install, sign-in and operation. Separate limits for reads and sign-in. No credit after a failed exit | 4.3, 4.4, B2a |
| 9 | Manual redirects, two fixed hosts, at most 3 hops, no cookies. Private root checks. One member to stdout. Copy as backup, then one replacing rename. Use lock. Recovery at each boundary. No quarantine removal | 4.1, 4.2, B2b |
| 10 | Direct `git clone` over HTTPS with a one-process helper. No fork parent. Effective fetch and push addresses checked before contact. Launch guard and clean `PATH`, also for the PR reader. Consent needs an open question, the same login and checkout. Full helper chain with includes and Gist | 4.3, 4.7, 4.8, B3, B4, B6a |
| 11 | A long line is dropped up to its end before any cut. Filter before display, for both streams, ANSI, CR, stream end and exceptions | 4.9, B7 |
| 12 | Resume rule and Home words are two functions. The global `skippedAt` settles no step. New table rows and the downgrade check | 7, B12a |
| 13 | `requestedDrawerSettled` with `opened` and `unavailable`. One consumption, Retry and Back, focus return, no self-redirect, query change on the same route, I77 binding | 8.1, B11, B15 |
| 14 | B1 is types and ports only. All live names land in B5c. B5 and B14 are split, also B2, B6 and B8. The step type is in core. `parseOnboardingReadyArea` and `READY_SETTINGS_PROVIDERS` stay. No link to Project before B16 | 7, 8.1, 11 |
| 15 | Path limits and page limit removed. "Next" only if a later open step exists. The review checks are in named specs. B16 measures the states that design section 9 did not measure | 4.5, 4.6, 8.4, 13.2, B16 |

## 2. Handoff items and trace table

| Item | Result | Plan section |
| ---- | ------ | ------------ |
| P:46 relay denial, B1 then B16 | The old statement was wrong: a relay exists. See section 3. Moved to B5c (live names) and B16 | 2, 4.10, B5c, B16 |
| P:60 members and attestation | Coordinator artifact record in B2b, separate from the fake-only specs | 4.1, B2b |
| P:71, P:142, P:144, P:192 | Tool, quarantine and policy to B2b. Both Linux keyrings and the fallback to B3. System record: coordinator, before the release | B2b, B3, 13.4 |
| P:231 | Expiry and denial fixtures and the spike | 4.4, B3 |
| P:417 | First-folder check in the renderer (B8b) and in the host (B6c) | 5.1, B6c, B8b |
| P:590 | Downgrade check with a copy of the present reader and writer | 7, B12a |
| P:658 | Each exit in B12b, all exits together in B16 | 8.2, B12b, B16 |
| D:302-305 over D:64 | Kept | 1, 5 |
| P:21, P:774 open design check | Removed. The design passed (`decisions.md`, "Design round 2 re-check") | 1 |
| Simplifications | Sweep, time rule, limits, resolver TTL, eager export, `ManualViewStore` removed. No new library, PTY or database | 3, 8.3, 9 |
| Same singleton in phase 4, RPC and shutdown; failed capture | Accepted | 9, B5b |
| Host lists, worker text, both method maps, prefix, policy | Together in B5c | 6, B5c |
| Trace table, ten rows | Each "Add to the checks" entry has a batch and a spec | 13.2 |
| C1-C9 | Each one has a batch and a proof | 13.3 |

## 3. Different mechanism, or evidence against an earlier statement

| Point | Position and evidence |
| ----- | --------------------- |
| Relay (P:46) | The revision 0 text "no relay" was false. `apps/ptah-electron/src/ipc/ipc-bridge.ts:290-299,435` sends each push to the remote sink. `libs/backend/remote-access/src/lib/ws/remote-client-hub.ts:13-34,176` removes only `remoteAccess:` |
| F2 and A2, publication | The review allows "a proven no-replace publication primitive" or a retained staging folder. The plan uses exclusive `mkdir` of the final folder. Local test: `EEXIST` for an existing folder, `git clone -- <address> .` accepts the empty folder and refuses a full one. A staging folder is then not necessary |
| F6, tombstones | Each push and `getState` is the complete state with one revision. A dismissed record is absent from the newer state, and an older state is ignored. A tombstone adds nothing |
| F9, `ReplaceFile` | Node has no call for it, and a native module is a new dependency. The plan copies the old file as a backup, then does one replacing rename on the same volume. A sharing violation keeps the old file. The proof on Windows is open (`unproven-items.md`) |
| F9, error text | Windows gives the same error for a policy and for a file in use. Both show "blocked" |
| F10, PR reader environment | The clean environment removes `GH_TOKEN`, `GITHUB_TOKEN`, `GH_ENTERPRISE_TOKEN` and `GH_HOST`. The reader works with them today (`github-pr-status.reader.ts:627-650` uses `process.env`). The plan passes them to this reader only, and it still accepts an old `gh`. Otherwise the PR status of some users stops |
| A4, macOS | When the main window closes and a new one opens, the old window no longer exists. Records move to the new window as detached. Grants and codes do not move |
| Baseline of `host-source-registry` | Not in the write set. Its contract spec reads only names with `turn`, `recap`, `ptah-ui`, `change-set`, `host-source`, `turn-tests` or `usage` |

## 4. Batches and blockers

| Batch | Content | Blocker | After | Parallel with |
| ----- | ------- | ------- | ----- | ------------- |
| B1 | Types and ports | none | - | B6a, B6b, B6c, B7, B8a, B9 |
| B6a | PR reader option | none | - | wave 1 |
| B6b | Window identity | none | - | wave 1 |
| B6c | Host commit for activation | none | - | wave 1 |
| B7 | Installer log filter | none | - | wave 1 |
| B8a | Frontend core without new RPC names | none | - | wave 1 |
| B9 | Guide split and Install action | none | - | wave 1 |
| B2a | Process rules, resolvers | none | B1 | B10, B12a |
| B10 | Lanes Install | none | B9 | B2a, B12a |
| B12a | Onboarding base | none | B8a | B2a, B10 |
| B2b | Download and installer | none | B2a | B3, B4, B13 |
| B3 | Reads, sign-in, Git access | none | B2a | B2b, B4, B13 |
| B4 | Destination, clone, runner | none | B2a | B2b, B3, B13 |
| B13 | Connect page | none | B9, B12a | B2b, B3, B4 |
| B5a | Facade | none | B2b, B3, B4 | - |
| B5b | Composition and boot | PR 1974 | B5a, B6a, B6b | B11 |
| B11 | Settings handoff | PR 1974 | B8a | B5b |
| B5c | Live registration | PR 1974 | B5b, B6b, B6c | - |
| B8b | GitHub service, activation | PR 1974 | B5c, B6c, B8a | B14a |
| B14a | Project panels | PR 1974 | B5c, B9, B12a | B8b |
| B12b | Project logic, leave gate | PR 1974 | B8b, B12a | - |
| B14b | Project page | PR 1974 | B12b, B14a | - |
| B15 | CLI tools page, Home, link guard | PR 1974 | B10, B11, B13, B14b | - |
| B16 | Integration and visual proof | PR 1974 and PR 1985 | all | - |

UI batches B10, B11, B12a, B12b and B13-B15 are committed locally and pushed with B16, because the end-to-end specs change there.

## 5. Checks of this revision

- A script compared the write set of each "none" batch with the complete file lists of PR 1974 (417 files, head `75fdc1b540`) and PR 1985 (231 files, head `15e9438376`). Overlap: none. PR 1974 got one more file during this work, and it has no effect on the plan. The new commits on `origin/main` have no overlap.
- `gh pr view --json files` stops at 100 files. Use the paged API.
- Local tests with Git 2.53 and GNU tar, without network: `insteadOf`, `GIT_ALLOW_PROTOCOL`, clone into a reserved folder, helper text with a space and an apostrophe in the path, helper limited to github.com, one member to stdout, `mkdir` and `rename` behavior.
- Not run: jest, type check, lint, build, e2e, a real sign-in, Windows and macOS. No batch has started.

## 6. Open points

1. **Storage sentence before Sign in (C4).** The approved design does not have it. The coordinator shows it to the user before B14a. Plan section 15.
2. **Test account for the spike (A11).** Needs the user. It does not block a batch.
3. `unproven-items.md` now has 15 items, each with a batch or an acceptance step.
