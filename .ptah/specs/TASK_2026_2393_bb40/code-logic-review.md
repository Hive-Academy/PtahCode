# Code Logic Review — `TASK_2026_2393_bb40`

## Summary

| Metric              | Value          |
| ------------------- | -------------- |
| Overall score       | 5/10           |
| Assessment          | NEEDS_REVISION |
| Blocking issues     | 1              |
| Serious issues      | 1              |
| Moderate issues     | 2              |
| Failure modes found | 4              |

The removal itself is complete and consistent: no code references to the removed names remain
outside `.ptah/specs`, the 2.0.0 write compatibility holds, and old ledgers load. The score is
held down by what a leftover v1 file now does to a caller that was never guarded. It was
tolerable for a corrupt file (rare); this diff makes it the outcome for a file that Ptah wrote
itself and that was valid before the change.

## Five logic questions

### 1. How does this fail silently?

With a v1 file and no server in any harness config file, `mcpDirectory:listInstalled` succeeds
with an empty list (`mcp-install.service.ts` `intentRows` catches and returns `[]`). The
gateway drops the intent source with only a log warning
(`gateway/server-sources.ts:366-374`). The install-scope migration no longer reads the file.
The user sees no error until an install or similar write is tried. Reproduced:
`listInstalled` resolved with 0 rows.

### 2. What user action produces unexpected behaviour?

Adding one server to the workspace `.mcp.json` (or already having one in any harness config,
home-level ones included) while a v1 file exists. The same v1 file then makes the whole
declaration inventory reject. See the blocking issue.

### 3. What input data produces a wrong answer?

`{"version":1,"servers":{}}`, an empty v1 file holding nothing of value, has the same effect as
a corrupt file.

### 4. What happens when a dependency fails?

The store throws `McpIntentPersistError('read-failed')`. Install returns `intent-not-saved`
(`mcp-install.service.ts:271-273`). Uninstall throws from `targetsIn`, and the RPC maps it to
`intent-unreadable` (`mcp-directory-rpc.handlers.ts:794-810`). `findOccupiedKeys` swallows it
(`external-plugin-mcp.service.ts:351-359`). External plugin MCP uninstall turns it into a
warning (`:289-298`). The gateway skips the source. `harnessConfigRows` does not handle it.
No harness config file is written or removed on any of these paths: no reconciler code reads
the intent store, and the install service writes no config file.

### 5. What is missing that the requirements never mentioned?

A recovery path. Nothing in the app names `mcp-installed.json` as the cause or says to move it
aside. The plan says "every read and write throws"; it does not assess the capability policy,
which reads the store indirectly.

## Failure modes

### F1. v1 file turns the capability policy unverified

See the blocking issue.

### F2. v1 file shows as "no Ptah servers"

- Trigger: v1 file, no harness config server.
- Symptom: empty Installed tab with no error; installed servers are not served by the gateway.
- Evidence: `mcp-install.service.ts` `intentRows`; `server-sources.ts:366-374`; probe result.
- Current handling: log warning only.
- Recommendation: surface a read status for the intent store in the list result.

### F3. Error copy does not lead to recovery

- Trigger: install, uninstall or list with a v1 file.
- Symptom: "Check that Ptah can read the .ptah folder in your home folder"
  (`libs/shared/src/lib/types/mcp-directory.types.ts:1202-1203`) or "Ptah could not save this
  change. Nothing was written." (`:557`). The folder is readable; the format is unsupported.
- Recommendation: name `~/.ptah/mcp-installed.json` and say to move or delete it.

### F4. Migration notice names MCP servers it can no longer retire

See Moderate M1.

## Blocking issues

### B1. A leftover v1 file now disables skills, plugins and third-party MCP servers

- File: `libs/backend/cli-agent-runtime/src/lib/mcp-directory/mcp-install.service.ts:551`
  (`const managedByPtah = this.intents.has(serverKey);`, no `try`). The path is
  `listDeclarations` (`:479-501`, documented "Never rejects") to
  `capability-resolver.service.ts:363-365` and `:417-424`.
