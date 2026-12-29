# Context

Follow-up to TASK_2026_2554_fc6c and pull request #1957. The run id join defect of that
review is already FIXED in #1957 and is not repeated here.

Origin: a Codex review lane, triaged by a read-only release-verification session. That lane
did a static review with no checkout, no tests, no build and no live database. Every
reference below was re-checked against the code in this repository before it was written
down. Where a claim did NOT hold, it is marked. The consequences are reasoned from the code
and are NOT runtime-proven; confirm each one before changing behavior.

Deliberately NOT in scope: the lane also reported that unmapped lane roles are dropped
silently (`task-kind-mapping.ts`, `retired-roles.ts`). That is BY DESIGN and
`skill-task-grade.store.spec.ts` requires it. Do not "fix" it. Only a per-reason counter
would make the exclusion visible.

No counts from the user's local database appear in this document on purpose.

## High priority

### A. A failed review-directory read can delete valid grades

VERIFIED references:

- `libs/backend/skill-synthesis/src/lib/spec-extractor.ts:474` reads a review directory with
  `await readdir(dir).catch(() => [] as string[])`. A listing failure is therefore
  indistinguishable from an empty directory.
- `libs/backend/skill-synthesis/src/lib/skill-task-grade.store.ts:367-381` `removeAbsent`
  DELETES every non-spec grade row of the task whose key is absent from the keep-list. Its
  own comment at line 368 states that an empty keep-list means all attributions were skipped
  and the stale non-spec grades are removed.

NOT verified: the lane cited a log line "pruned stale grades". No such message exists at that
location. Do not rely on it when reproducing the fault.

Reasoned consequence, to confirm: when the carrier is readable but the listing fails, no
reviews enter the digest, the changed digest looks like fresh evidence, and `removeAbsent`
runs with an empty keep-list, so review-only grades are deleted. A transient I/O error then
destroys recorded data, and the close-out reports a terminal state with no grade evidence.

Why it matters most: this is the only item in the set that DESTROYS data rather than
under-counting it.

Scope note, important for honest triage: this path is PRE-EXISTING on `main`, introduced by
`293ff798c8`. #1957 touches neither `readdir`, `removeAbsent`, `prune` nor `reviewsUnparsed`,
which was checked against its three-dot diff. The verification session initially framed it as
a regression of #1957 and then withdrew that framing. Nothing about this item gated #1957.

Smallest fix: propagate a listing error as a failed harvest BEFORE any pruning or marking,
and distinguish an absent optional file from an incomplete scan.

### B. A failed attribution fingerprint still reports learning as successful

VERIFIED: `libs/backend/skill-synthesis/src/lib/spec-harvester.service.ts:429-434` calls
`this.grades.attributionFingerprint(...)` inside a `try`, and the `catch` only logs
`attribution fingerprint unavailable` at warn level. `attributionDigest` stays `undefined`,
and line 435 builds `retryDigest` as `${spec.artifactDigest}:${attributionDigest ?? ''}`, so
an absent fingerprint silently degrades to artifact-only matching.

Reasoned consequence, to confirm: when the artifact marker matches, grading is bypassed and
the run reports success. The close-out then treats the task as terminally fine and never
retries, so a real database failure is hidden behind an ok state. Combined with item A you
can lose grades and still report success.

Smallest fix: when grading is configured and fingerprinting fails, return a retryable failure
that carries the known reconciliation count, or require a fresh successful read before
reporting success.

## Minor

### C. A qualified skill name is recorded but silently excluded

VERIFIED: the trigger stores a slug such as `plugin:deploy` verbatim, and the grade store
requires `registry.slug = e.skill_slug`, while the registry stores the slug separately from
the plugin id. A qualified event therefore never matches a bare registry row. The raw event
is still stored, and the harvester counts "no attributions" only when the whole set is empty,
so another attribution masks the loss.

This is already recorded as a known limit of #1957. Do NOT strip the prefix blindly: that can
credit a different skill. Resolve a qualified alias only against a unique verified plugin
association, keep the raw name, and add a counter for unresolved names.

### D. A partial grade write can report zero

VERIFIED: `skill-task-grade.store.ts:223-248` `writeGrades` loops independent upserts and
returns `refused.size`, the number of REFUSED keys. An exception in a later upsert can
therefore report a failure with no written count even though an earlier insert already
persisted. The ownership guard protects a foreign owner but not a same-task refresh, so two
writers can prune each other's newer rows with a stale keep-list.

Make the count reflect confirmed writes, and scope pruning to the keys the run owns.

### E. Duplicate suppression can discard distinct calls and retries

VERIFIED: `libs/backend/agent-sdk/src/lib/helpers/post-tool-use-callback-registry.ts:10`
supplies `toolUseId`, and `skill-trigger.service.ts` does not pass it on, so
`skill-invocation-recorder.ts` falls back to a time-bucket key. That file calls
`this.remember(key)` at line 44, BEFORE the insert at line 47, so a thrown insert leaves the
key remembered and suppresses the retry.

Two cheap fixes: pass the `toolUseId` that is already available, and remember a key only
after a successful insert.

## No fix needed

- A port response missing both counts becomes a terminal measured zero. The reviewed Electron
  implementation returns both, so this is only a risk for a malformed or older adapter. At
  most, validate the response shape at the port boundary.
- `harvest.port.ts` documentation contradicts its callers about what the count measures. No
  behavior is wrong; correct the documentation.
