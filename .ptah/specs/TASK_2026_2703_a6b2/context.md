# Read saved analysis files only from their folder

## Problem

A saved analysis must use only the files of its own folder.

## Intended behavior

- The files of an analysis are read, checked and deleted only when they are regular
  files directly in the analysis folder. Any other name is handled as a missing file,
  with one log line that has no file content. This applies to the phase files, the
  manifest, the generation checkpoint and the skill review.
- A write never follows a link. It replaces a link with a regular file, and it fails
  when the run folder is a link.
- A run folder is a direct child of the analysis root and is not a link.
- A verified analysis uses the configured phase file names.
- When a phase file is a link, a resumed run removes the link, keeps its target, and
  generates the phase again.
- A resumed run takes its slug from its folder.
- The slug comes from the workspace folder name. A name with no Latin letters or digits
  gets `workspace-` and a short hash of the name, so each run has its own folder and a
  new run keeps the other saved analyses. Slugs of other names do not change.
- The service creates and deletes only direct children of the analysis root.
- A file system error other than a missing file is logged once, without file content.

## Decisions

- The check uses `isPathWithinRoots` from `platform-core` and the `lstat` and `realpath`
  methods of the file system port. Reversible.
- `.ptah` or `.ptah/analysis` can be a link.
- Hard links are out of scope.

## Checks

- Focused Jest specs for `agent-generation`, the setup and wizard handlers, and the
  remote response sweep.
- Type check of the library and its specs, ESLint and Prettier on changed files.