- Scenario: `~/.ptah/mcp-installed.json` is v1 and at least one harness config file that the
  facets inspect declares at least one server. On `main` this works, because v1 parses.
- Evidence: a temporary probe spec (isolated temp HOME, removed afterwards) printed
  `no-harness-servers: ok 0` and `with-.mcp.json: reject McpIntentPersistError read-failed`
  from `listDeclarations`.
- Impact, traced statically from that rejection:
  - `resolve()` returns an unverified set (`capability-resolver.service.ts:185-191`).
  - Every consumer fails closed: "ptah only, `skills: []`, a frozen harness, rival lanes
    refused" (`libs/shared/src/lib/types/capability-toggle.types.ts:454-458`;
    `sdk-query-options-builder.ts:698,719`; `session-query-executor.service.ts:2038`;
    `ptah-cli-spawn-options.service.ts:276`; `ptah-cli-registry.ts:1139`).
  - The gateway turns every non-ptah server off (`mcp-gateway.service.ts:286`).
  - The capability import is never published and is retried and fails on each call
    (`:397-405`). The MCP toggle path calls the same inventory (`:599`).
  - `mcpDirectory:listInstalled` returns no rows at all, including the user's own
    harness entries.
  - The logged reason names the workspace root, not the intent file (`:188`, `:401`), so the
    user cannot find the cause from the policy notice.
- Why this is reachable: `electron-v0.1.70` writes `version: 1`. `electron-v2.0.0` converted
  v1 only in memory; its migration only called `listRetired()` and did not write the intent
  file. A user who upgraded through 2.0.0 and never installed or removed an MCP server since
  still has v1 on disk. The user states there is no old usage; if that is true this affects
  nobody, but developer machines with an old file would hit it. The same unguarded call already
  does this on `main` for a corrupt file.
- Fix: in `harnessConfigRows`, catch `McpIntentPersistError` around the ownership lookup (read
  the key set once, not once per server), treat rows as not Ptah-managed, and log it. This
  keeps the user decision (the store still fails loud and the file stays untouched) and limits
  the failure to Ptah's own MCP records. Add a spec: unreadable or v1 intent file plus a
  `.mcp.json` server resolves, and `resolve()` stays verified. The existing unreadable-file
  spec (`mcp-install.service.spec.ts:631-643`) has no harness server, so it misses this. If
  failing the whole policy closed is intended, that needs an explicit user decision and a
  message that names the file.

## Serious issues

### S1. "Fails loud" is not true on the read surfaces

- File: `mcp-install.service.ts` `intentRows`; `gateway/server-sources.ts:366-374`.
- Scenario: v1 file, no harness config server (F2).
- Impact: the Installed tab looks like a clean empty state and Ptah-installed servers stop
  being offered to sessions. The migration used to stop with a logged error on an unreadable
  store; it no longer reads it.
- Fix: report the store's read failure in the list result (the `intent-unreadable` code
  exists) and use copy that names the file (F3). This handling predates the diff for corrupt
  files; the diff routes v1 files into it.

## Moderate and minor issues

- M1 (moderate): `install-scope-migration-notice.component.ts:75-78` says "Skills and MCP
  servers installed earlier were shared with every workspace. Ptah has stopped sharing them."
  A new ledger now holds only skills.sh items, so the MCP half is false for new runs. It is
  still true for old ledgers with `mcp` items. Make the sentence depend on the content or make
  it neutral.
- M2 (moderate): the rewritten header says the file is "the source of truth for the
  reconciler's MCP facet" (`mcp-intent-store.ts:5`). No reconciler reads it; the readers are
  the gateway (`cli-agent-runtime/src/lib/di/register.ts:627`) and `McpInstallService`. The
  same stale claim, that reconcile would remove entries, remains at `:42-48`, `:253-256`,
  `:751-752` and `:763-768`. It hides the real consumer behind B1.
- Minor: `install-scope-migration.service.spec.ts:1189-1199` keeps a describe block
  "unreadable MCP intent store" with a reconcile "rejected by the unreadable store". Neither
  the migration nor the reconciler reads the store now; rename it to a generic reconcile
  rejection.

