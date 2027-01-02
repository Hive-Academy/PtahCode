# Context - TASK_2027_048_92ed

Program task for GitHub issue #2289, "Pi: first-class Codex, Unsloth and
Magnitude integrations". This program task has no PR branch of its own. Each
phase below is delivered by its own child task (`parent: TASK_2027_048_92ed`)
with its own branch and PR. Commit subjects and PR titles cite the child task
ID, never this program ID. Phase-table rules follow the orchestration skill's
`references/task-tracking.md`.

## User intent (settled scope)

- **Magnitude**: a provider for all surfaces (Pi, main chat, CLI lanes, bots,
  background roles) and managed by Ptah: detect install, start/stop
  `magnitude serve`, pull/load models, hardware fit, status and model list from
  `--json`. Install from settings only after explicit user confirmation (the
  official installer is a remote shell script); otherwise link to the docs. The
  network API key is stored like other provider keys and never shown to a model.
- **Unsloth**: available everywhere, with guided setup and health checks
  (reachable, key valid, model loaded), model list and picker, clear errors.
- **Codex in Pi**: pi-codex style. Codex CLI review and rescue run from inside a
  Pi session (`/codex:review`, `/codex:adversarial-review`, `/codex:rescue`,
  `/codex:status`, `/codex:result`, `/codex:cancel`, `/codex:setup`,
  `/codex:gate`), on the Codex binary and login Ptah already manages (no second
  login), with usage attributed to the Codex account that paid.
- Electron first. Keep `platform-cli` and `cli-engine` working. Small PRs per
  part.

## Starting point (verified)

- Pi has two model sources, `anthropic` and `unsloth-local`
  (`libs/backend/auth-providers/src/lib/auth/pi-model-source.ts:12-52`). The
  source id union is repeated in about 12 places (see implementation-plan.md).
- Pi loads no Pi extensions or packages: `packages: []`, `noExtensions`,
  `noSkills`, `disabledBuiltinExtensions: ['mcp']`
  (`apps/ptah-electron/src/di/pi/pi-worker.ts:525-592`), `PI_OFFLINE=1`
  (`apps/ptah-electron/src/di/pi/pi-protocol.ts:115-154`). There is no
  `pi install` path, so the npm `pi-codex` package cannot run today.
- Pi can already start CLI lanes (including `codex`) through the native lane
  tool and `AgentProcessManager.previewPiLane`
  (`apps/ptah-electron/src/di/pi/pi-tools.ts:385-398`,
  `libs/backend/cli-agent-runtime/src/lib/cli-agents/agent-process-manager.service.ts:528`).
  Codex lanes already carry the usage ref for attribution.
- Unsloth (`unsloth-studio`) is already a built-in Claude-SDK provider and is
  selectable in main chat, lanes, bots and background roles
  (`libs/shared/src/lib/providers/entries/unsloth-provider-entry.ts:14-28`,
  `libs/shared/src/lib/providers/background-role-matrix.ts:81`). What is missing
  is guided setup, a health check and clear errors.
- No Magnitude code exists anywhere.
- A prior survey (`.ptah/specs/TASK_2026_2549_3549/research-official-plugins.md:27-31`)
  rated every community Codex-for-Pi package "No. Use existing lane".

## Phases

| Phase | PR | State | Batches |
| --- | --- | --- | --- |
| P1 Unsloth setup and health (TASK_2027_049_93ca) | #2291 | in review | - |
| P2 Codex in Pi commands (child task TBD) | - | planned | - |
| P3 Magnitude provider entry (child task TBD) | - | planned | - |
| P4 Magnitude as a Pi source (child task TBD) | - | planned | - |
| P5 Magnitude management in settings (child task TBD) | - | planned | - |

Order: P1 and P2 are parallel-safe. P3 depends on P1 (it reuses the local
health contract). P4 and P5 depend on P3 and are parallel-safe with each other.
When a child task is created, replace "child task TBD" with its task ID.

## Open decisions (for the user)

See `implementation-plan.md` section "Open user decisions" (D-PI1 to D-PI6).
Recommendations are recorded there; the plan proceeds on the recommended
option unless the user chooses otherwise.
