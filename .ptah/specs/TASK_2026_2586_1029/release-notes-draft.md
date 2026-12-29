# Ptah Electron v2.1.5: release notes (DRAFT)

Draft from main `0302c87b5d` plus PR 1981 (34 merged PRs since `electron-v2.1.4`). Add the entries of every PR that lands later.
The GitHub Release body starts with the fixed Windows notice that the workflow writes; these notes follow it.
Not published. Do not use before the final main SHA is known.

## Highlights

- **Knowledge ingestion.** Add a folder of Markdown or HTML, or a local repository, as a knowledge source. Ptah
  extracts, indexes and searches it for agents. You review what is kept before it is used.
- **New project setup guided as a SaaS architect.** The setup flow asks for capabilities and deployment first, then
  proposes the library layout.
- **Plan limits board.** A full-width Analytics page shows plan limits. Chat gets Dials and Bars views with compact
  dials. The limits list every model before a session exists.
- **Tooltips inside the page.** Native `title` tooltips now draw in the page. This fixes tooltips that opened at the
  window corner on Linux with Wayland.
- **Hands-free voice.** Ptah listens before the orchestrator answers, waits longer for you to finish, and joins
  spoken replies so they do not pile up.
- **Browser.** A persistent real-Chrome profile with controls. A one-time browser approval is bound to the exact page.
- **Lane routing.** A lane pin is honored only when you named that lane in your latest message. Real lane run results
  are recorded.

## Fixes

- Recalled memories are injected above a score floor that can be reached.
- The provider-hang stop waits one more window before it fires.
- Review commands separate the output limit from the timeout, and every review attempt ends in a final state.
- Memory curator: lower CPU use for local embedding, and safe recovery of the memory backlog of ended sessions.
- Skill synthesis: records skill use, attributions and grade counts, and no longer deletes valid grades.
- Lane routing: records every fallback cause and call time, reads decision confidence on its own scale, and keeps a
  request failure off phases it did not hold.
- Child sessions: no stale or duplicate completion signals; a handoff sends the predecessor ID; checkpoints of
  lanes without a parent are skipped.
- The release workflow can run again safely after a failed upload.

## Upgrade note (please read)

This version updates the local database from schema 102 to 104. The change only adds columns and tables, and Ptah
makes a backup first. **It cannot go back on its own:** Ptah 2.1.4 refuses to open a database that 2.1.5 migrated, and its persistence
features stay off. Your data is not changed or lost.

**If you go back to 2.1.4:** 2.1.4 may tell you to "remove ~/.ptah/state to start fresh". **Do not do this.** It deletes
your memories and other data. Instead, install 2.1.5 or newer again. Or close Ptah and restore the backup that Ptah made
before the update: copy `ptah.pre-migration-<date>.sqlite` (in `~/.ptah/state`, next to `ptah.sqlite`) over
`ptah.sqlite`. Changes made after the update are not in that backup. Copy the folder to a safe place first, and move
`ptah.sqlite-wal` and `ptah.sqlite-shm` there too, if they exist.

## Windows

Windows ships only through the Microsoft Store. There is no `.exe` in the GitHub Release.

(Scope: this draft assumes a release without PR 1974 (Pi chat harness). Add entries for PRs 1979, 1980, 1982 and 1983 after
they merge. Their titles: live voice for normal chat; close-out memory step outcomes; fair classes and slices for the
memory curator queue; boot without SQLite for the knowledge library. PR 1981 (agy lane transcript order, lane skills and
tools) is already in main.)
