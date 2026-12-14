# Round-4 review of the fix (cross-family lane, antigravity `gemini-4-neon`)

The lane reviewed commit `85379190dd` only, with the five questions of decision D-55. It changed no
file and ran one focused spec. It returned two Major and four Minor findings.

## Fixed in `ce201f4ad7`

| Severity | Finding | Fix |
| --- | --- | --- |
| Major | A real rollout containment escape was swallowed as one unreadable thread, because the per-file handler re-threw `SessionsBoundaryError` only, while `checkedPath` throws a plain error for an escaped path. | `RolloutEscapeError` is its own class, and the per-file handler re-throws it. The recovery block now covers the churn of a live rollout store only. |
| Minor | The `ENOENT` tolerance covered the day folder only. A year or month folder that vanished mid-walk still failed the whole account. | `rolloutFolders` uses the same `vanished(error)` rule. Every other failure still fails the home closed. |
| Minor | `forget(home)` could undo a launch that happened during the listing, because the loop reads a snapshot of the claims. | `forget(home, profileId)` deletes only while the entry still holds the claim the caller observed. |
| Minor | Removing an account and then deleting its folder pinned coverage to `partial` for the rest of the process, because `identifyHome` reports a vanished home as `degraded`. | `identifyHome` returns `missing` for a home that is gone. Discovery drops it with complete coverage; a launch still fails closed. |
| Minor | `identifyHome` and `refForHome` resolved the home twice, so a removal between them could admit the home under a second reference. | The loop resolves the reference and the claim in one `claimForHome` call and re-checks the claim before it pushes the root. |

## Open: one Major, deliberately deferred

**A retired named account's folder can still be imported under the ambient reference when the host's
ambient home is that folder.** `registeredNamedProfiles` filters `removed_at === null`, so after
removal no live profile claims the folder. If `CODEX_HOME`, or `~/.codex`, then resolves to it,
`CodexHomeRegistry.distinctUsageRoots` lists it as the ambient root with `profileId: null`, and
`CodexUsageRefResolver` gives it an ambient reference. The rollouts already imported under the named
reference are read again under that second reference, and replay suppression, which compares
`accountRef` by equality, cannot match them.

This is not the launched-home path that D-55 closed. It arrives through plain discovery, so the
claim comparison cannot see it.

**Reachability.** A named account whose home is the ambient home is refused at launch
(`namedAlias`, "shared with another account"), and discovery skips the ambient root while a live
profile claims it. The path therefore needs a deliberate environment change after the removal: the
user points `CODEX_HOME` at the retained folder, or makes the default home resolve to it.

**Two candidate fixes.**

1. *Tombstone attribution in `auth-providers`.* Let the registry see removed profiles, and keep a
   home that a tombstone claims in that profile's scope. The store already reserves a removed
   route (`assertNamedRouteFree` queries every row), but `ProviderAccountStore.list` filters removed
   rows, so this needs a new route lookup, a fourth identity kind and a product decision: the new
   usage of a default lane would land in a removed account's scope.
2. *One fingerprint, one ledger scope, in `CodexUsageRefResolver` (recommended).* The resolver
   already maps a route fingerprint to a ledger scope, and `codex_import_key_scope` is already
   keyed by `route_fingerprint`. Recording the reference first used for a fingerprint, and always
   returning it for that fingerprint, makes "one home, one ledger scope" an invariant of the ledger
   boundary instead of a rule each caller must keep. It needs a migration.

Fix 2 is the better shape and belongs with the admission-subsystem follow-up of issue #1733.
Neither fits in this round: both change the attribution contract that the user has to accept.
