# Capability seed refresh

Run `node scripts/refresh-capability-seed.mjs` from the worktree. It compiles
`manifest.json` into the TypeScript asset used by lane-routing. The script
uses local files and takes its dates from the manifest. It validates the full
candidate before replacing the generated file atomically. It also accepts a
manifest path and output path for fixture runs.

The checked-in manifest maps the legacy Terminal-Bench 4.1 labels maintained
on 2026-11-29. No licensed pinned board snapshot was available in this
worktree. The historical labels map to 80 (strong), 65 (good), and 35 (weak).
The legacy board is attributed with `NOASSERTION`. Its dates and measured
efforts are retained, so the router can distinguish a measured max from a
lower-effort estimate. This legacy mapping adds no board data.

## Refresh with reviewed snapshots

1. Review the publisher's terms for the proposed revision. Record the license
   ID, evidence URL, and the permission and scope that cover derived priors
   with attribution. Recheck these when the board revision changes.
2. Obtain a publisher-provided export separately, using a permitted method.
   Keep the approved raw export outside version control when redistribution is
   restricted. Prepare a local JSON file with an array of
   `{"id":"stable-publisher-row-id","model":"publisher-model-id","effort":"high","metric":72.5}`
   rows. Preserve stable row identities, the cohort's complete population and
   a reproducible record of the conversion. Hash the exact input bytes with
   `sha256sum`. Review Terminal-Bench, SWE-bench Verified, LiveCodeBench or a
   cleared review or reasoning board using the same criteria. Skip mirrors and
   boards with unresolved rights, identities, effort or cohort comparability.
3. Pin the following fields in a `schemaVersion: 1`, `mode: "derived"`
   manifest with a `generatedAt` date and a `boards` array.

   | Field | What to record |
   | --- | --- |
   | `board`, `revision`, `reference` | Unique publisher board ID, pinned revision, and HTTPS attribution |
   | `path`, `sha256` | Path relative to the manifest directory and lowercase SHA-256 of the JSON snapshot |
   | `asOf`, `fetchedAt` | Publication and retrieval dates in YYYY-MM-DD |
   | `metric`, `direction`, `cohort` | Metric name, `higher` or `lower`, and an auditable definition of comparable rows |
   | `license` | `id`, HTTPS `reference` and written `evidence` for the permitted distribution |
   | `taskKind`, `taskEvidence` | One of `plan`, `implement`, `review`, `research`, `tests`, `docs`, with rationale |
   | `models` | Publisher model IDs mapped explicitly to the versioned canonical IDs in `matrix/model-registry.ts` |
   | `tags` | Optional task tags supported by the board evidence |

4. Run the refresh twice and compare the output hashes. Submit the manifest
   and generated asset together. Include reproducible acquisition details in
   the change if the snapshot cannot be checked in. Review coverage quarterly
   and whenever upstream model IDs change. At 150 days, review affected
   observations before the 180-day freshness threshold. Preserve the original
   `asOf` through a refresh.

The snapshot format takes one metric per board and one row per canonical
model and effort. At least two comparable rows are required. Rank 1 is the
best performance. A tie occupying positions 2 and 3 gives both rows rank 2.5.
The compiler maps performance rank to
`20 + 60 * (population - rank) / (population - 1)`, retaining derived
score, attribution, identity, dates, and opaque IDs. An implementation
result measures implementation. Review requires independent evidence.
Speed and cost require separate measurements and are outside this compiler's
quality mapping.

Use `{"schemaVersion":1}` for an empty package. In legacy mode the `legacy`
object contains the prior board attribution and rows with canonical model ID,
measured effort, publication date, and one of the three historical labels.
The optional `gaps` list records catalog gaps. The asset also computes
`missingTasks` from the emitted rows.

## Local JSON imports

Save this empty template as a UTF-8 JSON file and import it in benchmark
source settings.

```json
{
  "schemaVersion": 1,
  "name": "Local benchmark",
  "rows": []
}
```

A valid example row for the `rows` array is:

```json
{
  "board": "example-tests",
  "revision": "r1",
  "reference": "https://example.test/benchmark",
  "row": "stable-entry-1",
  "licenseId": "CC0-1.0",
  "asOf": "2026-11-01",
  "fetchedAt": "2026-11-02",
  "modelId": "gpt-6.2-astra",
  "effort": "high",
  "taskKind": "tests",
  "rank": 2.5,
  "population": 12,
  "tags": ["testing"]
}
```

Use performance ranks with ties as above. Supported efforts are `low`,
`medium`, `high`, `xhigh`, `max`, and `unspecified`. Supported tags are
`frontend`, `backend`, `reasoning`, `review`, `testing`, `research`,
`writing`, `speed`, and `cost`. Use only tags supported by your observations.
An unrecognized canonical model ID counts as unmatched. Source registry
controls set weight and enabled state independently.

Examples of rejected changes include rank `0`, population `1`, an HTTP
reference, future retrieval dates, two rows with conflicting evidence for
the same board/revision/row, and extra fields such as `prompt`, `weight`,
or `aliases`. Each file is limited to 256 KiB and 1,000 observations.
To refresh an import, prepare the replacement JSON locally and reimport it
through the source controls. Preserve publisher row IDs within a revision
to let the router recognize mirrors.
