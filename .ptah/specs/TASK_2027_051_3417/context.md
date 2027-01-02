# Context - TASK_2027_051_3417

Phase P2 of program TASK_2027_048_92ed (issue #2289): `/codex:*` commands work
in Pi chats. Plan source: the program `implementation-plan.md`, sections 3 and 4
(program task files are not edited from this task). P2 does not need P1 code
(P1 = Unsloth health, PR #2291); the two are parallel-safe.

## Scope

- Reserve the `codex:` command namespace in Pi chats: `review`,
  `adversarial-review`, `rescue <task>`, `status`, `result <id>`,
  `cancel <id>`, `setup`, `gate on|off`.
- Run on the Codex binary and login Ptah already manages (no second login).
  Spawn goes through `cli: 'codex'` lanes, the PiGate approval card and
  `AgentProcessManager.previewPiLane`, so usage is attributed to the paying
  Codex account.
- D-PI1 (a), D-PI2 (a: Pi chats only, not Pi lanes), D-PI3 (a: gate in P2,
  default off) follow the plan's recommended options.

## Design (decision for this task)

`expandCommand` (`pi-composition.ts`) already turns a typed slash command into
turn text. A reserved `/codex:*` name is resolved by the host before workspace
command discovery and expands to a fixed instruction template that tells the
model to use only the existing Pi lane tools (`ptah_agent_spawn` with
`cli: 'codex'`, `ptah_agent_list`, `ptah_agent_read`, `ptah_agent_stop`) with
fixed arguments. Every spawn therefore passes the existing approval card and
owner checks. Ownership of status/result/cancel must be enforced by the host,
not by the prompt.

## Batches

| Batch | Scope | Executor | State |
| --- | --- | --- | --- |
| B1 | Router `pi-codex-commands.ts` + spec, wire into `pi-composition.ts` / `pi-command.ts`, gate hook in `pi-hooks.ts` | codex lane | done |
| B2 | Two whole-diff reviews (Claude subagent + antigravity lane), fixes, re-review | lanes | done |
| B3 | Commit, preflight, push, PR, CI | coordinator | planned |

Verification: `npm run verify -- --related -p ptah-electron`, then
`-t lint,typecheck -p ptah-electron` and the spec check
`npx tsc --noEmit -p apps/ptah-electron/tsconfig.spec.json`.

## Known limitations (accepted for P2)

- The `/codex:*` templates are instructions to the model. Host-enforced
  controls are the PiGate approval card, lane ownership checks and the
  read-only/auto-edit permission pairs in the lane tools. In `yolo` or
  `auto-edit` chat mode a prompt-injected model is not pinned to the template
  arguments by the host. A host-enforced turn constraint is a follow-up.
- The review gate is a reminder, not an automatic lane: on turn end with file
  changes (Pi edit, write and bash tools) it posts a notice to run
  `/codex:review`. The flag and notice are in memory only and reset when the
  worker is recreated after a crash.
- `/codex:setup` reports what `ptah_agent_list` shows for Codex; it cannot
  report the signed-in account name.
- Pi lanes (`cli: 'pi'`) do not get `/codex:*` (D-PI2 option a).
