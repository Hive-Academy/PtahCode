# TASK_2026_2354_c0a1 — Copilot through official `copilot --acp` (program P1)

Program: TASK_2026_2337_6d89 (replace provider internal API calls). Branch `fix/copilot-acp-official`.

## Owner decisions that apply

1. Copilot: convert to the official `copilot --acp` agent. Remove the translation proxy,
   `copilot_internal` token exchange, the first-party OAuth client ID (`Iv1.b507a08c87ecfe98`)
   and every `hosts.json` / `apps.json` read or write.
2. Copilot stays selectable as the MAIN CHAT provider, over ACP, the same way as Antigravity
   (provider-session profile + registry entry with no base URL, no proxy, no API key; the CLI's own
   sign-in is the credential), and is admitted in `ELECTRON_PROVIDER_SESSION_PROFILES`.
   Copilot is also a CLI lane (`copilot --acp`).
3. Usage (program decision 5): an official zero-model-turn pre-session probe only if one exists;
   never a billed "/usage" prompt. Live ACP session usage (`PromptResponse.usage`,
   `usage_update`) and 429/quota errors feed the ledger. Record the raw shapes in the PR body.
   The shared ledger fix in `lane-limit-lookup.service.ts` belongs to P2's follow-up PR: do not
   edit that file here.
4. A retired provider id must fail closed before any key read (existing guard in
   `provider-auth-resolver.ts`, see the `moonshot`/`kimi-code` specs). Add a spec for the retired
   Copilot id(s).

## Inputs

- `input/replacement-google-github-kimi-xai.md`: Findings 3, 4, 5 (Copilot).
- `input/google-github-cursor-kimi-xai.md`: the audit (what and where).
- Reference implementation for the same conversion: P2 (Kimi), branch `fix/kimi-acp-official`
  (`kimiAcpProfile`, `KimiCliAdapter`, provider-session entry, Electron gate).

## Known constraints

- The Copilot CLI is not installed on this machine, so no real `copilot --acp` turn can run.
  The PR marks the live check as not run.
- Slow disk, low RAM: lanes run focused checks only.

## Files owned by another live task

TASK_2026_2354_d7a8 (feat/auto-lane-routing) edits `cli-agent-runtime`
`agent-process-manager.service.ts` (spawn result routing) and `lane-completion-outcome.ts`, and
`libs/shared` `agent-process.types.ts` and `rpc-agents.types.ts`. Batches A and B keep changes in
these files minimal (registration or rate-limit seams only), and list each hunk in their report so
the coordinator can tell that task.

## Batch C carry-over (from batch A)

- `ProviderAuthResolver.resolve('')` returns null at about lines 169–171, before the
  unknown-provider guard. A saved active `github-copilot` selection therefore does not throw.
  Batch C fixes the inherited / same-as-active retired-id path before the early returns, and
  updates the old Copilot OAuth tests in `provider-auth-resolver.spec.ts`. P2 (Kimi) was asked to
  check the same path for `kimi-code`. If P2 lands a generic fix first, batch C only adds its spec.
- `copilotPermission` host flag (from batch B): batch B removed the Electron line in
  `apps/ptah-electron/src/rpc-host-profile.ts:86` and the optional
  `WireAgentEventListenersOptions.copilotPermission` field. Batch C removes the required
  `copilotPermission` from `HostWiring` (`host-profile.ts:30`), its forward in
  `register-rpc-surface.ts:260`, and every other consumer of the flag it owns: cli-engine,
  worker-runtime and host fixtures. Integration checks pass only after this cleanup.

## Status

See `status.md`.
