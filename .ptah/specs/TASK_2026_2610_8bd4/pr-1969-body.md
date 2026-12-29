## Summary

Publishes main at `<FINAL_MAIN_SHA>` as Electron v2.1.5. Merge with "Create a merge commit".

The release includes #1985, #2000, #2005, #2008, #2015, #1974, the New Project blueprints (#2017), responsive mobile remote UI (#2025, #2032, #2035, #2037), desktop Spaces for MCP Apps (#2023, #2026, #2028, #2031, #2034, #2036, #2038, #2039, #2040, #2041, #2042), agent browser local connection proxy and system-proxy option (#2022, #2027), and review canvas software-composited scroll performance (#2030).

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
- The agent browser enforces its network address rules on page loads, resources, WebSockets, and downloads through a local connection proxy, with an opt-in system-proxy setting (#2022, #2027).
- Review canvas scrolling stays above 50 fps under software compositing on 200-file diffs (#2030).

Known limits of Pi (#1974):

- With Pi, a message that you send after a refused lower permission level waits for the next turn.
- On Windows arm64, a program that Pi started can continue to run after you close the chat, or after the Pi process stops unexpectedly. If this occurs, close the program in Task Manager.

## Test plan

- CI of the final main SHA: `<RESULT>`
- Publish dry run on main (`dry-run=true`): `<RESULT>`. The macOS job cannot start on `main`.
- Packaged script runtime check (Node 26.15.1) for Linux and Windows: `<RESULT>`
- Pi worker check of the packaged apps: `<RESULT>`
- Linux user checklist (blueprints, Spaces desktop tabs/key storage/chat isolation, responsive remote mobile shell, and browser proxy): `<RESULT>`
- Not tested: macOS before the publish, `<OTHER>`

🤖 Generated with [Claude Code](https://claude.com/claude-code)
