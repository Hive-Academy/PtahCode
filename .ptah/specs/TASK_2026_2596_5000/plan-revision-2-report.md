# Revision 2 report · TASK_2026_2596_5000

The plan now incorporates all eight findings and the smaller review items. Product implementation and platform acceptance are separate gates. Only the three planning documents changed in this work.

| Review item | Change | Plan and owners |
| --- | --- | --- |
| 1 · foreign data | Private random sibling, parent and stage identity, empty-only cleanup after full stop. Exclusive publish or retain. Git itself can delete injected scratch files | §§4.3, 4.7, 14 · B2a, B4, B5b |
| 2 · create binding | Carry host generation and owner choice through preview and submit. Mandatory node ID, same-request actor evidence, personal proof gate before dispatch | §§4.4–4.7, 6, 8.3 · B1, B3, B4, B5a, B12b |
| 3 · uncertainty | Cross-account owner/name block, per-attempt evidence, strict visibility, candidate review and one explicit retry permission after a negative check. No absence verdict or replay | §§4.7, 6 · B1, B3, B4, B5a |
| 4 · window authority | Same-window reload only. Revoke on destruction, filter queued deliveries, hide orphan results and retain busy and uncertainty fences | §§4.10, 5–6 · B5a, B5b, B5c, B6b |
| 5 · late activation | Inactive preparation and synchronous context-manager commit. Check host generation and operation ID. Guard waits for terminal status or invalidation acknowledgment | §§5.1, 8.2 · B6c, B8b, B12b |
| 6 · stop failure | Late close alone never permits retry or cleanup. Test surviving writer and reaper failures | §§4.3, 4.7, 14 · B2a, B4, B5a |
| 7 · Git transport | Exact offline URL check before clone. Generic, URL-specific, included and reset helpers evaluated for both hosts. Manual path on ambiguity | §§4.7–4.8 · B3, B4 |
| 8 · sequence | Both merges before registration and all dependents. Additive B15, atomic B16 guard, page switch and deletions. Exercise links before and after | §§8.1, 11–12 · B5c, B15, B16 |
| Moderate · Install | One local availability check and read-only capability probe. B8a precedes B9. Test remote Electron and missing cliSetup | §§8.3–8.4, 11 · B8a, B9, B10 |
| Moderate · reader | Four compatibility variables only in reader child. Release lease on actual close or confirmed non-start | §§4.2–4.3, 11 · B2a, B6a, B5b |
| Moderate · backup | Verify ownership and links, exclusive backup, failed first-install and restoration paths. Keep good backup and reject unsafe live file | §§4.1–4.2 · B2b, B5b |
| Moderate · transient code | Attempt-bound prompt independent of revision ordering. Clear on departure and test both arrival orders | §§4.4, 6 · B5a, B8b |
| Minor · push | No-hook dry run with remote refs compared. Preserve advance storage warning, authorized spike and independent final review | §§11, 13.3–13.4 · B16 |
| Simplification | Inert shared types, derived unions, private records and exhaustive projection during registration | §§6, 11 · B1, B5c |

## Evidence and limits

Fresh /tmp folders on Linux. Node 26.15.0, Git 2.53.0. No network write or account use.

| Probe | Result |
| --- | --- |
| fs.rename populated directory | Absent succeeded. Empty succeeded **and replaced its inode**. Non-empty ENOTEMPTY. File and symlink ENOTDIR. Each refusal preserved source and target |
| Exclusive Linux move | Built-in experimental node:ffi and libc renameat2 with NOREPLACE and parent fd succeeded only for absent. Other four kept destination identity and staging. GNU mv 9.7 fell back to renameat on injected ENOSYS |
| Exact Git prefix in §4.7 | ls-remote --get-url returned canonical address for baseline and shorter mirror, then https://tie.invalid/ for earlier equal-length rule. Reject before clone |
| Move completed clone | Local bare file origin, clean status, expected new top level, origin and file bytes intact, full fsck and fetch succeeded, matching HEAD before and after relocation |

B1's ordinary rename would violate T5 I1 for a racing empty folder. A2 therefore requires an exclusive primitive or retained staging. Standalone Node proof does not establish packaged Electron, Windows or macOS support.

[GitHub inputs](https://docs.github.com/en/graphql/reference/repos#createrepositoryinput) document optional ownerId and description, required name and visibility. [Payload](https://docs.github.com/en/graphql/reference/repos#createrepository) exposes clientMutationId and repository. No direct actor field. [User.isViewer](https://docs.github.com/en/graphql/reference/users#user) can verify a selected user after dispatch. Organization lookup through assignableUsers may lack evidence and must then remain unconfirmed.

[Creation guidance](https://docs.github.com/en/repositories/creating-and-managing-repositories/creating-a-new-repository) covers one's own account and permitted organizations. It does not prove GraphQL rejects a foreign personal ID without side effects. Block personal writes before dispatch pending the §4.7 proof. No implicit-owner fallback or token access.

## Batch gates

| Wave | Blocker | Parallel batches | Dependencies by batch |
| --- | --- | --- | --- |
| 1 | none | B1, B6a, B6b, B7, B8a | Independent |
| 2 | none | B2a, B9, B12a | B2a ← B1. B9 and B12a ← B8a |
| 3 | none | B2b, B3, B4, B10, B13 | Host three ← B2a. B10 ← B9. B13 ← B9 and B12a |
| 4 | none | B5a | B2b, B3, B4 |
| 5 | PR 1974 | B5b, B11 | B5b ← B5a, B6a, B6b. B11 ← B8a |
| 6 | PR 1974 and PR 1985 | B6c | B6b |
| 7 | PR 1974 and PR 1985 | B5c | B5b, B6b, B6c |
| 8 | PR 1974 and PR 1985 | B8b, B14a | B8b ← B5c, B6c, B8a. B14a ← B5c, B9, B12a |
| 9 | PR 1974 and PR 1985 | B12b | B8b, B12a |
| 10 | PR 1974 and PR 1985 | B14b | B12b, B14a |
| 11 | PR 1974 and PR 1985 | B15 | B10, B11, B13, B14b |
| 12 | PR 1974 and PR 1985 | B16 alone | All |

The review verified 417 and 231 paginated paths at 75fdc1b540 and 15e9438376. The 14 early write sets are a subset of the cleared sets. B6c now touches the context manager and waits for both merges. Recheck heads and recount HOST_ONLY on the merged base. The wizard spec remains read-only.

Static sequencing and contract checks only. Each implementation batch must pass its own focused checks. No product tests, build, account spike or live creation ran. See unproven-items.md for remaining evidence.
