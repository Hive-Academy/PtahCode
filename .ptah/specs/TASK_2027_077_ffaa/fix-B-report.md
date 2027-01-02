# Fix round B report: P1 custom ACP agents

Verdict: items 1 to 7 are done. Focused specs, type checks and lint pass. Two points differ from the brief text; see "Decisions".

RH = `libs/backend/rpc-handlers/src/lib/chat`, SC = `libs/backend/settings-core/src/repositories`, EL = `apps/ptah-electron/src/di`.

## Items

1. **Restart on secret or config change: done.**
   - `SC/custom-acp-agent-store.ts:100` adds `revision(id)`. It rises on `setSecretEnv`, `removeSecrets`, `remove`, and on a `save` that changes what the process starts with. It rises before the change listeners run, also after a failed deletion or write, and a removed id keeps its count.
   - `CustomAcpAgentsPort.revision` is new. `customAcpProcessFields` now holds the entry fields, the revision and the set/missing state of each secret, so the options key and `assertCurrent()` cover all three. No value is in them.
   - `RH/provider-session-host/provider-session-pool.ts:1144`: `sameConnection` compares the key for `custom-acp`. `acquire` then reopens without a native id. `mustReopen` itself is unchanged, because `sameConnection` decides first.
   - `assertCurrent()` runs again after `resolveCustomAcp()` and before a live entry is closed (`:358` send, `:451` history).
   - `EL/provider-session-composition.ts:879`: `onChange` closes the processes of removed or changed agents. It reuses the pool's `retireStaleKeys`, because the request now carries the revision as `keyRevision`. A process with a running turn closes after that turn.
2. **Cold history read: done.** `RH/provider-session-host/provider-session-open-request.ts:410` needs `ptahMcp === true`. The next send has other options, so it reopens the process with the tools the workspace policy allows.
3. **Windows command resolution: done.** `EL/custom-acp-composition.ts`
   - The lookup uses an explicit PATH and takes the first match that is not only from the current directory.
   - `customAcpCommandPreparer` refuses every final command that is not an absolute `.exe` or `.com`. `cross-spawn` sends any other file type to `cmd.exe`, not only `.cmd` and `.bat`.
   - The port runs the same check before a live process is closed. It logs the problem without values and answers `unavailable`.
   - Platform, PATH, current directory and lookup are injectable.
4. **Env and schema: done.** `libs/shared/src/lib/providers/custom-acp-agent.ts`. All listed names, the `LD_` prefix, the trim, the checks without case (also inside `env`), and no `:` in a bare command. No fixture used a name that is now denied.
5. **Slash follow-ups: done.** `RH/session/chat-session.service.ts:4564` (queue) and `:4641` (send). `routeFollowUpSlashCommand` looks for slash commands itself, so it is skipped too (`:4777`), as is the `/session-handoff` check.
6. **Redaction claim: done.** Spec title and `libs/backend/acp-runtime/README.md`.
7. **Id collision: done.** `SC/custom-provider-store.ts:295` refuses `acp-<id>` of a loaded custom agent.

## Decisions

- **A save that changes only the icon or `backgroundUse` does not raise the revision.** The brief says "bump on save". An unconditional bump would restart a live agent for a new icon, against the documented rule and an existing spec. Reversible: one condition in `save`.
- **The `.cmd` file of an npm package still works on Windows.** The existing preparer turns it into `node.exe` plus the script, which is a direct start. Only a `.cmd` that it cannot turn into a direct start is refused. To refuse all `.cmd` files, as the strictest reading of the brief says, check the path in `resolveCommand`; npm-installed agents then do not start on Windows by their command name.

## Verification

All commands ran through `scripts/verify.mjs --exec`. Logs: `.ptah/tmp/p1-fixB-*.log`.

| Project | Specs passed | tsc |
| --- | --- | --- |
| shared | 67 | lib, spec pass |
| settings-core | 60 | lib, spec pass |
| rpc-handlers | pool, host ports and two session specs 342; open request and prompt isolation 61; with the follow-up queue and continue specs 119; start options, history port and write sites 72; four more session specs 217 | lib, spec pass |
| ptah-electron | composition and lookup 65; with Pi composition 149 | app, spec pass |
| acp-runtime | 9 | lib, spec pass |
| cli-engine, platform-cli | not run (no change) | lib, spec pass |

ESLint: 0 errors. The 3 remaining warnings are `max-lines` on files that were already too long. Degradation audit: no finding in the files of this round. It FAILS on one marker in fix round A's file, `libs/backend/agent-sdk/src/lib/provider-session/provider-session-chat-adapter.ts:688` (orphaned suppression: the marker is attached to no catch). Round A or the coordinator must fix it.

## Gaps

- The Windows rules ran on Linux with an injected platform only. No real Windows start was done.
- A hand edit of the settings file does not raise the revision, so it does not close a live process at once. The next send finds the new options key and reopens it.
- A send during a running turn is refused (`unavailable`) when the agent changed in that turn. Reopening an agent with no native session id starts a new conversation on the agent side.
- `chat:start` with `/clear` is still handled by Ptah and does not reach the agent. A `/clear` follow-up now does.
- The names check without case also refuses `http_proxy` together with `HTTP_PROXY` on Linux, where both are valid.
- Item 7 checks new providers only. An entry added by hand to the settings file is not refused.
