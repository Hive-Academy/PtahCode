# Context — credential test of the Ptah Dev Electron instance

## Request

Run the heavy credential test of the Ptah Electron app on a DEV instance built from the
current `origin/main`, before the release. The user enters every credential by hand in the
`Ptah Dev` profile. This is a test-and-report task. No product code change is permitted unless
a defect blocks the test. Defects become findings with evidence.

## Environment

- Worktree: `.claude-worktrees/chore-credential-test-main-8cc17e530c38`
- Branch: `chore/credential-test-main`
- Base commit: `d30a72f1f7`, identical to `origin/main` at task start.
- `node_modules` is a directory symbolic link to `/home/<user>/projects/PtahCode/node_modules`
  (the primary checkout), as CLAUDE.md requires.
- Dev profile: app name `Ptah Dev`, user data `~/.config/Ptah Dev`, settings `~/.ptah-dev`
  (`apps/ptah-electron/src/main.ts:76-91`). Both directories already exist from earlier dev runs.
- The user's production app stays untouched. The dev instance uses its own user-data directory,
  so the Electron single-instance lock of the two apps is separate.

## Credential policy (hard constraint)

Agents never read, print, copy or log keys, sign-in tokens, token files or keyrings, and never
read the token files of another tool. The user enters every credential in the app UI. The agent
drives the app only through its UI and official surfaces. The log scan counts pattern matches
with `grep -c` and never prints the matched text.

## Connections under test

1. Claude CLI login (subscription)
2. Anthropic API key
3. Named Claude account
4. ChatGPT sign-in (Codex subscription)
5. OpenAI API key (Codex API)
6. Second Codex account
7. Gemini API key (Antigravity API)
8. `agy` sign-in (Antigravity subscription)

## Per-connection steps

1. Settings > Providers shows the grouped vendor card with the correct display name
   (`Claude (subscription)`, `Claude (API)`, `Codex (subscription)`, `Codex (API)`,
   `Antigravity (subscription)`, `Antigravity (API)`) and the brand mark.
2. The connection reports connected.
3. One short chat or agent turn returns a reply.
4. Plan-limits and usage cards show real values (second Codex account, Ollama, Grok if present).
5. Key removal makes the connection report disconnected, and a turn is refused with a clear message.
6. The user re-enters the credential and resumes.
7. A restart of the dev app keeps the connections.
8. Log scan: count the matches of `sk-`, `sk-ant-`, `AIza`, `Bearer` and `refresh_token` in the
   dev logs and the settings directory. Expected result: 0 outside the secure store.

## Out of scope

- Remote browser access and the pairing fix (#1820). That fix lives on
  `feat/remote-browser-access` and is not in this build.
- Any product code change, unless a defect blocks the test.

## Deliverables

- `.ptah/specs/TASK_2026_2475_6884/credential-test-report.md` — the connection-by-step table.
- Screenshots of both themes in `.ptah/tmp/credential-test/` (git-ignored, never committed).
