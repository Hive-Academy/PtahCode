# Round-5 review of the fix (`PtahCode Review` on `965eedfd73`)

All four lenses ran and posted three findings. CI on this head is green: 19 checks pass and 3 skip
by design, including the `checks` job, `typecheck`, the four `test` shards, the four
`electron-e2e` shards and CodeRabbit, which reported a failed review on the head before this one.

## Fixed in the next commit

| Severity | Finding | Fix |
| --- | --- | --- |
| Major | An ambient home replacement inherited a launched-only import entry. The launch set stored the path and the nullable profile ID only, so two unclaimed directories at one path shared a claim, and discovery compared one fresh fingerprint against another, never against the fingerprint of the launch. | The entry carries the whole claim (`CodexLaunchedClaim`: profile ID and route fingerprint). Discovery compares both against the identity it reads, and again against the claim that resolves the reference. |
| Minor | The same defect, stated as the missing bind of a remembered launch root to its original home identity. | The same fix. `forget` now compares the whole claim, so a relaunch during the listing keeps its fresh entry. |

A replaced home is dropped with complete coverage, like a removed account (D-55) and a home that is
gone. No launch selected the replacement directory, and the service listing covers it on its own
when a profile claims it. Reporting it as partial would recreate the false-partial defect of D-46.

New specs in `codex-usage-roots.spec.ts`:

1. "drops an unclaimed launched home that another directory replaced, with complete coverage". The
   second cycle does not identify the home again, which proves the eviction, and no reference
   resolves.
2. "does not list an unclaimed launched home that is replaced during the listing". The identity
   holds at the check and changes before the reference resolves.

The fixture gained a `routes` map, because its stand-in fingerprint hashes the path. The map gives
one path another route identity, which is what a replacement directory does to the real fingerprint.

## Open: one Major, the deferral of D-56

The second Major, "A removed named home can be reimported under the ambient account", is the
finding this session deferred as D-56 and recorded in `impl/open-findings-round4.md`. The review
confirms the analysis and names the same evidence: `ProviderAccountStore.list` filters
`removed_at IS NULL`, so after a removal no live profile claims the folder, and discovery then
lists it as the ambient root.

It does not arrive through the launched-home path, so neither the claim comparison of D-55 nor the
identity check of D-58 can see it. The fix needs one ledger scope per route fingerprint in
`CodexUsageRefResolver`, which is a persistence-contract change with a migration, plus a product
decision about the scope of new ambient turns. The review's own guidance says the same: "Define the
intended scope for new ambient turns separately before changing the persistence contract."

Recommendation unchanged: do it with the admission-subsystem follow-up of issue #1733. Reaching the
defect needs a deliberate environment change after the removal, because a named account whose home
is the ambient home is refused at launch.