## Data flow

1. `read()` reads the file. ENOENT gives empty. OK.
2. Parse against v2 only. v1 throws, file untouched. OK (store spec).
3. `normalizeV2` drops the `retired` key by schema strip. OK.
4. `write()` adds `retired: {}`. OK for 2.0.0. A non-empty `retired` written by 2.0.0 is
   discarded on the next write, as the plan states.
5. `listFor` to gateway: failure swallowed with a log (S1).
6. `has` to `harnessConfigRows` to `listDeclarations` to capability policy: unguarded (B1).
7. Install-scope migration: no longer reads the store. OK.

## Requirements fulfilment

| Requirement                           | Status   | Gap                                              |
| ------------------------------------- | -------- | ------------------------------------------------ |
| v1 unsupported, fails loud, untouched | PARTIAL  | untouched yes; silent on list/gateway, wide blast |
| No retired list anywhere              | COMPLETE | none                                             |
| Writes emit `retired: {}`             | COMPLETE | none                                             |
| No MCP ledger items from migration    | COMPLETE | notice copy (M1)                                 |
| Old ledgers with `kind: 'mcp'` load   | COMPLETE | none                                             |

Implicit requirements not addressed: recovery guidance for a leftover v1 file; containment of
that file's failure to Ptah's own MCP records.

## Edge cases

| Case                                   | Handled | How                                   | Concern |
| -------------------------------------- | ------- | ------------------------------------- | ------- |
| v1 file, harness config has a server   | NO      | `listDeclarations` rejects            | B1      |
| v1 file, no harness server             | PARTIAL | empty list, log                       | S1      |
| 2.0.0 reads a new write                | YES     | its schema requires a `retired` record; `{}` satisfies it | none |
| 2.0.0 writes non-empty `retired`       | YES     | read ignores it                       | discarded on next write, approved |
| v2 without `retired`                   | YES     | schema has no such key                | none    |
| Old ledger with `mcp` items            | YES     | `kind` enum keeps `mcp`; `mcp:` rows still classified (`install-scope-migration.service.ts:1169`) | none |
| Former retired key in a harness file   | YES     | now not Ptah-managed                  | approved in parity row 12 |
| User harness config files with v1      | YES     | no write or removal path reads the store | none |

## Checks run

- `mcp-intent-store.spec.ts`: 73 passed.
- The three install-scope migration/notice specs: 56 passed.
- Temporary probe spec for B1: passed and printed the result above; its folder was deleted.
- `git grep` for the removed names outside `.ptah/specs`: no hits.
- `ptah_get_diagnostics`: unavailable (TypeScript check exceeded 45 s, twice). Typecheck and
  lint are not verified by this review.

## Verdict

- Recommendation: REVISE
- Confidence: HIGH for the rejection (reproduced); MEDIUM for how many users hold a v1 file.
- Top risk: an unguarded `has()` turns a leftover v1 file into a fail-closed capability policy
  for sessions and lanes.
- What a robust implementation would add: a guarded ownership lookup in `harnessConfigRows`, a
  spec for v1 plus a harness server, an intent-store read status in the Installed list, copy
  that names the file, and corrected reconciler comments.

## Re-review

Scope: only the fixes for B1, S1, F3, M1, M2 and the minor finding, in the uncommitted diff.

Verdict: **NEEDS_REVISION** (score 7/10): 0 blocking, 1 serious (new), 2 minor.

| Finding | State    | Evidence |
| ------- | -------- | -------- |
| B1      | Fixed    | `intentOwnership` (`mcp-install.service.ts:583-601`) catches only `McpIntentPersistError`, answers `false`, logs once; `listDeclarations` resolves. New spec covers v1 plus `.mcp.json` and the untouched file. |
| S1      | Fixed for the Installed tab | `assertIntentsReadable` (`:604-606`) is called at `mcp-directory-rpc.handlers.ts:825`; new RPC spec covers v1 with no managed row. |
| F3      | Fixed    | `intent-unreadable` copy names `.ptah/mcp-installed.json` and says to move it. |
| M1      | Fixed    | The notice sentence is neutral. |
| M2      | Fixed    | The added store comments name the gateway and `McpInstallService`. |
| Minor   | Mostly   | Describe renamed; the test title at `install-scope-migration.service.spec.ts:1218` still says "the unreadable store". |

