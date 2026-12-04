# TASK_2026_2390_3e94 — Fix Kimi Code tier model mapping (#1587)

## Issue

#1587 "Kimi Code: no tier model mapping (treated as Claude CLI)". Reported against
`main @ c1d61977be` (2026-12-01), before #1586/#1587/#1588's text fix
(`16fb9729bc`, already on `main`) landed.

## What `16fb9729bc` already fixed (verified still correct on `main`)

- `connection-kind.ts`: `cliLoginName` / `nativeModelsNote` now name the connection's
  own CLI for a provider-session connection (`isProviderSessionProviderId`), instead
  of assuming Claude CLI. The Kimi Code connection drawer subtitle and the Models &
  Tiers tab's note text are correct today ("Kimi Code uses the model selected in the
  Kimi Code CLI..."). Covered by `models-tiers-tab.component.spec.ts` and
  `connection-kind.spec.ts` — ran both locally, 29/29 pass.
- `models-tiers-tab.component.ts`'s `tiersApply` (the function the issue quotes as
  root cause, `authMode !== 'cli'` hides the tab) is unchanged, and correctly so: this
  tab writes the **`mainAgent`** tier scope, which only ever feeds
  `ANTHROPIC_DEFAULT_{OPUS,SONNET,HAIKU}_MODEL` env vars for the Claude-SDK /
  env-proxy routing path (`workspace-provider-profile-resolver.ts:applyProviderTiers`,
  `provider-models.service.ts:applyPersistedTiers`). A provider-session connection
  (`kimi-cli`, `grok-cli`, `copilot-cli`, `antigravity-cli`, `opencode-cli`) never runs
  through that path — `provider-auth-resolver.ts` throws
  `providerSessionNativeRuntimeRequired` for it before any tier is read. Showing a
  tier picker there would silently do nothing, so hiding it is correct, and is
  consistent across all 5 provider-session connections (not just Kimi).

## Real remaining root cause (confirmed by live ACP probe against installed Kimi CLI v2.8.1)

`libs/backend/acp-runtime/src/lib/profiles/kimi-acp-profile.ts` declares no
`sessionConfig`, so `createAcpSession`
(`libs/backend/acp-runtime/src/lib/acp-session-runtime.ts:1147`) always calls
`applyConfigEntries(conn, id, profile.sessionConfig?.(sessionOptions) ?? [])` with an
EMPTY array for Kimi. Any model a Ptah CLI agent instance's tier mapping
(`cliAgent` scope, `ptah-cli-registry.ts:resolveEffectiveTiers`, set through
`cli-tier-mapping-modal.component.ts`) resolves for a lane's `modelTier` is computed
and passed as `options.model`, then silently dropped — Kimi always runs its own
currently-selected model, exactly the bug's "Lane spawns with `modelTier`... use the
mapped model" expectation failing.

This was previously left unimplemented deliberately (profile doc comment: "Kimi's ACP
notification shapes beyond mode list are undocumented, and a wrong guess here is worse
than reporting nothing" — no live fixture existed).

Live probe today (`.ptah/tmp/acp-probe.mjs`, `kimi acp` v2.8.1, `initialize` +
`session/new`) shows `session/new.configOptions` DOES advertise a `model` config
option, matching the shape every other ACP profile (`grok`, `antigravity`, `copilot`)
already drives through `sessionConfig`:

```json
{
  "type": "select", "id": "model", "name": "Model", "category": "model",
  "currentValue": "kimi-code/kimi-for-coding",
  "options": [
    { "value": "kimi-code/kimi-for-coding", "name": "K2.8 Preview" },
    { "value": "kimi-code/kimi-for-coding-highspeed", "name": "K2.7 Code Highspeed" },
    { "value": "kimi-code/k3", "name": "K3" },
    { "value": "kimi-code/k3-256k", "name": "K3-256k" },
    { "value": "kimi-code/k3.1-pro", "name": "K3.1 Pro" },
    { "value": "kimi-code/k3.1-pro-highspeed", "name": "K3.1 Pro Highspeed 2x Usage Cost" }
  ]
}
```

(It also advertises `id: "thinking"` / `category: "thought_level"` with only
`low|high|max`, and `id: "mode"`, already handled generically through ACP session
modes. Effort/"thinking" wiring is out of scope for #1587 — that issue is about model
tier mapping only — and left for a follow-up so this fix stays minimal.)

## Plan

1. Add `sessionConfig` to `kimiAcpProfile`, forwarding `options.model` as
   `{ configId: 'model', value: options.model, binding: true }` (binding: true matches
   grok/antigravity — a model Kimi rejects fails the turn instead of silently running
   on another model). No change to `reasoningEffort` handling (out of scope).
2. Update the profile's doc comment to record the live probe finding instead of the
   "no sessionConfig" assumption.
3. Update `kimi-acp-profile.spec.ts`: the existing "declares no unverified vendor
   surface" test asserts `sessionConfig` is `undefined` — replace with a `sessionConfig`
   describe block mirroring `grok-acp-profile.spec.ts` (sets model when present, binding
   true; empty array when no model).
4. No frontend change: `tiersApply`/`connection-kind.ts` stay as-is (correct). The
   `cliAgent`-scope per-instance tier mapping UI (`cli-tier-mapping-modal.component.ts`,
   reached from the orchestration matrix) already has no provider-session gate, so once
   the backend honors the resolved model, the existing UI flow works end to end with no
   UI change needed.

## Scope / projects touched

`backend-acp-runtime` only (`libs/backend/acp-runtime`). No Electron renderer or
frontend change needed; `cli-agent-runtime` (`ptah-cli-registry.ts`,
`kimi-cli.adapter.ts`) is unchanged — it already forwards `options.model` into
`runSdk`/`createProviderSessionLaneHandle`, the ACP profile was the only piece
dropping it.
