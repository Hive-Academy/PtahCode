## Changes

Added parseSeedDocument(input, file, nowMs) in seed-document.ts for the packaged literal and serialized user seed. It returns the compiled matrix, whollyInvalid, validRows, rejection counts, bounded reasons, valid gaps and invalidGaps. D2a can import it directly from the sibling module and use whollyInvalid to select a fallback.

Extended compileSeed with indexed diagnostics while preserving its three-argument interface and dropped counters. The document path requires alias evidenceRef, validates fetch chronology and license identifier syntax, and rejects every valid row sharing a citation across different task kinds before resolving aliases. Alias matching retains exact source, model and effort identity.

## Tests

Covered row fields, nested values, provenance, envelope errors, chronology, copied evidence, alias rejection, mixed rows, empty fallback, informational gaps and the reason cap. Existing compiler tests also assert the new counters.

## Verification

Requested two-spec Jest run, exit 0. An initial assertion expected a shorter issue path for an invalid score. The final run accepts the more precise nested path.

    Test Suites: 2 passed, 2 total
    Tests:       40 passed, 40 total
    Snapshots:   0 total
    Time:        7.658 s, estimated 10 s
    Ran all test suites within paths "libs/backend/lane-routing/src/lib/matrix/seed-document.spec.ts", "libs/backend/lane-routing/src/lib/matrix/seed-source.spec.ts".

Library tsc --noEmit exited 0 with empty output.

Four-file ESLint exited 0 with empty output.

Ptah and skill-discovery tools were unavailable. Used PowerShell and rg for the scoped reads and native commands for edits and verification.

## Exports needed

None. The consumer is in the same library.

## Decisions

- Accept an omitted generatedAt to support the plan's empty fallback literal. When present it must be an ISO date. The envelope schema can tighten this independently in a future version.
- Validate license identifier syntax, including NOASSERTION. Confirming that a cited source declares the identifier requires source research in D4.
- Count schema- and provenance-valid rows before alias matching. A valid unmatched row therefore produces a noAlias diagnostic and no cells. This preserves the plan's row-based definition of wholly invalid.
- Validate informational gap entries independently so a malformed gap cannot remove ranking evidence. Report them through invalidGaps. This leaves the six compiler rejection categories as specified.

## Not done

Store loading and fallback selection belong to D2a. Researched rows and aliases belong to D4.
