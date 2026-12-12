# Code logic re-review — B11a, revise round 1

Verdict: APPROVED
Review family: claude (implementer: codex)

Scope: the round 1 fixes for defects 2, 3 and 5 of `code-logic-review-B11a.md`, in
`usage-reconciliation.service.ts`, `usage-reconciliation.types.ts`, `usage-reconciliation.spec.ts`,
`sources/codex.source.ts` and `sources/codex.source.spec.ts`. The import-worker files (B11c) are
out of scope. Defect 1 (ships with B11c) and defect 4 (rule D-19) are not re-checked.

## Defects

- **Defect 2 — closed.** The per-pass `seen` set is keyed by the canonical file path only
  (`usage-reconciliation.service.ts:408`). Each Codex scan root keeps `canonicalRoot` (`:548`).
  `resolveScanFile` (`:559-569`) applies a containment check with `path.relative`. It accepts only a
  non-empty relative path that does not start with `..` and is not absolute. Otherwise it emits the
  fixed, path-free warning and returns `undefined`. Discovery uses it (`:399`, then `:408` skips
  without a `seen` entry, so the owning root can still import the file later in the same pass).
  Pending resume uses it with the entry's `canonicalRoot` (`:339`). Non-Codex sources pass no
  `canonicalRoot` and keep the old behavior. Test "imports a cross-home rollout alias only through
  its owning root" proves one collect call under the owning account, after the foreign root is
  visited first. Test "skips a pending Codex file that now resolves outside its root" proves no
  collect call and the single warning.
- **Defect 3 — closed.** A plain string is resolved with `path.resolve` before validation
  (`sources/codex.source.ts:30`). A record keeps the strict `path.isAbsolute` refine (`:24`). Test
  "resolves a relative legacy string against the working directory" and the `relative-path` record
  case of "rejects an invalid root entry" cover both sides.
- **Defect 5 — closed.** The three requested cases exist and assert what the first review asked:
  - "clears pending from the saved position for a removed Codex root": `listCodexFiles` and
    `codex.collect` are not called, and the one saved key is `{ source, root, file, cycleStartedAtMs }`
    with the old root and file and no `pending`.
  - "lists a missing root at its configured path and skips an unresolvable root": ENOENT keeps the
    root at its configured path, EACCES drops the root with the path-free warning.
  - "keeps file order and the saved discovery key format for a single legacy string root": resume
    after `startAfter`, newest-first order, and the on-disk key fields are unchanged.

## New defects

None found.

Checks for new defects:

- Legacy behavior: the production lister (`codex-rollout-usage.reader.ts:294-317`) uses
  `Dirent.isDirectory()` and `isFile()`, which are false for symlinks. Thus a symlink below the root
  was never listed, and the new containment check cannot drop a file that an ambient setup imported
  before. A symlink in the root path itself is covered by the root realpath.
- Pending lookup uses `candidate.root === root` (`:335`). The host root is
  `join(codexHomeDir(), 'sessions')`, which is already normalized, so `path.resolve` is an identity
  for an absolute value. Only a relative `CODEX_HOME` changes the saved root string once after the
  upgrade. The effect is one skipped pending resume and one discovery restart. The path cursors
  prevent a double count. This is acceptable (no data loss).
- Observation, not a defect: a missing root uses `normalize(root)` as `canonicalRoot`. If the root
  appears between root resolution and the file listing, and its path contains a symlinked parent,
  its files are skipped for that pass only. The next pass resolves the root and imports them.

## What I ran

| Check | Result |
| --- | --- |
| `npx jest --config libs/backend/usage-analytics/jest.config.ts --runInBand --coverage=false --runTestsByPath …/usage-reconciliation.spec.ts …/sources/codex.source.spec.ts` | 2 suites passed, 74 tests passed |
| `npx tsc --noEmit --project libs/backend/usage-analytics/tsconfig.lib.json` | Passed (exit 0) |
| Read of the full B11a diff for the five files, the three new tests, `decisions.md` D-19, and the production Codex lister | Done |
