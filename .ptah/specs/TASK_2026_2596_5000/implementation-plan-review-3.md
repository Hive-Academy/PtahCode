# Independent architecture review · final round (plan revision 2 + B10)

P = implementation-plan.md line, U = unproven-items.md line, D = design-spec.md line. Source paths use the short forms of P11.
Static review. No product test, build, sign-in or live GitHub operation ran. File and Git probes ran on Linux in a new /tmp folder.

Result: no open Blocking or Serious finding. Waves 1-4 can start. The Moderate items must go into the briefs of their owner batches.

## The 8 findings of round 1

| # | Result | Evidence and judgment |
| --- | --- | --- |
| 1 Foreign data | Resolved | P289-303: Git never receives the final path. It works in a private `mkdtemp` sibling. Publication reserves, then renames. Cleanup needs the full stop and the identity check. |
| 2 Create binding | Resolved | P309-328: mandatory host-issued `ownerId`, generation in lists and submit (P587, 593, 614-615), check in the response. One display gap: M2. |
| 3 Uncertainty | Resolved | P340-349: the block key is owner/name across accounts. A mismatch is never credited. A retry needs a single-use ID and an explicit Create. |
| 4 Window authority | Resolved | P399-401: ownership is immutable, destruction revokes, a successor sees only `busy`. `RpcSource` (`rpc-caller-context.ts:4-5`) can take an optional `windowId` without a break for present callers. |
| 5 Late activation | Resolved | P445-449, 465-467: inactive preparation, synchronous commit, generation and operation ID, guard waits for a terminal state. B6c includes the context manager (P1022). |
| 6 Stop failure | Resolved | P197-198: late `close` alone releases nothing. `process-tree-reaper.ts` confirms the need: it resolves right after SIGKILL. The Windows evidence needs a definition: M3. |
| 7 Git transport | Resolved | P293-299 resolve the address offline with the clone configuration and refuse a mismatch before contact. P377-378 cover generic, URL, included and reset helpers. The check after the clone is too strict: M1. |
| 8 Sequence | Resolved | P870-877: B5c and its dependents wait for both merges. B15 is additive (P1125). Guard, route, page change and deletions land together in B16 (P1133-1134). |

## Judgment on B10

**Publication: accepted.** Linux probe: a foreign file placed after the reservation gives `ENOTEMPTY` for `rename` and also for the
nonrecursive `rmdir`. The file stays.

| Failure | Probability | Effect |
| --- | --- | --- |
| Another process replaces the reservation with its own empty folder before the rename (POSIX) | Negligible, two adjacent calls | An empty foreign folder is replaced. No data |
| Empty folder appears between check and rename (Windows) | Negligible | At worst an empty folder is replaced. P301 says that the rename always fails there. I did not verify that for the libuv of Electron 44. B5b must record the result |
| Ptah stops between `mkdir` and `rename` | Very low | Empty final folder plus finished private checkout. A retry reports `target-exists`. No data loss |

**Removal of the private stage: accepted.** It is necessary, or each cancelled clone leaves a large folder. Data loss needs a user or an
application that saves a file into an unpublished folder with a random name, during the clone, before a cancel or a failure. Probability
very low. Effect: loss of that file. Git deletes such files itself on failure, so retention by Ptah would not protect them either.
A symlink in the stage was not followed by `fs.rm` (outside file kept). Junctions on Windows still need the B5b proof.

**Personal create: accepted.** A wrong result needs an account switch in a terminal between two adjacent calls, and also GitHub must accept
a foreign personal owner ID. The first is very unlikely. The second is undocumented. The mandatory ID removes the worse old case,
where the new account silently became the owner. If GitHub returns another owner, the plan gives no credit and no clone. The user
is told only if M2 is fixed.

No realistic path of B10 loses user data or writes to a wrong owner without a message, provided that M2 is applied.

## New findings

### Blocking and Serious

None.

### Moderate

- **M1 · B4, spec also in B5b · A common Git setting stops each publication.** P300 requires that the "effective fetch and push addresses"
  match after the clone. Probe with the §4.7 prefix and `url.git@github.com:.pushInsteadOf https://github.com/`: the preflight returned the
  correct HTTPS address, but `remote get-url --push --all origin` returned `git@github.com:Owner/Test.git`. With plain `insteadOf` to SSH, the
  same happens for fetch and push when the prefix is absent. Developers often use both settings. For them each finished clone would
  stay in the private folder. No data loss, but the main function fails.
  *Fix:* publication requires one raw `origin` and the effective **fetch** address under the same prefix. The push address and the
  addresses without the prefix belong only to §4.8, where a difference gives `inconclusive` (P365). Add both settings to the B4 spec.
- **M2 · B1, used by B3, B4, B5a · The returned owner has no field.** B10 and P328 promise to show the owner and name that GitHub returned.
  `GhCreateOutcome` `unconfirmed` (P909) carries only `repositoryId`, `verifiedActorId` and `contradiction`. The comment at P488 limits
  `GithubFailure.repository` to `target-changed`.
  *Fix in B1, before wave 2:* add `observed?: { owner; name; url; visibility }` to `unconfirmed`, and allow `failure.repository` for
  `create-unconfirmed`. It is one optional field in a file that does not exist yet.
