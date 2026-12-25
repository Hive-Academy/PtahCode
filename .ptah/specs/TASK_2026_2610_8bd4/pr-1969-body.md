## Summary

Publishes main at `<FINAL_MAIN_SHA>` as Electron v2.1.5. Merge with "Create a merge commit".

The release includes #1985, #2000, #2015, #1974 and the New Project blueprints (#2017).

A push to `release/electron` starts a public publish:

1. `prepare` raises 2.1.4 to 2.1.5 during the run and refuses an existing or lower tag.
2. Windows, macOS and Linux build. If one build fails, nothing is published.
3. `release` pushes the tag `electron-v2.1.5`, opens the version pull request and publishes the GitHub Release.
4. `store` submits the Windows package to Microsoft Store certification.

Steps 3 and 4 cannot be undone. Merge `chore/bump-electron-v2.1.5` after the run.

The database upgrades from schema 102 to 104. This is one way. Ptah tries to make a backup first, but the upgrade continues if the backup fails. Copy the Ptah state folder before the upgrade. See the release notes.

Also includes these fixes (#2020, #2021):

- Secret redaction also covers camelCase names and typed assignments.
- Knowledge library: if extraction did not finish, Ptah asks to prepare the source again, so that only reviewed documents are stored.
- The New Project decision window keeps the chosen option when the page refreshes.
- Task close-out: all linked sessions are saved in the resume list before memory curation starts.
- The agent browser now applies its network address rules to page resources and worker requests, not only to page loads.

Known limits of Pi (#1974):

- With Pi, a message that you send after a refused lower permission level waits for the next turn.
- On Windows arm64, a program that Pi started can continue to run after you close the chat, or after the Pi process stops unexpectedly. If this occurs, close the program in Task Manager.

## Test plan

- CI of the final main SHA: `<RESULT>`
- Publish dry run on main (`dry-run=true`): `<RESULT>`. The macOS job cannot start on `main`.
- Packaged script runtime check (Node 26.15.1) for Linux and Windows: `<RESULT>`
- Pi worker check of the packaged apps: `<RESULT>`
- Linux user checklist, with the blueprint steps: `<RESULT>`
- Not tested: macOS before the publish, `<OTHER>`

🤖 Generated with [Claude Code](https://claude.com/claude-code)