### New, serious: `listInstalled` now sends the store's `cause` to Sentry

- File: `mcp-directory-rpc.handlers.ts:825-836`.
- Scenario: a corrupt intent file and no harness server. Before this fix, `intentRows` swallowed
  that and nothing reached Sentry. Now `assertIntentsReadable` throws and the catch passes the
  raw `err` to `captureException` on each list load.
- Impact: the `cause` of a parse failure can quote file content. Node printed
  `Unexpected token 'F', ...":{"TOKEN":FAKEVALUE1"... is not valid JSON` for a fake input. The
  file's own `withoutStoreCause` doc (`:1731-1747`) forbids sending that to Sentry.
  `Sentry.init` (`sentry.service.ts:34-45`) sets no scrubber; that the SDK's default linked-errors
  integration forwards `cause` is from SDK knowledge, not run here.
- Fix: `captureException(withoutStoreCause(err), ...)` at `:834`. The uninstall catch (`:800`)
  has the same raw capture from before this diff; change it too. Add a spec assertion.

### Minor

- The Installed tab now shows only the error: Smithery, OAuth, Claude user and harness rows are
  hidden while the file is unreadable (`servers: []`). This is consistent with the existing
  `intent-unreadable` contract, but the comment at `mcp-install.service.ts:621-623` ("every
  other source still renders") now holds only for non-RPC callers.
- With an unreadable store, `findOccupiedKeys` (`external-plugin-mcp.service.ts:343-369`) now
  sees harness rows as unmanaged and can add an "already defined by you" warning (`:196-200`)
  beside the not-saved failure. Traced statically.

### Checks

- `mcp-install.service.spec.ts` and `capability-resolver.service.spec.ts`: 147 passed, 1 skipped.
- `mcp-directory-rpc.handlers.spec.ts`, `external-plugin-mcp.service.spec.ts`,
  `install-scope-migration.service.spec.ts`: 157 passed.
- Migration notice component spec: 10 passed. Intent store spec: 73 passed.
- `git diff --check`: no output. Typecheck, lint and template check not run.
- The diff also carries formatting-only hunks (notice component, shared types, specs).
- An untracked `apps/ptah-electron-e2e/src/specs/zz-tmp-v1-check/` exists that this review did
  not create or read; confirm it is not committed.

## Decisions

- Rated B1 blocking rather than serious, because it falls between the two and the higher level
  applies. It depends on a v1 file existing. Reversible by the coordinator with a user decision
  that no such file exists or that failing closed is intended.

## Dispositions (orchestrator)

- B1, S1, F3, M1, M2 and the describe name: fixed; confirmed by the re-review.
- Re-review serious (cause sent to Sentry): fixed with `withoutStoreCause` on list and uninstall;
  spec added.
- Re-review minor (test title, comment): fixed.
- Re-review minor (misleading plugin collision warning): fixed; the probe checks
  `assertIntentsReadable` first.
- Re-review minor (the tab shows only the error): kept; it is the existing coded-failure contract.

## Electron check

Dev app, isolated home, temporary spec (not committed). v1 file: the MCP Servers page shows the
`intent-unreadable` copy, the capability panel still lists `ptah`, file bytes unchanged. v2 file:
the server is listed. Both passed. The build was made before the last re-review fixes (Sentry
report and plugin probe), which do not change this page.

## PR review of head 7f65bdba1d (PtahCode)

| Finding | Disposition |
| --- | --- |
| Minor: the Installed RPC can report success if the intent file breaks after the preflight | Fixed. `listInstalledStrict` throws on any intent read failure of the same inventory; `assertIntentsReadable` is removed. |
| Minor: the recovery copy names only the default file when `PTAH_MCP_INTENT_PATH` is set | Fixed. The copy names the override too. |