- **M3 · B2a · "Positive tree termination evidence" on Windows is not defined (P197).** `killProcessTree` returns nothing and treats exit code
  128 (process already gone) as success. A literal reading gives `unconfirmed` for each cancel, and `stop-failed` then blocks work
  until a restart. The same question exists for a clone that ends by itself with an error, without a stop request.
  *Fix:* on Windows, `close` (process ended and stdio drained) plus a tree kill without a reported error is `confirmed`. For a normal end
  use `close`, and on POSIX also ESRCH for the group. Test exit code 128, a normal failure, and a kill error that keeps `stop-failed`.
- **M4 · B4 · The published folder keeps mode 0700.** Probe with umask 0002: a normal folder has 0775, the published checkout has 0700.
  Other users, services and some container mounts cannot read the project. On Windows, Node cannot make the "equivalent restricted ACL"
  of P290, and a restricted ACL would also stay on the published folder.
  *Fix:* on POSIX set `0777 & ~umask` immediately before the rename. On Windows use the inherited ACL of the parent, and remove that ACL claim.
- **M5 · B4, proof in B5b · No retry for a locked folder on Windows.** Virus scanners and indexers often hold files of a new checkout
  for a short time, and a folder rename then fails. P301 renames once. The user gets a finished checkout under a random name.
  *Fix:* use the rule of P143: retry for a short, bounded time on `EPERM`, `EACCES` or `EBUSY`. Before each try, check that the final path is
  absent. Close Ptah's own handles in the stage first.

### Minor

- **N1 · B1.** P913 lists `GhProcessPort`, `GhRequestPort`, `OperationRecord` and other types only by name. The coordinator must review and freeze
  the B1 file before wave 2, because B2a, B2b, B3 and B4 build on it in parallel.
- **N2 · B4.** Use a short, visible stage name, for example `.ptah-clone-<random>`. A user can then recognize a leftover, and Windows
  path length stays close to the final path.
- **N3 · B4.** If the reservation cannot be removed after a failed rename, name both paths in the result.
- **N4 · B5b.** Add to the CI spec: removal of a stage that contains a junction, and a rename onto an existing empty folder with Electron's Node.

## Leftovers that contradict B10 (coordinator, before the B3 and B4 briefs)

| Place | Text | Correction |
| --- | --- | --- |
| U21 | "Block personal dispatch until proven", "B3 release gate" | Personal create is allowed. The spike records the behavior and does not block |
| P16 | Lists only B1-B9 | Add B10 |
| P344 | Requires "same-request actor evidence" for `created` | For an organization no such field exists (P326). Use the actor read after the response (P324) |
| P1249 | "same-response verification" for all creates | True for a personal owner only |
| P961 | "Foreign file addition during cancel and failure" next to "Refusal retains the path" | A file in the stage goes with the stage. A file in the reserved final folder stays. State both results |
| P1244 | "Retain on detected changes" | Retain on a changed identity. Ptah does not compare the content of an incomplete stage |
| P1183 | Scenario "cancel with a kept folder" | A normal cancel now keeps nothing. Force a failed stop or a failed removal for D272. Add the normal case |
| P303, P90 | "Never remove ... the final path", "reserve and rename" | Name the exceptions: `rmdir` of the own empty reservation (P301), and no reservation on Windows |

The older revision report also describes the blocked personal create and the exclusive native move. It is history and needs no edit.

## Batch check, waves 1-4

- Read-only `gh api --paginate`: PR 1974 is open at `75fdc1b540` with 417 files. PR 1985 is open at `15e9438376` with 231 files. Both heads and counts
  equal P1147.
- No write path of the 14 batches is in either list. The nearest hits are `provider-setup-wizard.component.spec.ts` (1974, B9 only reads it)
  and `workspace-header.component.ts` (1985, B16). Every existing file that these batches change is present in the worktree.

| Wave | Disjoint | Green on its own | Condition |
| --- | --- | --- | --- |
| 1: B1, B6a, B6b, B7, B8a | Yes | Yes. B1 is not exported, B6a is optional, B6b adds an optional field, B8a adds only | M2 and N1 in B1 |
| 2: B2a, B9, B12a | Yes: host, chat, onboarding | Yes. Old exports and routes stay | M3 in B2a |
| 3: B2b, B3, B4, B10, B13 | Yes. The host three write different files in one folder. B10 is chat, B13 is onboarding | Yes, with B1 ports and fakes. Only `provider-panel.component.ts` imports the modal that B13 deletes, and B13 changes it | M1, M4, M5 in B4 |
| 4: B5a | Alone | Yes. Its index is not exported until B5b | None |

B2b, B3 and B4 share one TypeScript project. A half-written sibling can make TSC fail there. Run their checks one at a time when the lanes
have stopped writing (P879).

## Simplifications without loss of a requirement

1. **B4, P301.** Remove the runtime state "a system without this proof". CI proves the three systems before the merge. If a system fails, change that
   branch of the code. An error from `rename` already gives the retained path.
2. **B4, P290.** Directory handles for parent and stage add Windows locking problems. Node has no operations relative to a folder handle, so they
   do not close the race. `lstat` with device and inode before use, publication and removal gives the same check.
3. **B4, P299.** Do not watch for configuration changes during the clone. One preflight with the same prefix is enough. The plan already accepts
   the remaining interval.
4. **B2b, P142-147.** One recovery function for boot, install and resolver: verify the live file, else restore a verified backup, else block. The
   pending marker, not a separate state for each failure, selects it.
5. **B1/B4, P340.** The block needs one record for each owner/name with its attempts. No second record store beside `OperationRecord` is necessary.

Reviewed-Run: c70e8897-2b50-45b5-9af8-8557062f6148
Verdict: APPROVED
