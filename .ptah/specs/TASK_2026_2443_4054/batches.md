# Batches - TASK_2026_2443_4054

Total tasks: 63 | Batches: 63 | Complete: 0/63

Source: implementation-plan.md (Gate 2 rev 2, APPROVED), decisions.md D-12, D-13, D-14, D-21, D-22,
design-spec.md, parity-inventory.md. One PR (D-22): all Gemini batches (G*) commit first, then Codex (C*).
Each batch has one task; the brief is the lane prompt. Lanes run focused checks only; the coordinator
runs the inner loop listed per batch. Required Skills per brief: angular-developer for libs/frontend, else none.

## Plan validation

Status: PASSED WITH RISKS

Assumptions:

- Rebase check 1 (catalogue helper at `libs/shared/src/lib/providers/claude-connection-ids.ts:11-19`) — verified; rows added in G1b and C1b.
- Rebase check 2 (`sameStoredProvider` Claude-only) — verified; G1b asserts it stays false for native pairs.
- Rebase check 3 (#1764 merged) — verified (`codex-sign-in-mode.ts:6`, callers `main-agent-options.ts:82`, `provider-consumer-rows.ts:303`, `providers-settings.component.ts:458,771`); C6a takes the merged path.
- Rebase checks 4-5 (restored-session fixtures, plan :117, :249) — unverified; acceptance tests in G6b and C4e.
- Rebase check 6 (shared-host restart and consent, plan :201) — unverified; acceptance tests in C2a.

| Risk | Severity | Mitigation |
| --- | --- | --- |
| Hidden key fallback survives on a CLI path (D-12) | HIGH | G4a, G4b, G4e, G5a rewrite the inverted specs and assert zero slot reads with a throwing getter |
| Same file edited by two lanes | HIGH | Waves are file-disjoint (checked by script); files edited in more than one batch are in different waves with a dependency |
| Very large files exceed lane context (agent-process-manager 5085, rpc.types 4456, session-metadata-store 3513, sdk-query-options-builder 2940 lines) | MEDIUM | Briefs require reading only the cited ranges |
| Parallel lanes in one Nx project see each other's edits in `tsc` | MEDIUM | Lane `tsc` failures in files outside the write set are reported, not fixed; coordinator runs the inner loop after the wave |
| Codex home switch lost or wrong account billed | HIGH | C2a marker tests, C3c confirmation truth table, C4a-C4d admission at dispatch |
| Secret leakage | HIGH | Sentinel tests in G3a, G3b, G4e, C3b, C3c |

Edge cases:

- Both credentials saved on first launch, CLI selected — hint only, no switch (G8b, G8f; D-14).
- Restored session without seed fields — unresolved, repair offered (G6b, C4e).
- Unknown Codex home — store only, no activation (C2a, C3c, C6b).

## Plan drift (plan written before #1758/#1764 merged; checked on 4ac417cf42)

- No missing file: every modify path in the plan exists on this branch. No contract drift; no batch BLOCKED.
- `codexSignInLabels` caller in `provider-consumer-rows.ts` is at :296-303 (plan cites :274-281). C6a brief names the current lines.
- `codex-sign-in-mode.ts` has no spec; its behavior tests live in caller specs (C6a edits `main-agent-options.spec.ts`; G9a creates it).
- Specs the plan names that do not exist yet (created by their batch): `effective-route-method`, `provider-session-execution`, `ptah-cli-registry`, `gateway-native-resume-policy`, `main-agent-options`, `codex-native-runtime-refusal`, `interactive-login-methods`, `codex-chat-turn-stream`, `usage-attribution`.
- `E/phase-1-infra.ts` (G-COST) is read only: the plan says reuse.
- `H/connection-settings-methods.ts` (G-VIEW commands row) is edited once, in G3b.
- `S/providers/provider-registry.ts:693-699` (G-LANE native exclusion) is edited in G1a to keep the registry in one batch.

## Gates

- Gemini gate (`GEMINI`): after G9d — Gemini phase code-logic review on the combined G diff (reviewer family different from the implementers), `typecheck-templates`, Electron visual review (dark and light, design-spec §4.2 widths), Gemini release test at plan :170. Codex batches start only after it.
- Codex gate: after C6d and C6f — Codex phase code-logic review, `typecheck-templates`, Electron visual review incl. prototype screenshots, release acceptance at plan :378.
- Types/tests-only batches: G2e, G7e, C1d (no separate review when they stay test-only).
- Batches with Angular templates: G8c, G8d, G8e, G8f, G9a-G9e, C6a, C6d, C6e, C6f.
- No proposed capability removals. File moves (G8d, C6a) are replacements.

## Waves

Each wave is file-disjoint. At most 3 lanes at once. A batch starts only when its dependencies are COMPLETE.

| Wave | Batches |
|---|---|
| G-W1 | G1a |
| G-W2 | G1b || G2c || G2e |
| G-W3 | G2a || G2b || G2d |
| G-W4 | G3a || G4b || G6a |
| G-W5 | G3b || G3c || G3d |
| G-W6 | G4a || G4c || G4d |
| G-W7 | G4e || G5a || G7b |
| G-W8 | G5b || G5c || G6c |
| G-W9 | G6b || G7d || G8a || G4f |
| G-W10 | G7a || G7c || G8b |
| G-W11 | G7e || G8c || G8d |
| G-W12 | G8e || G9a || G9e || G8g |
| G-W13 | G8f || G9c || G9f |
| G-W14 | G9b |
| G-W15 | G9d |
| C-W1 | C1a |
| C-W1b | N1 (D-65, alone) |
| C-W2 | C1b || C1c || C2a |
| C-W3 | C1d || C2b || C3b |
| C-W4 | C3a |
| C-W5 | C3c || C4e |
| C-W6 | C4a || C4b || C4d |
| C-W7 | C4c || C5b || C5c |
| C-W8 | C5a || C5d || C6a |
| C-W9 | C6b || C6c || C6e (+ C3d follow-up, D-77) |
| C-W10 | C6d || C6f |

`GEMINI` = the Gemini slice gate: all G batches COMPLETE, Gemini phase review accepted, Electron visual review, Gemini release test (plan :170).

## Batch G1a: G-ID — COMPLETE

- Goal: Register `gemini-api` as a native provider-session descriptor; create native id guards and the API id -> slot map; keep native ids out of generic Ptah CLI instances (registry:693-699).
- Shape: contract
- Estimated weight (tokens): ~9k (estimated: cited line ranges + write files + 10% framing)
- Actual weight (lane tokens): pending
- Write set:
  - create: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/shared/src/lib/providers/native-connection-ids.ts`
  - create: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/shared/src/lib/providers/native-connection-ids.spec.ts`
  - modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/shared/src/lib/providers/entries/provider-session-provider-entries.ts`
  - modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/shared/src/lib/providers/provider-registry.ts`
  - modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/shared/src/lib/providers/provider-registry.spec.ts`
  - modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/shared/src/lib/providers/index.ts`
- Read set: plan rows :48, :52, :54, :102 and their anchors; S/providers/provider-registry.ts:240-340,630-700
- Contract excerpts: quoted in `brief-G1a.md`
- Verify (coordinator inner loop): `npm run verify -- --related -p @ptah-extension/shared` ; `npm run verify -- -t lint,typecheck -p @ptah-extension/shared`
- Acceptance: F1.4; parity 40,41,43: `isBuiltInProviderId('gemini-api')` true; `anthropic`/`anthropic-api` unchanged, no `claude-api`; `providerRuntimeFor('gemini-api')` is provider-session; profile antigravity; slot map `gemini-api -> antigravity` plus inverse.
- Angular templates: no
- Recommended executor: CLI lane, TypeScript backend implementation; tier/effort via ptah_route_decide
- Parallel-safe: yes (within its wave) | Execution mode: sequential (one lane)
- Fallback order: other family same capability -> same family other provider/model -> subagent
- Subagent reason: N/A | Review family: different from implementer
- Tasks: 1 | Depends on: none
- Phase: Gemini | Phase review: code-logic
- Brief: `brief-G1a.md` | Required Skills: none

### Task G1a.1 — IN_PROGRESS

- Plan reference: implementation-plan.md:48,52,54,102

## Batch G1b: G-ID — COMPLETE

- Goal: Catalogue row `gemini-api -> antigravity-cli`; widen closed connection literals; Gemini role-matrix cells.
- Shape: contract
- Estimated weight (tokens): ~8k (estimated: cited line ranges + write files + 10% framing)
- Actual weight (lane tokens): pending
- Write set:
  - modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/shared/src/lib/providers/claude-connection-ids.ts`
  - modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/shared/src/lib/providers/claude-connection-ids.spec.ts`
  - modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/shared/src/lib/types/ai-provider.types.ts`
  - modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/shared/src/lib/types/rpc/rpc-providers.types.ts`
  - modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/shared/src/lib/providers/background-role-matrix.ts`
  - modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/shared/src/lib/providers/background-role-matrix.spec.ts`
- Read set: plan rows :53, :56, :57 and their anchors; S/providers/claude-connection-ids.ts:1-44
- Contract excerpts: quoted in `brief-G1b.md`
- Verify (coordinator inner loop): `npm run verify -- --related -p @ptah-extension/shared` ; `npm run verify -- -t lint,typecheck -p @ptah-extension/shared`
- Acceptance: Rebase check 1: `toCatalogueProviderId('gemini-api')==='antigravity-cli'`. Rebase check 2: `sameStoredProvider('gemini-api','antigravity-cli')===false` (Claude-only symmetry kept). Gemini cells mirror Antigravity; parity 42.
- Angular templates: no
- Recommended executor: CLI lane, TypeScript backend implementation; tier/effort via ptah_route_decide
- Parallel-safe: yes (within its wave) | Execution mode: sequential (one lane)
- Fallback order: other family same capability -> same family other provider/model -> subagent
- Subagent reason: N/A | Review family: different from implementer
- Tasks: 1 | Depends on: G1a
- Phase: Gemini | Phase review: code-logic
- Brief: `brief-G1b.md` | Required Skills: none

### Task G1b.1 — PENDING

- Plan reference: implementation-plan.md:53,56,57

## Batch G2a: G-ID — COMPLETE

- Goal: Explicit native early exit for `gemini-api` in env resolution; refuse generic key/proxy/SDK/draft paths for native ids before any secret read.
- Shape: logic
- Estimated weight (tokens): ~10k (estimated: cited line ranges + write files + 10% framing)
- Actual weight (lane tokens): pending
- Write set:
  - modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/backend/auth-providers/src/lib/auth/provider-env-resolver.ts`
  - modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/backend/auth-providers/src/lib/auth/provider-env-resolver.spec.ts`
  - modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/backend/auth-providers/src/lib/auth/provider-auth-resolver.ts`
  - modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/backend/auth-providers/src/lib/auth/provider-proxy-pool.ts`
  - modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/backend/auth-providers/src/lib/auth/strategies/api-key.strategy.ts`
  - modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/backend/auth-providers/src/lib/auth/draft-verification.service.ts`
- Read set: plan rows :55 and their anchors
- Contract excerpts: quoted in `brief-G2a.md`
- Verify (coordinator inner loop): `npm run verify -- --related -p @ptah-extension/auth-providers` ; `npm run verify -- -t lint,typecheck -p @ptah-extension/auth-providers`
- Acceptance: Parity 43: `gemini-api` returns `emptyResolvedProviderEnv` with `env: {}`; zero SDK, proxy and secret calls (spies); Claude and other ids unchanged.
- Angular templates: no
- Recommended executor: CLI lane, TypeScript backend implementation; tier/effort via ptah_route_decide
- Parallel-safe: yes (within its wave) | Execution mode: sequential (one lane)
- Fallback order: other family same capability -> same family other provider/model -> subagent
- Subagent reason: N/A | Review family: different from implementer
- Tasks: 1 | Depends on: G1a, G1b
- Phase: Gemini | Phase review: code-logic
- Brief: `brief-G2a.md` | Required Skills: none

### Task G2a.1 — PENDING

- Plan reference: implementation-plan.md:55

## Batch G2b: G-ID — COMPLETE

- Goal: Catalogue-aware model lookup and role resolution for `gemini-api`; known-provider acceptance.
- Shape: logic
- Estimated weight (tokens): ~11k (estimated: cited line ranges + write files + 10% framing)
- Actual weight (lane tokens): pending
- Write set:
  - modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/backend/auth-providers/src/lib/provider-models.service.ts`
  - modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/backend/auth-providers/src/lib/provider-models.service.spec.ts`
  - modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/backend/auth-providers/src/lib/auth/workspace-llm-resolver.ts`
  - modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/backend/auth-providers/src/lib/auth/workspace-llm-resolver.spec.ts`
  - modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/backend/auth-providers/src/lib/auth/background-target-resolver.spec.ts`
  - modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/backend/auth-providers/src/lib/auth/active-provider-resolver.ts`
- Read set: plan rows :54, :56, :57 and their anchors; A/auth/background-target-resolver.ts:40-110
- Contract excerpts: quoted in `brief-G2b.md`
- Verify (coordinator inner loop): `npm run verify -- --related -p @ptah-extension/auth-providers` ; `npm run verify -- -t lint,typecheck -p @ptah-extension/auth-providers`
- Acceptance: F5.3, parity 42,100: offers under `gemini-api`, one discovery per catalogue, effort kept; `isKnownProvider` accepts `gemini-api` via target resolution; API ids exempt from quota collapse.
- Angular templates: no
- Recommended executor: CLI lane, TypeScript backend implementation; tier/effort via ptah_route_decide
- Parallel-safe: yes (within its wave) | Execution mode: sequential (one lane)
- Fallback order: other family same capability -> same family other provider/model -> subagent
- Subagent reason: N/A | Review family: different from implementer
- Tasks: 1 | Depends on: G1a, G1b
- Phase: Gemini | Phase review: code-logic
- Brief: `brief-G2b.md` | Required Skills: none

### Task G2b.1 — PENDING

- Plan reference: implementation-plan.md:54,56,57

## Batch G2c: G-ID — COMPLETE

- Goal: Agent SDK guards: native ids never reach SDK query building; key-owner invalidation compares native ids literally.
- Shape: logic
- Estimated weight (tokens): ~9k (estimated: cited line ranges + write files + 10% framing)
- Actual weight (lane tokens): pending
- Write set:
  - modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/backend/agent-sdk/src/lib/errors/auth-required.error.ts`
  - modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/backend/agent-sdk/src/lib/helpers/sdk-query-options-builder.ts`
  - modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/backend/agent-sdk/src/lib/helpers/sdk-query-runner.service.ts`
  - modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/backend/agent-sdk/src/lib/sdk-agent-adapter.ts`
- Read set: plan rows :53, :55 and their anchors
- Contract excerpts: quoted in `brief-G2c.md`
- Verify (coordinator inner loop): `npm run verify -- --related -p @ptah-extension/agent-sdk` ; `npm run verify -- -t lint,typecheck -p @ptah-extension/agent-sdk`
- Acceptance: No SDK query for `gemini-api`; catalogue equality at sdk-agent-adapter:174-175 limited to Claude; existing specs pass.
- Angular templates: no
- Recommended executor: CLI lane, TypeScript backend implementation; tier/effort via ptah_route_decide
- Parallel-safe: yes (within its wave) | Execution mode: sequential (one lane)
- Fallback order: other family same capability -> same family other provider/model -> subagent
- Subagent reason: N/A | Review family: different from implementer
- Tasks: 1 | Depends on: G1a
- Phase: Gemini | Phase review: code-logic
- Brief: `brief-G2c.md` | Required Skills: none

### Task G2c.1 — PENDING

- Plan reference: implementation-plan.md:53,55

## Batch G2d: G-ID, G-KEY — COMPLETE

- Goal: RPC validation and model RPCs for `gemini-api`; the `antigravity` slot rejects blank-as-delete (Gemini only); native ids rejected on generic key writes.
- Shape: logic
- Estimated weight (tokens): ~10k (estimated: cited line ranges + write files + 10% framing)
- Actual weight (lane tokens): pending
- Write set:
  - modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/backend/rpc-handlers/src/lib/handlers/auth-rpc.schema.ts`
  - modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/backend/rpc-handlers/src/lib/handlers/auth-rpc.schema.spec.ts`
  - modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/backend/rpc-handlers/src/lib/handlers/provider-rpc.handlers.ts`
  - modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/backend/rpc-handlers/src/lib/handlers/config-rpc.handlers.spec.ts`
  - modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/backend/rpc-handlers/src/lib/bots/bot-catalog-adapter.ts`
  - modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/backend/rpc-handlers/src/lib/services/lane-model-listing.adapter.ts`
- Read set: plan rows :54, :56, :70 and their anchors
- Contract excerpts: quoted in `brief-G2d.md`
- Verify (coordinator inner loop): `npm run verify -- --related -p @ptah-extension/rpc-handlers` ; `npm run verify -- -t lint,typecheck -p @ptah-extension/rpc-handlers`
- Acceptance: Parity 40,43: slots stay `antigravity`/`codex`; `codex` blank-as-delete unchanged; tier overrides through the catalogue helper; collisions rejected before mutation.
- Angular templates: no
- Recommended executor: CLI lane, TypeScript backend implementation; tier/effort via ptah_route_decide
- Parallel-safe: yes (within its wave) | Execution mode: sequential (one lane)
- Fallback order: other family same capability -> same family other provider/model -> subagent
- Subagent reason: N/A | Review family: different from implementer
- Tasks: 1 | Depends on: G1a, G1b
- Phase: Gemini | Phase review: code-logic
- Brief: `brief-G2d.md` | Required Skills: none

### Task G2d.1 — PENDING

- Plan reference: implementation-plan.md:54,56,70

## Batch G2e: G-ID — COMPLETE

- Goal: Scoped settings and custom-provider storage round-trip `gemini-api` and reject unknown values.
- Shape: test (tests/guards only)
- Estimated weight (tokens): ~6k (estimated: cited line ranges + write files + 10% framing)
- Actual weight (lane tokens): pending
- Write set:
  - modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/backend/settings-core/src/schema/provider-schema.ts`
  - modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/backend/settings-core/src/repositories/custom-provider-store.ts`
  - modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/backend/settings-core/src/repositories/custom-provider-store.spec.ts`
  - modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/backend/platform-core/src/file-settings-keys.ts`
- Read set: plan rows :53, :54 and their anchors
- Contract excerpts: quoted in `brief-G2e.md`
- Verify (coordinator inner loop): `npm run verify -- --related -p @ptah-extension/platform-core,@ptah-extension/settings-core` ; `npm run verify -- -t lint,typecheck -p @ptah-extension/platform-core,@ptah-extension/settings-core`
- Acceptance: Custom provider id `gemini-api` rejected; each scope round-trips the id; previous value kept on write failure.
- Angular templates: no
- Recommended executor: CLI lane, TypeScript backend implementation; tier/effort via ptah_route_decide
- Parallel-safe: yes (within its wave) | Execution mode: sequential (one lane)
- Fallback order: other family same capability -> same family other provider/model -> subagent
- Subagent reason: N/A | Review family: different from implementer
- Tasks: 1 | Depends on: G1a
- Phase: Gemini | Phase review: code-logic
- Brief: `brief-G2e.md` | Required Skills: none

### Task G2e.1 — PENDING

- Plan reference: implementation-plan.md:53,54

## Batch G3a: G-KEY, G-ACP — COMPLETE

- Goal: Create host-only native key access (trimmed retrieval by API id, status projection, credential revision, launch function); register for native hosts; extend safe status/route DTOs.
- Shape: contract
- Estimated weight (tokens): ~9k (estimated: cited line ranges + write files + 10% framing)
- Actual weight (lane tokens): pending
- Write set:
  - create: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/backend/auth-providers/src/lib/auth/native-api-key-access.ts`
  - create: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/backend/auth-providers/src/lib/auth/native-api-key-access.spec.ts`
  - modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/backend/auth-providers/src/lib/di/register.ts`
  - modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/shared/src/lib/types/rpc/rpc-auth.types.ts`
  - modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/shared/src/lib/types/rpc.types.ts`
- Read set: plan rows :65, :72, :80 and their anchors; A/di/register.ts:60-90
- Contract excerpts: quoted in `brief-G3a.md`
- Verify (coordinator inner loop): `npm run verify -- --related -p @ptah-extension/auth-providers,@ptah-extension/shared` ; `npm run verify -- -t lint,typecheck -p @ptah-extension/auth-providers,@ptah-extension/shared`
- Acceptance: Parity 53,55: no write on read; secret only in the host result type, never a renderer DTO; thrown sentinel absent from errors and logs; revision bumps on save/delete.
- Angular templates: no
- Recommended executor: CLI lane, TypeScript backend implementation; tier/effort via ptah_route_decide
- Parallel-safe: yes (within its wave) | Execution mode: sequential (one lane)
- Fallback order: other family same capability -> same family other provider/model -> subagent
- Subagent reason: N/A | Review family: different from implementer
- Tasks: 1 | Depends on: G1a, G2d
- Phase: Gemini | Phase review: code-logic
- Brief: `brief-G3a.md` | Required Skills: none

### Task G3a.1 — PENDING

- Plan reference: implementation-plan.md:65,72,80

## Batch G3b: G-KEY — COMPLETE

- Goal: Gemini key save/delete: trimmed nonblank, serialized per slot, invalidation on success; Codex save/login/delete unchanged until C-ACTION.
- Shape: logic
- Estimated weight (tokens): ~8k (estimated: cited line ranges + write files + 10% framing)
- Actual weight (lane tokens): pending
- Write set:
  - modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/backend/rpc-handlers/src/lib/handlers/auth/api-key-methods.ts`
  - modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/backend/rpc-handlers/src/lib/handlers/auth/api-key-methods.spec.ts`
  - modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/backend/rpc-handlers/src/lib/handlers/auth/connection-settings-methods.ts`
- Read set: plan rows :69, :70 and their anchors
- Contract excerpts: quoted in `brief-G3b.md`
- Verify (coordinator inner loop): `npm run verify -- --related -p @ptah-extension/rpc-handlers` ; `npm run verify -- -t lint,typecheck -p @ptah-extension/rpc-handlers`
- Acceptance: Parity 53,55,65,66,69: refusal returns a fixed safe error; failed delete re-reads; generic `providerApiKey` write gated for native ids; existing `codex` tests unchanged.
- Angular templates: no
- Recommended executor: CLI lane, TypeScript backend implementation; tier/effort via ptah_route_decide
- Parallel-safe: yes (within its wave) | Execution mode: sequential (one lane)
- Fallback order: other family same capability -> same family other provider/model -> subagent
- Subagent reason: N/A | Review family: different from implementer
- Tasks: 1 | Depends on: G3a
- Phase: Gemini | Phase review: code-logic
- Brief: `brief-G3b.md` | Required Skills: none

### Task G3b.1 — PENDING

- Plan reference: implementation-plan.md:69,70

## Batch G3c: G-KEY — COMPLETE

- Goal: Effective route and connection check branch on exact connection before profile status; separate agy install, CLI login and Gemini key evidence; deferred check allowed.
- Shape: logic
- Estimated weight (tokens): ~9k (estimated: cited line ranges + write files + 10% framing)
- Actual weight (lane tokens): pending
- Write set:
  - modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/backend/rpc-handlers/src/lib/handlers/auth/effective-route-method.ts`
  - create: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/backend/rpc-handlers/src/lib/handlers/auth/effective-route-method.spec.ts`
  - modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/backend/rpc-handlers/src/lib/handlers/connection-check.ts`
  - modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/backend/rpc-handlers/src/lib/handlers/connection-check.spec.ts`
- Read set: plan rows :71 and their anchors
- Contract excerpts: quoted in `brief-G3c.md`
- Verify (coordinator inner loop): `npm run verify -- --related -p @ptah-extension/rpc-handlers` ; `npm run verify -- -t lint,typecheck -p @ptah-extension/rpc-handlers`
- Acceptance: F1.2-4, F3, parity 96: one positive agy probe never connects both; late success cannot erase rejection; no pre-open paid prompt.
- Angular templates: no
- Recommended executor: CLI lane, TypeScript backend implementation; tier/effort via ptah_route_decide
- Parallel-safe: yes (within its wave) | Execution mode: sequential (one lane)
- Fallback order: other family same capability -> same family other provider/model -> subagent
- Subagent reason: N/A | Review family: different from implementer
- Tasks: 1 | Depends on: G3a
- Phase: Gemini | Phase review: code-logic
- Brief: `brief-G3c.md` | Required Skills: none

### Task G3c.1 — PENDING

- Plan reference: implementation-plan.md:71

## Batch G3d: G-KEY — COMPLETE

- Goal: Status readers split by connection: probes, cache, auth and LLM handlers, background eligibility facts.
- Shape: logic
- Estimated weight (tokens): ~9k (estimated: cited line ranges + write files + 10% framing)
- Actual weight (lane tokens): pending
- Write set:
  - modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/backend/rpc-handlers/src/lib/handlers/auth/auth-status-probes.ts`
  - modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/backend/rpc-handlers/src/lib/handlers/auth/auth-status-cache.ts`
  - modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/backend/rpc-handlers/src/lib/handlers/auth-rpc.handlers.ts`
  - modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/backend/rpc-handlers/src/lib/handlers/llm-rpc-app.handlers.ts`
  - modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/backend/rpc-handlers/src/lib/handlers/background-eligibility-facts.adapter.ts`
  - modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/backend/rpc-handlers/src/lib/handlers/background-eligibility-facts.adapter.spec.ts`
- Read set: plan rows :72 and their anchors
- Contract excerpts: quoted in `brief-G3d.md`
- Verify (coordinator inner loop): `npm run verify -- --related -p @ptah-extension/rpc-handlers` ; `npm run verify -- -t lint,typecheck -p @ptah-extension/rpc-handlers`
- Acceptance: Missing native host capability yields disabled status; a status read never supplies a credential to a CLI run.
- Angular templates: no
- Recommended executor: CLI lane, TypeScript backend implementation; tier/effort via ptah_route_decide
- Parallel-safe: yes (within its wave) | Execution mode: sequential (one lane)
- Fallback order: other family same capability -> same family other provider/model -> subagent
- Subagent reason: N/A | Review family: different from implementer
- Tasks: 1 | Depends on: G3a
- Phase: Gemini | Phase review: code-logic
- Brief: `brief-G3d.md` | Required Skills: none

### Task G3d.1 — PENDING

- Plan reference: implementation-plan.md:72

## Batch G4a: G-ACP — COMPLETE

- Goal: Pure billing basis by id (`api-key` only for `gemini-api`); preserve the id through provider-session execution.
- Shape: logic
- Estimated weight (tokens): ~8k (estimated: cited line ranges + write files + 10% framing)
- Actual weight (lane tokens): pending
- Write set:
  - modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/backend/auth-providers/src/lib/auth/workspace-provider-profile-resolver.ts`
  - modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/backend/auth-providers/src/lib/auth/workspace-provider-profile-resolver.spec.ts`
  - modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/backend/auth-providers/src/lib/auth/provider-session-execution.ts`
  - create: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/backend/auth-providers/src/lib/auth/provider-session-execution.spec.ts`
- Read set: plan rows :84 and their anchors
- Contract excerpts: quoted in `brief-G4a.md`
- Verify (coordinator inner loop): `npm run verify -- --related -p @ptah-extension/auth-providers` ; `npm run verify -- -t lint,typecheck -p @ptah-extension/auth-providers`
- Acceptance: `antigravity-cli` billing basis is never `api-key` even with a saved key (spec rewrite, not removal); conflicting profile/id pair rejected.
- Angular templates: no
- Recommended executor: CLI lane, TypeScript backend implementation; tier/effort via ptah_route_decide
- Parallel-safe: yes (within its wave) | Execution mode: sequential (one lane)
- Fallback order: other family same capability -> same family other provider/model -> subagent
- Subagent reason: N/A | Review family: different from implementer
- Tasks: 1 | Depends on: G3a
- Phase: Gemini | Phase review: code-logic
- Brief: `brief-G4a.md` | Required Skills: none

### Task G4a.1 — PENDING

- Plan reference: implementation-plan.md:84

## Batch G4b: G-ACP, G-LANE — COMPLETE

- Goal: ACP wire carries the credential kind from the id; Antigravity profile sanitizes env and adds `GEMINI_API_KEY` only for Gemini.
- Shape: logic
- Estimated weight (tokens): ~9k (estimated: cited line ranges + write files + 10% framing)
- Actual weight (lane tokens): pending
- Write set:
  - modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/backend/acp-runtime/src/lib/acp-provider-session-runtime.ts`
  - modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/backend/acp-runtime/src/lib/acp-vendor-profile.ts`
  - modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/backend/acp-runtime/src/lib/profiles/antigravity-acp-profile.ts`
  - modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/backend/acp-runtime/src/lib/profiles/antigravity-acp-profile.spec.ts`
- Read set: plan rows :87, :104 and their anchors
- Contract excerpts: quoted in `brief-G4b.md`
- Verify (coordinator inner loop): `npm run verify -- --related -p @ptah-extension/acp-runtime` ; `npm run verify -- -t lint,typecheck -p @ptah-extension/acp-runtime`
- Acceptance: Parity 76,77,78. REWRITE `antigravity-acp-profile.spec.ts:136-160`: inverted for `antigravity-cli`, positive cases kept for `gemini-api`. Inherited sentinel `GEMINI_API_KEY` stripped on CLI spawns.
- Angular templates: no
- Recommended executor: CLI lane, TypeScript backend implementation; tier/effort via ptah_route_decide
- Parallel-safe: yes (within its wave) | Execution mode: sequential (one lane)
- Fallback order: other family same capability -> same family other provider/model -> subagent
- Subagent reason: N/A | Review family: different from implementer
- Tasks: 1 | Depends on: G1a
- Phase: Gemini | Phase review: code-logic
- Brief: `brief-G4b.md` | Required Skills: none

### Task G4b.1 — PENDING

- Plan reference: implementation-plan.md:87,104

## Batch G4c: G-ACP — COMPLETE

- Goal: ACP session runtime requires advertised `gemini-api-key` and successful auth before API session work; CLI keeps `oauth-personal`.
- Shape: logic
- Estimated weight (tokens): ~8k (estimated: cited line ranges + write files + 10% framing)
- Actual weight (lane tokens): pending
- Write set:
  - modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/backend/provider-session-contracts/src/lib/provider-session.types.ts`
  - modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/backend/acp-runtime/src/lib/acp-session-runtime.ts`
  - modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/backend/acp-runtime/src/lib/acp-session-runtime.spec.ts`
- Read set: plan rows :87 and their anchors; Q/acp-session-runtime.ts:1100-1160
- Contract excerpts: quoted in `brief-G4c.md`
- Verify (coordinator inner loop): `npm run verify -- --related -p @ptah-extension/acp-runtime,@ptah-extension/provider-session-contracts` ; `npm run verify -- -t lint,typecheck -p @ptah-extension/acp-runtime,@ptah-extension/provider-session-contracts`
- Acceptance: Missing method = unsupported; timeout = unavailable; rejection marks this API revision rejected; no alternative auth attempt.
- Angular templates: no
- Recommended executor: CLI lane, TypeScript backend implementation; tier/effort via ptah_route_decide
- Parallel-safe: yes (within its wave) | Execution mode: sequential (one lane)
- Fallback order: other family same capability -> same family other provider/model -> subagent
- Subagent reason: N/A | Review family: different from implementer
- Tasks: 1 | Depends on: G4b
- Phase: Gemini | Phase review: code-logic
- Brief: `brief-G4c.md` | Required Skills: none

### Task G4c.1 — PENDING

- Plan reference: implementation-plan.md:87

## Batch G4d: G-ACP — COMPLETE

- Goal: Separate Gemini background binding: approval sink, runner, eligibility.
- Shape: logic
- Estimated weight (tokens): ~8k (estimated: cited line ranges + write files + 10% framing)
- Actual weight (lane tokens): pending
- Write set:
  - modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/backend/cli-agent-runtime/src/lib/background-run/background-approval-sink.ts`
  - modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/backend/cli-agent-runtime/src/lib/background-run/provider-session-background-runner.ts`
  - modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/backend/cli-agent-runtime/src/lib/background-run/provider-session-background-runner.spec.ts`
  - modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/backend/agent-sdk/src/lib/background-run/background-eligibility.service.ts`
- Read set: plan rows :88 and their anchors
- Contract excerpts: quoted in `brief-G4d.md`
- Verify (coordinator inner loop): `npm run verify -- --related -p @ptah-extension/agent-sdk,@ptah-extension/cli-agent-runtime` ; `npm run verify -- -t lint,typecheck -p @ptah-extension/agent-sdk,@ptah-extension/cli-agent-runtime`
- Acceptance: Parity 16,105: CLI role pin stays CLI; explicit Gemini role uses the id-gated key callback; missing runner or restricted tool mode denied before a prompt.
- Angular templates: no
- Recommended executor: CLI lane, TypeScript backend implementation; tier/effort via ptah_route_decide
- Parallel-safe: yes (within its wave) | Execution mode: sequential (one lane)
- Fallback order: other family same capability -> same family other provider/model -> subagent
- Subagent reason: N/A | Review family: different from implementer
- Tasks: 1 | Depends on: G4b, G3a
- Phase: Gemini | Phase review: code-logic
- Brief: `brief-G4d.md` | Required Skills: none

### Task G4d.1 — PENDING

- Plan reference: implementation-plan.md:88

## Batch G4e: G-ACP — COMPLETE

- Goal: Open request threads seed id and an id-gated launch callback; Electron composition reads the `antigravity` slot only for `gemini-api`; pool/attach/prewarm keys include id and revision.
- Shape: logic
- Estimated weight (tokens): ~10k (estimated: cited line ranges + write files + 10% framing)
- Actual weight (lane tokens): pending
- Write set:
  - modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/backend/rpc-handlers/src/lib/chat/provider-session-host/provider-session-open-request.ts`
  - modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/backend/rpc-handlers/src/lib/chat/provider-session-host/provider-session-open-request.spec.ts`
  - modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/backend/rpc-handlers/src/lib/chat/provider-session-host/provider-session-chat-host-ports.ts`
  - modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/apps/ptah-electron/src/di/provider-session-composition.ts`
  - modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/apps/ptah-electron/src/di/provider-session-composition.spec.ts`
- Read set: plan rows :85, :86, :88, :90 and their anchors
- Contract excerpts: quoted in `brief-G4e.md`
- Verify (coordinator inner loop): `npm run verify -- --related -p ptah-electron,@ptah-extension/rpc-handlers` ; `npm run verify -- -t lint,typecheck -p ptah-electron,@ptah-extension/rpc-handlers`
- Acceptance: Parity 14,77. REWRITE `provider-session-open-request.spec.ts:107-131` and matching composition expectations: inverted for `antigravity-cli`, positive injection kept for `gemini-api`. A throwing getter proves zero slot reads for CLI; same-model opens do not share a pool entry.
- Angular templates: no
- Recommended executor: CLI lane, TypeScript backend implementation; tier/effort via ptah_route_decide
- Parallel-safe: yes (within its wave) | Execution mode: sequential (one lane)
- Fallback order: other family same capability -> same family other provider/model -> subagent
- Subagent reason: N/A | Review family: different from implementer
- Tasks: 1 | Depends on: G4a, G4c, G4d
- Phase: Gemini | Phase review: code-logic
- Brief: `brief-G4e.md` | Required Skills: none

### Task G4e.1 — PENDING

- Plan reference: implementation-plan.md:85,86,88,90

## Batch G4f: G-ACP — COMPLETE

- Goal: Retire warm `gemini-api` pool entries after a Gemini key save or delete (added by the coordinator, D-37).
- Shape: logic
- Estimated weight (tokens): ~10k (estimated)
- Actual weight (lane tokens): pending
- Write set:
  - modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/backend/auth-providers/src/lib/auth/native-api-key-access.ts`
  - modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/backend/auth-providers/src/lib/auth/native-api-key-access.spec.ts`
  - modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/backend/rpc-handlers/src/lib/chat/provider-session-host/provider-session-pool.ts`
  - modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/backend/rpc-handlers/src/lib/chat/provider-session-host/provider-session-pool.spec.ts`
  - modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/apps/ptah-electron/src/di/provider-session-composition.ts`
  - modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/apps/ptah-electron/src/di/provider-session-composition.spec.ts`
- Read set: plan rows :70, :85, :86 and the ranges named in `brief-G4f.md`
- Contract excerpts: quoted in `brief-G4f.md`
- Verify (coordinator inner loop): `npm run verify -- --related -p @ptah-extension/auth-providers,@ptah-extension/rpc-handlers,ptah-electron` ; `npm run verify -- -t lint,typecheck -p @ptah-extension/auth-providers,@ptah-extension/rpc-handlers,ptah-electron`
- Acceptance: Plan :70 "retires warm API sessions": idle stale `gemini-api` entry closes on key change; busy entry closes after its turn; CLI and other entries untouched; next send resumes with the new key.
- Angular templates: no
- Recommended executor: CLI lane, TypeScript backend implementation
- Parallel-safe: yes (within its wave) | Execution mode: sequential (one lane)
- Fallback order: other family same capability -> same family other provider/model -> subagent
- Subagent reason: N/A | Review family: different from implementer
- Tasks: 1 | Depends on: G3a, G4e
- Phase: Gemini | Phase review: code-logic
- Brief: `brief-G4f.md` | Required Skills: none

### Task G4f.1 — COMPLETE

- Plan reference: implementation-plan.md:70,85,86

## Batch G5a: G-LANE — COMPLETE

- Goal: Standalone agy lane: bare system lane = `antigravity-cli` with zero key reads; only explicit `gemini-api` receives the host key.
- Shape: logic
- Estimated weight (tokens): ~9k (estimated: cited line ranges + write files + 10% framing)
- Actual weight (lane tokens): pending
- Write set:
  - modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/shared/src/lib/types/agent-process.types.ts`
  - modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/backend/cli-agent-runtime/src/lib/cli-agents/cli-adapters/cli-adapter.interface.ts`
  - modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/backend/cli-agent-runtime/src/lib/cli-agents/cli-adapters/antigravity-cli.adapter.ts`
  - modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/backend/cli-agent-runtime/src/lib/cli-agents/cli-adapters/antigravity-cli.adapter.acp.spec.ts`
  - modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/backend/cli-agent-runtime/src/lib/cli-agents/cli-detection.service.ts`
- Read set: plan rows :100, :101, :104 and their anchors
- Contract excerpts: quoted in `brief-G5a.md`
- Verify (coordinator inner loop): `npm run verify -- --related -p @ptah-extension/cli-agent-runtime,@ptah-extension/shared` ; `npm run verify -- -t lint,typecheck -p @ptah-extension/cli-agent-runtime,@ptah-extension/shared`
- Acceptance: D-13, parity 15,78. REWRITE `antigravity-cli.adapter.acp.spec.ts:415-424`: inverted for `antigravity-cli`, kept for `gemini-api`.
- Angular templates: no
- Recommended executor: CLI lane, TypeScript backend implementation; tier/effort via ptah_route_decide
- Parallel-safe: yes (within its wave) | Execution mode: sequential (one lane)
- Fallback order: other family same capability -> same family other provider/model -> subagent
- Subagent reason: N/A | Review family: different from implementer
- Tasks: 1 | Depends on: G4b, G3a
- Phase: Gemini | Phase review: code-logic
- Brief: `brief-G5a.md` | Required Skills: none

### Task G5a.1 — PENDING

- Plan reference: implementation-plan.md:100,101,104

## Batch G5b: G-LANE — COMPLETE

- Goal: Thread the native connection field through spawn and resume; keep native ids out of the Ptah CLI registry.
- Shape: logic
- Estimated weight (tokens): ~12k (estimated: cited line ranges + write files + 10% framing)
- Actual weight (lane tokens): pending
- Write set:
  - modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/backend/cli-agent-runtime/src/lib/cli-agents/agent-process-manager.service.ts`
  - modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/backend/cli-agent-runtime/src/lib/cli-agents/agent-process-manager.service.spec.ts`
  - modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/backend/cli-agent-runtime/src/lib/cli-agents/messaging/agent-lane-resume.service.ts`
  - modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/backend/cli-agent-runtime/src/lib/cli-agents/messaging/agent-lane-resume.service.spec.ts`
  - modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/backend/cli-agent-runtime/src/lib/ptah-cli/ptah-cli-registry.ts`
  - create: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/backend/cli-agent-runtime/src/lib/ptah-cli/ptah-cli-registry.spec.ts`
  - modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/backend/cli-agent-runtime/src/lib/wiring/agent-events.ts` (added in-wave, D-38)
  - modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/backend/cli-agent-runtime/src/lib/wiring/agent-events.spec.ts` (added in-wave, D-38)
- Read set: plan rows :101, :102, :104 and their anchors
- Contract excerpts: quoted in `brief-G5b.md`
- Verify (coordinator inner loop): `npm run verify -- --related -p @ptah-extension/cli-agent-runtime` ; `npm run verify -- -t lint,typecheck -p @ptah-extension/cli-agent-runtime`
- Acceptance: Parity 106: bare, explicit API, resumed, unsupported, inherited and malicious override inputs; changed resume binding rejected.
- Angular templates: no
- Recommended executor: CLI lane, TypeScript backend implementation; tier/effort via ptah_route_decide
- Parallel-safe: yes (within its wave) | Execution mode: sequential (one lane)
- Fallback order: other family same capability -> same family other provider/model -> subagent
- Subagent reason: N/A | Review family: different from implementer
- Tasks: 1 | Depends on: G5a
- Phase: Gemini | Phase review: code-logic
- Brief: `brief-G5b.md` | Required Skills: none

### Task G5b.1 — COMPLETE

- Plan reference: implementation-plan.md:101,102,104

## Batch G5c: G-LANE — COMPLETE

- Goal: MCP agent tool surface accepts the narrowed native connection field; rejects cross-family ids and env/key overrides.
- Shape: logic
- Estimated weight (tokens): ~8k (estimated: cited line ranges + write files + 10% framing)
- Actual weight (lane tokens): pending
- Write set:
  - modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-core/agent-spawn-args.schema.ts`
  - modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-stdio/agent-tool.dispatcher.ts`
  - modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/backend/vscode-lm-tools/src/lib/code-execution/namespace-builders/agent-namespace.builder.ts`
- Read set: plan rows :101 and their anchors
- Contract excerpts: quoted in `brief-G5c.md`
- Verify (coordinator inner loop): `npm run verify -- --related -p @ptah-extension/vscode-lm-tools` ; `npm run verify -- -t lint,typecheck -p @ptah-extension/vscode-lm-tools`
- Acceptance: Untrusted env/key override rejected; no silent downgrade.
- Angular templates: no
- Recommended executor: CLI lane, TypeScript backend implementation; tier/effort via ptah_route_decide
- Parallel-safe: yes (within its wave) | Execution mode: sequential (one lane)
- Fallback order: other family same capability -> same family other provider/model -> subagent
- Subagent reason: N/A | Review family: different from implementer
- Tasks: 1 | Depends on: G5a
- Phase: Gemini | Phase review: code-logic
- Brief: `brief-G5c.md` | Required Skills: none

### Task G5c.1 — COMPLETE

- Plan reference: implementation-plan.md:101

## Batch G6a: G-RESUME — COMPLETE

- Goal: Pure directional `resolveNativeSessionProvider`; explicit non-secret credential kind on new sessions.
- Shape: contract
- Estimated weight (tokens): ~7k (estimated: cited line ranges + write files + 10% framing)
- Actual weight (lane tokens): pending
- Write set:
  - create: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/shared/src/lib/providers/native-session-restore.ts`
  - create: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/shared/src/lib/providers/native-session-restore.spec.ts`
  - modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/shared/src/lib/types/session-runtime.types.ts`
  - modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/shared/src/lib/types/session-runtime.schemas.ts`
  - modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/shared/src/lib/providers/index.ts`
- Read set: plan rows :110, :114, :117 and their anchors
- Contract excerpts: quoted in `brief-G6a.md`
- Verify (coordinator inner loop): `npm run verify -- --related -p @ptah-extension/shared` ; `npm run verify -- -t lint,typecheck -p @ptah-extension/shared`
- Acceptance: Parity 101,112: `antigravity-cli` + `antigravity` + `api-key` -> `gemini-api`; confirmed CLI stays CLI; contradictory evidence = typed repair reason; Claude reconciliation untouched.
- Angular templates: no
- Recommended executor: CLI lane, TypeScript backend implementation; tier/effort via ptah_route_decide
- Parallel-safe: yes (within its wave) | Execution mode: sequential (one lane)
- Fallback order: other family same capability -> same family other provider/model -> subagent
- Subagent reason: N/A | Review family: different from implementer
- Tasks: 1 | Depends on: G1a, G1b
- Phase: Gemini | Phase review: code-logic
- Brief: `brief-G6a.md` | Required Skills: none

### Task G6a.1 — PENDING

- Plan reference: implementation-plan.md:110,114,117

## Batch G6b: G-RESUME — COMPLETE

- Goal: Metadata store and chat restore read through the projection; writes match the original immutable binding.
- Shape: logic
- Estimated weight (tokens): ~12k (estimated: cited line ranges + write files + 10% framing)
- Actual weight (lane tokens): pending
- Write set:
  - modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/backend/agent-sdk/src/lib/session-metadata-store.ts`
  - modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/backend/agent-sdk/src/lib/session-metadata-store.spec.ts`
  - modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/backend/rpc-handlers/src/lib/chat/session/chat-runtime-profile.service.ts`
  - modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/backend/rpc-handlers/src/lib/chat/session/chat-runtime-profile.service.spec.ts`
  - modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/backend/rpc-handlers/src/lib/chat/session/chat-carry-over.service.ts`
  - modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/backend/rpc-handlers/src/lib/chat/session/chat-carry-over.service.spec.ts`
  - modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/backend/agent-sdk/src/lib/wiring/session-runtime-identity-cache.ts` (added in-wave, D-40)
  - modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/backend/agent-sdk/src/lib/wiring/session-runtime-identity-cache.spec.ts` (added in-wave, D-40)
- Read set: plan rows :114, :115, :117, :119 and their anchors
- Contract excerpts: quoted in `brief-G6b.md`
- Verify (coordinator inner loop): `npm run verify -- --related -p @ptah-extension/agent-sdk,@ptah-extension/rpc-handlers` ; `npm run verify -- -t lint,typecheck -p @ptah-extension/agent-sdk,@ptah-extension/rpc-handlers`
- Acceptance: Rebase checks 4-5 as tests: replay saved fixtures with and without seed fields, restore twice, zero settings or migration writes; a new CLI session round-trips unambiguously.
- Angular templates: no
- Recommended executor: CLI lane, TypeScript backend implementation; tier/effort via ptah_route_decide
- Parallel-safe: yes (within its wave) | Execution mode: sequential (one lane)
- Fallback order: other family same capability -> same family other provider/model -> subagent
- Subagent reason: N/A | Review family: different from implementer
- Tasks: 1 | Depends on: G6a, G4e
- Phase: Gemini | Phase review: code-logic
- Brief: `brief-G6b.md` | Required Skills: none

### Task G6b.1 — COMPLETE

- Plan reference: implementation-plan.md:114,115,117,119

## Batch G6c: G-RESUME — COMPLETE

- Goal: Gateway resume policy and provider-session execution use the projected clone.
- Shape: logic
- Estimated weight (tokens): ~6k (estimated: cited line ranges + write files + 10% framing)
- Actual weight (lane tokens): pending
- Write set:
  - modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/backend/gateway-chat-bridge/src/lib/gateway-native-resume-policy.ts`
  - create: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/backend/gateway-chat-bridge/src/lib/gateway-native-resume-policy.spec.ts`
  - modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/backend/auth-providers/src/lib/auth/provider-session-execution.ts`
  - modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/backend/auth-providers/src/lib/auth/provider-session-execution.spec.ts`
- Read set: plan rows :115, :119 and their anchors
- Contract excerpts: quoted in `brief-G6c.md`
- Verify (coordinator inner loop): `npm run verify -- --related -p @ptah-extension/auth-providers,@ptah-extension/gateway-chat-bridge` ; `npm run verify -- -t lint,typecheck -p @ptah-extension/auth-providers,@ptah-extension/gateway-chat-bridge`
- Acceptance: Changed home, profile or workspace, or an unavailable credential, blocks resume; no implicit new session.
- Angular templates: no
- Recommended executor: CLI lane, TypeScript backend implementation; tier/effort via ptah_route_decide
- Parallel-safe: yes (within its wave) | Execution mode: sequential (one lane)
- Fallback order: other family same capability -> same family other provider/model -> subagent
- Subagent reason: N/A | Review family: different from implementer
- Tasks: 1 | Depends on: G6a, G4a
- Phase: Gemini | Phase review: code-logic
- Brief: `brief-G6c.md` | Required Skills: none

### Task G6c.1 — COMPLETE

- Plan reference: implementation-plan.md:115,119

## Batch G7a: G-COST — COMPLETE

- Goal: Charge API turns only with the launch-bound owner; CLI keeps covered value.
- Shape: logic
- Estimated weight (tokens): ~11k (estimated: cited line ranges + write files + 10% framing)
- Actual weight (lane tokens): pending
- Write set:
  - modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/backend/agent-sdk/src/lib/provider-session/provider-session-turn-stream.ts`
  - modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/backend/agent-sdk/src/lib/provider-session/provider-session-usage-ledger.ts`
  - modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/backend/agent-sdk/src/lib/provider-session/provider-session-usage-ledger.spec.ts`
  - modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/backend/agent-sdk/src/lib/provider-session/provider-session-usage-capture.ts`
  - modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/backend/agent-sdk/src/lib/provider-session/provider-session-usage-capture.spec.ts`
  - modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/shared/src/lib/utils/pricing.utils.ts`
  - modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/apps/ptah-electron/src/di/provider-session-composition.ts` (added, D-41; after G4f)
  - modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/apps/ptah-electron/src/di/provider-session-composition.spec.ts` (added, D-41; after G4f)
  - modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/backend/cli-agent-runtime/src/lib/background-run/provider-session-background-runner.ts` (added in-wave, D-44)
  - modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/backend/cli-agent-runtime/src/lib/background-run/provider-session-background-runner.spec.ts` (added in-wave, D-44)
  - modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/backend/agent-sdk/src/index.ts` (added in-wave, D-44)
- Read set: plan rows :129, :134 and their anchors
- Contract excerpts: quoted in `brief-G7a.md`
- Verify (coordinator inner loop): `npm run verify -- --related -p @ptah-extension/agent-sdk,@ptah-extension/shared` ; `npm run verify -- -t lint,typecheck -p @ptah-extension/agent-sdk,@ptah-extension/shared`
- Acceptance: Parity 112,113: one charge per actual API turn, zero for covered value; missing price = unpriced.
- Angular templates: no
- Recommended executor: CLI lane, TypeScript backend implementation; tier/effort via ptah_route_decide
- Parallel-safe: yes (within its wave) | Execution mode: sequential (one lane)
- Fallback order: other family same capability -> same family other provider/model -> subagent
- Subagent reason: N/A | Review family: different from implementer
- Tasks: 1 | Depends on: G4e, G6b
- Phase: Gemini | Phase review: code-logic
- Brief: `brief-G7a.md` | Required Skills: none

### Task G7a.1 — COMPLETE

- Plan reference: implementation-plan.md:129,134

## Batch G7b: G-COST — COMPLETE

- Goal: Gemini spend owner from the launch-bound key; family mapping at the reporting boundary.
- Shape: logic
- Estimated weight (tokens): ~9k (estimated: cited line ranges + write files + 10% framing)
- Actual weight (lane tokens): pending
- Write set:
  - modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/backend/auth-providers/src/lib/quota/provider-owner.resolver.ts`
  - modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/backend/auth-providers/src/lib/quota/provider-owner.resolver.spec.ts`
  - modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/backend/auth-providers/src/lib/quota/plan-credential.source.ts`
  - modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/shared/src/lib/providers/usage-attribution.ts`
  - create: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/shared/src/lib/providers/usage-attribution.spec.ts`
- Read set: plan rows :130, :132 and their anchors
- Contract excerpts: quoted in `brief-G7b.md`
- Verify (coordinator inner loop): `npm run verify -- --related -p @ptah-extension/auth-providers,@ptah-extension/shared` ; `npm run verify -- -t lint,typecheck -p @ptah-extension/auth-providers,@ptah-extension/shared`
- Acceptance: Parity 117,118: `credentialOwnerKey('gemini-api', key)`; replacement does not move spend; no secret or prefix in labels.
- Angular templates: no
- Recommended executor: CLI lane, TypeScript backend implementation; tier/effort via ptah_route_decide
- Parallel-safe: yes (within its wave) | Execution mode: sequential (one lane)
- Fallback order: other family same capability -> same family other provider/model -> subagent
- Subagent reason: N/A | Review family: different from implementer
- Tasks: 1 | Depends on: G3a
- Phase: Gemini | Phase review: code-logic
- Brief: `brief-G7b.md` | Required Skills: none

### Task G7b.1 — PENDING

- Plan reference: implementation-plan.md:130,132

## Batch G7c: G-COST — COMPLETE

- Goal: Lane completion and plan-limit owner discovery emit a distinct spend-only Gemini entry.
- Shape: logic
- Estimated weight (tokens): ~11k (estimated: cited line ranges + write files + 10% framing)
- Actual weight (lane tokens): pending
- Write set:
  - modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/backend/cli-agent-runtime/src/lib/cli-agents/lane-completion-outcome.ts`
  - modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/backend/cli-agent-runtime/src/lib/cli-agents/lane-completion-outcome.spec.ts`
  - modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/backend/cli-agent-runtime/src/lib/cli-agents/limits/lane-owner.resolver.ts`
  - modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/backend/cli-agent-runtime/src/lib/cli-agents/limits/plan-limit-owner-discovery.service.ts`
  - modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/backend/cli-agent-runtime/src/lib/cli-agents/limits/plan-limit-owner-discovery.service.spec.ts`
  - modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/backend/cli-agent-runtime/src/lib/cli-agents/cli-adapters/antigravity-cli.adapter.ts` (added in-wave, D-43)
  - modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/backend/cli-agent-runtime/src/lib/cli-agents/cli-adapters/antigravity-cli.adapter.acp.spec.ts` (added in-wave, D-43)
  - modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/backend/cli-agent-runtime/src/lib/cli-agents/cli-adapters/cli-adapter.interface.ts` (added in-wave, D-43)
  - modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/backend/cli-agent-runtime/src/lib/cli-agents/cli-detection.service.ts` (added in-wave, D-43)
  - modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/backend/cli-agent-runtime/src/lib/cli-agents/agent-process-manager.service.ts` (added in-wave, D-43)
  - modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/backend/cli-agent-runtime/src/lib/cli-agents/agent-process-manager.service.spec.ts` (added in-wave, D-43)
  - modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/backend/cli-agent-runtime/src/lib/cli-agents/limits/lane-limit-lookup.service.ts` (added in-wave, D-43)
  - modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/backend/cli-agent-runtime/src/lib/cli-agents/limits/lane-limit-lookup.service.spec.ts` (added in-wave, D-43)
- Read set: plan rows :129, :131 and their anchors
- Contract excerpts: quoted in `brief-G7c.md`
- Verify (coordinator inner loop): `npm run verify -- --related -p @ptah-extension/cli-agent-runtime` ; `npm run verify -- -t lint,typecheck -p @ptah-extension/cli-agent-runtime`
- Acceptance: CLI windows stay on CLI; stale readings kept; retry separate from confirmed empty.
- Angular templates: no
- Recommended executor: CLI lane, TypeScript backend implementation; tier/effort via ptah_route_decide
- Parallel-safe: yes (within its wave) | Execution mode: sequential (one lane)
- Fallback order: other family same capability -> same family other provider/model -> subagent
- Subagent reason: N/A | Review family: different from implementer
- Tasks: 1 | Depends on: G5b, G7b
- Phase: Gemini | Phase review: code-logic
- Brief: `brief-G7c.md` | Required Skills: none

### Task G7c.1 — COMPLETE

- Plan reference: implementation-plan.md:129,131

## Batch G7d: G-COST — COMPLETE

- Goal: Spend ledger upserts by owner/run/event/revision; plan-limit snapshot selects by exact session, provider and owner.
- Shape: logic
- Estimated weight (tokens): ~8k (estimated: cited line ranges + write files + 10% framing)
- Actual weight (lane tokens): pending
- Write set:
  - modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/backend/vscode-core/src/services/lane-spend-ledger.service.ts`
  - modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/backend/vscode-core/src/services/lane-spend-ledger.service.spec.ts`
  - modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/backend/rpc-handlers/src/lib/services/plan-limits-snapshot.service.ts`
  - modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/backend/rpc-handlers/src/lib/services/plan-limits-snapshot.service.spec.ts`
- Read set: plan rows :131 and their anchors; E/phase-1-infra.ts:165-185
- Contract excerpts: quoted in `brief-G7d.md`
- Verify (coordinator inner loop): `npm run verify -- --related -p @ptah-extension/rpc-handlers,@ptah-extension/vscode-core` ; `npm run verify -- -t lint,typecheck -p @ptah-extension/rpc-handlers,@ptah-extension/vscode-core`
- Acceptance: Parity 117,118: no duplicate debit on replay.
- Angular templates: no
- Recommended executor: CLI lane, TypeScript backend implementation; tier/effort via ptah_route_decide
- Parallel-safe: yes (within its wave) | Execution mode: sequential (one lane)
- Fallback order: other family same capability -> same family other provider/model -> subagent
- Subagent reason: N/A | Review family: different from implementer
- Tasks: 1 | Depends on: G7b
- Phase: Gemini | Phase review: code-logic
- Brief: `brief-G7d.md` | Required Skills: none

### Task G7d.1 — COMPLETE

- Plan reference: implementation-plan.md:131

## Batch G7e: G-COST — COMPLETE

- Goal: Analytics dedup tests for shared native thread/run identity; guard edits only if a test fails.
- Shape: test (tests/guards only)
- Estimated weight (tokens): ~7k (estimated: cited line ranges + write files + 10% framing)
- Actual weight (lane tokens): pending
- Write set:
  - modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/backend/usage-analytics/src/lib/collectors/antigravity-transcript.collector.spec.ts`
  - modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/backend/persistence-sqlite/src/lib/session-store/usage-analytics-sql.ts`
  - modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/backend/persistence-sqlite/src/lib/session-store/session-stats-repository.ts`
  - modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/backend/persistence-sqlite/src/lib/session-store/session-stats-repository.spec.ts`
- Read set: plan rows :132, :134 and their anchors; B/usage-analytics/src/lib/collectors/antigravity-transcript.collector.ts:150-180
- Contract excerpts: quoted in `brief-G7e.md`
- Verify (coordinator inner loop): `npm run verify -- --related -p @ptah-extension/persistence-sqlite,@ptah-extension/usage-analytics` ; `npm run verify -- -t lint,typecheck -p @ptah-extension/persistence-sqlite,@ptah-extension/usage-analytics`
- Acceptance: Parity 121: replay of each credential adds no spend; credential never inferred from transcripts.
- Angular templates: no
- Recommended executor: CLI lane, TypeScript backend implementation; tier/effort via ptah_route_decide
- Parallel-safe: yes (within its wave) | Execution mode: sequential (one lane)
- Fallback order: other family same capability -> same family other provider/model -> subagent
- Subagent reason: N/A | Review family: different from implementer
- Tasks: 1 | Depends on: G7a
- Phase: Gemini | Phase review: none if test-only; else in Gemini phase review
- Brief: `brief-G7e.md` | Required Skills: none

### Task G7e.1 — COMPLETE

- Plan reference: implementation-plan.md:132,134

## Batch G8a: G-VIEW — COMPLETE

- Goal: Pure `credentialLabels(id)` (design §7) and `CONNECTION_PAIRS` / `orderConnectionsByPair`.
- Shape: logic
- Estimated weight (tokens): ~7k (estimated: cited line ranges + write files + 10% framing)
- Actual weight (lane tokens): pending
- Write set:
  - create: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/frontend/core/src/lib/services/connection-credential-labels.ts`
  - create: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/frontend/core/src/lib/services/connection-credential-labels.spec.ts`
  - modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/frontend/core/src/index.ts`
  - create: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/frontend/chat/src/lib/settings/providers/connection-pairs.ts`
  - create: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/frontend/chat/src/lib/settings/providers/connection-pairs.spec.ts`
  - modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/frontend/chat/src/lib/settings/providers/provider-connection-options.ts`
- Read set: plan rows :144, :147 and their anchors; design-spec.md:46-79,161-179
- Contract excerpts: quoted in `brief-G8a.md`
- Verify (coordinator inner loop): `npm run verify -- --related -p @ptah-extension/chat,@ptah-extension/core` ; `npm run verify -- -t lint,typecheck -p @ptah-extension/chat,@ptah-extension/core`
- Acceptance: Parity 94,95: §7 strings exact; pairs `[anthropic, claude-cli]`, `[gemini-api, antigravity-cli]`, then registry order.
- Angular templates: no
- Recommended executor: CLI lane, TypeScript Angular implementation; tier/effort via ptah_route_decide
- Parallel-safe: yes (within its wave) | Execution mode: sequential (one lane)
- Fallback order: other family same capability -> same family other provider/model -> subagent
- Subagent reason: N/A | Review family: different from implementer
- Tasks: 1 | Depends on: G1a
- Phase: Gemini | Phase review: code-logic
- Brief: `brief-G8a.md` | Required Skills: angular-developer

### Task G8a.1 — COMPLETE

- Plan reference: implementation-plan.md:144,147

## Batch G8b: G-VIEW — COMPLETE

- Goal: Native card state resolver (G1-G13, A1) and settings state join by id and mapped slot.
- Shape: logic
- Estimated weight (tokens): ~11k (estimated: cited line ranges + write files + 10% framing)
- Actual weight (lane tokens): pending
- Write set:
  - modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/frontend/chat/src/lib/settings/providers/provider-connection-card.state.ts`
  - modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/frontend/chat/src/lib/settings/providers/provider-connection-card.state.spec.ts`
  - modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/frontend/core/src/lib/services/providers-settings-state.service.ts`
  - modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/frontend/core/src/lib/services/providers-settings-state.service.spec.ts`
  - modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/frontend/core/src/lib/services/providers-settings.types.ts`
- Read set: plan rows :144, :145, :146, :148 and their anchors; design-spec.md:95-118,180-203
- Contract excerpts: quoted in `brief-G8b.md`
- Verify (coordinator inner loop): `npm run verify -- --related -p @ptah-extension/chat,@ptah-extension/core` ; `npm run verify -- -t lint,typecheck -p @ptah-extension/chat,@ptah-extension/core`
- Acceptance: §6.1 G1-G13 as explicit field fixtures; precedence blocked-main overlay > unreadable > state > hint; parity 93,96; hint trigger per §8.1. Do not touch `signInMode` (C6a/C6b own it).
- Angular templates: no
- Recommended executor: CLI lane, TypeScript Angular implementation; tier/effort via ptah_route_decide
- Parallel-safe: yes (within its wave) | Execution mode: sequential (one lane)
- Fallback order: other family same capability -> same family other provider/model -> subagent
- Subagent reason: N/A | Review family: different from implementer
- Tasks: 1 | Depends on: G8a, G3a
- Phase: Gemini | Phase review: code-logic
- Brief: `brief-G8b.md` | Required Skills: angular-developer

### Task G8b.1 — COMPLETE

- Plan reference: implementation-plan.md:144,145,146,148

## Batch G8c: G-VIEW — COMPLETE

- Goal: Sibling key hint component and card binding.
- Shape: logic
- Estimated weight (tokens): ~9k (estimated: cited line ranges + write files + 10% framing)
- Actual weight (lane tokens): pending
- Write set:
  - create: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/frontend/chat/src/lib/settings/providers/sibling-key-hint.component.ts`
  - create: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/frontend/chat/src/lib/settings/providers/sibling-key-hint.component.spec.ts`
  - modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/frontend/chat/src/lib/settings/providers/provider-connection-card.component.ts`
  - modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/frontend/chat/src/lib/settings/providers/provider-connection-card.component.spec.ts`
- Read set: plan rows :145, :148 and their anchors; design-spec.md:80-94,180-203
- Contract excerpts: quoted in `brief-G8c.md`
- Verify (coordinator inner loop): `npm run verify -- --related -p @ptah-extension/chat` ; `npm run verify -- -t lint,typecheck -p @ptah-extension/chat` ; `npm run verify -- -t typecheck-templates -p ptah-extension-webview`
- Acceptance: §8.2 copy exact; hint emits `openRequested` only, no mutation; accessible name and non-color cues.
- Angular templates: yes, Electron visual review
- Recommended executor: CLI lane, TypeScript Angular implementation; tier/effort via ptah_route_decide
- Parallel-safe: yes (within its wave) | Execution mode: sequential (one lane)
- Fallback order: other family same capability -> same family other provider/model -> subagent
- Subagent reason: N/A | Review family: different from implementer
- Tasks: 1 | Depends on: G8b
- Phase: Gemini | Phase review: code-logic + visual
- Brief: `brief-G8c.md` | Required Skills: angular-developer

### Task G8c.1 — COMPLETE

- Plan reference: implementation-plan.md:145,148

## Batch G8d: G-VIEW — COMPLETE

- Goal: Move the Gemini key editor to the `gemini-api` drawer (`GeminiApiKeyBlockComponent`); credentials tab picks the API view by exact id; CLI drawer shows a pointer.
- Shape: logic
- Estimated weight (tokens): ~9k (estimated: cited line ranges + write files + 10% framing)
- Actual weight (lane tokens): pending
- Write set:
  - create: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/frontend/chat/src/lib/settings/providers/connection-drawer/gemini-api-key-block.component.ts`
  - create: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/frontend/chat/src/lib/settings/providers/connection-drawer/gemini-api-key-block.component.spec.ts`
  - delete (move): `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/frontend/chat/src/lib/settings/providers/connection-drawer/antigravity-api-key-block.component.ts`
  - delete (move): `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/frontend/chat/src/lib/settings/providers/connection-drawer/antigravity-api-key-block.component.spec.ts`
  - modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/frontend/chat/src/lib/settings/providers/connection-drawer/credentials-tab.component.ts`
  - modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/frontend/chat/src/lib/settings/providers/connection-drawer/credentials-tab.component.spec.ts`
- Read set: plan rows :149, :150 and their anchors; design-spec.md:268-299
- Contract excerpts: quoted in `brief-G8d.md`
- Verify (coordinator inner loop): `npm run verify -- --related -p @ptah-extension/chat` ; `npm run verify -- -t lint,typecheck -p @ptah-extension/chat` ; `npm run verify -- -t typecheck-templates -p ptah-extension-webview`
- Acceptance: Parity 51,58,59,61-64,67: same form rules (trim, Enter=Save one write, reveal draft only, Replace starts empty); removal copy says the CLI continues. The file move is not a capability removal.
- Angular templates: yes, Electron visual review
- Recommended executor: CLI lane, TypeScript Angular implementation; tier/effort via ptah_route_decide
- Parallel-safe: yes (within its wave) | Execution mode: sequential (one lane)
- Fallback order: other family same capability -> same family other provider/model -> subagent
- Subagent reason: N/A | Review family: different from implementer
- Tasks: 1 | Depends on: G8a, G3b
- Phase: Gemini | Phase review: code-logic + visual
- Brief: `brief-G8d.md` | Required Skills: angular-developer

### Task G8d.1 — COMPLETE

- Plan reference: implementation-plan.md:149,150

## Batch G8e: G-VIEW — COMPLETE

- Goal: Overview tab binds the shared card state; tiers route through the catalogue helper; drawer tabs for API ids.
- Shape: logic
- Estimated weight (tokens): ~9k (estimated: cited line ranges + write files + 10% framing)
- Actual weight (lane tokens): pending
- Write set:
  - modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/frontend/chat/src/lib/settings/providers/connection-drawer/overview-tab.component.ts`
  - modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/frontend/chat/src/lib/settings/providers/connection-drawer/overview-tab.component.spec.ts`
  - modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/frontend/chat/src/lib/settings/providers/connection-drawer/models-tiers-tab.component.ts`
  - modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/frontend/chat/src/lib/settings/providers/connection-drawer/connection-kind.ts`
  - modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/frontend/chat/src/lib/settings/providers/connection-detail-drawer.component.ts`
- Read set: plan rows :145, :149 and their anchors; design-spec.md:268-299
- Contract excerpts: quoted in `brief-G8e.md`
- Verify (coordinator inner loop): `npm run verify -- --related -p @ptah-extension/chat` ; `npm run verify -- -t lint,typecheck -p @ptah-extension/chat` ; `npm run verify -- -t typecheck-templates -p ptah-extension-webview`
- Acceptance: Parity 97: API tabs Overview & Used By, Credentials, Models & Tiers; no Accounts, Advanced or Claude defaults. Leave the "Provider sign-in" strings (C6a owns them).
- Angular templates: yes, Electron visual review
- Recommended executor: CLI lane, TypeScript Angular implementation; tier/effort via ptah_route_decide
- Parallel-safe: yes (within its wave) | Execution mode: sequential (one lane)
- Fallback order: other family same capability -> same family other provider/model -> subagent
- Subagent reason: N/A | Review family: different from implementer
- Tasks: 1 | Depends on: G8b
- Phase: Gemini | Phase review: code-logic + visual
- Brief: `brief-G8e.md` | Required Skills: angular-developer

### Task G8e.1 — COMPLETE

- Plan reference: implementation-plan.md:145,149

## Batch G8f: G-VIEW — COMPLETE

- Goal: Settings grid: pairs, visibility bypass, counts, filter, hint wiring; scoped consumer projection for the hint.
- Shape: logic
- Estimated weight (tokens): ~12k (estimated: cited line ranges + write files + 10% framing)
- Actual weight (lane tokens): pending
- Write set:
  - modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/frontend/chat/src/lib/settings/providers/providers-settings.component.ts`
  - modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/frontend/chat/src/lib/settings/providers/providers-settings.component.spec.ts`
  - modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/frontend/chat/src/lib/settings/providers/connection-usage.ts`
  - modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/frontend/chat/src/lib/settings/providers/connection-usage.spec.ts`
  - modify (D-48): `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/frontend/chat/src/lib/settings/providers/provider-connection-card.component.ts`
  - modify (D-48): `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/frontend/chat/src/lib/settings/providers/provider-connection-card.component.spec.ts`
- Read set: plan rows :144, :147, :148, :150 and their anchors; design-spec.md:46-79,180-203
- Contract excerpts: quoted in `brief-G8f.md`
- Verify (coordinator inner loop): `npm run verify -- --related -p @ptah-extension/chat` ; `npm run verify -- -t lint,typecheck -p @ptah-extension/chat` ; `npm run verify -- -t typecheck-templates -p ptah-extension-webview`
- Acceptance: Parity 93,94: four unique cards incl. zero/one/both/unreadable keys; setup-only excluded from count; filter without ghost partners; deep links kept; grid 27rem, 1/2/3 at 54/81rem. Leave `codexSignInLabels` (C6a).
- Angular templates: yes, Electron visual review
- Recommended executor: CLI lane, TypeScript Angular implementation; tier/effort via ptah_route_decide
- Parallel-safe: yes (within its wave) | Execution mode: sequential (one lane)
- Fallback order: other family same capability -> same family other provider/model -> subagent
- Subagent reason: N/A | Review family: different from implementer
- Tasks: 1 | Depends on: G8c, G8e
- Phase: Gemini | Phase review: code-logic + visual
- Brief: `brief-G8f.md` | Required Skills: angular-developer

### Task G8f.1 — COMPLETE

- Plan reference: implementation-plan.md:144,147,148,150

## Batch G8g: G-VIEW — COMPLETE

- Goal: Permanent spec cases for the G8e drawer behavior (D-51). Tests only.
- Shape: tests
- Write set:
  - modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/frontend/chat/src/lib/settings/providers/connection-detail-drawer.component.spec.ts`
  - modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/frontend/chat/src/lib/settings/providers/connection-drawer/models-tiers-tab.component.spec.ts`
  - modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/frontend/chat/src/lib/settings/providers/connection-drawer/connection-kind.spec.ts`
- Verify (coordinator inner loop): `npm run verify -- --related -p @ptah-extension/chat`
- Tasks: 1 | Depends on: G8e
- Brief: `brief-G8g.md`

### Task G8g.1 — COMPLETE

## Batch G9a: G-USE — COMPLETE

- Goal: Main agent choices and labels from the exact id; scoped native save.
- Shape: logic
- Estimated weight (tokens): ~11k (estimated: cited line ranges + write files + 10% framing)
- Actual weight (lane tokens): pending
- Write set:
  - modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/frontend/chat/src/lib/settings/providers/main-agent-options.ts`
  - create: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/frontend/chat/src/lib/settings/providers/main-agent-options.spec.ts`
  - modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/frontend/chat/src/lib/settings/providers/main-agent-reassign-popover.component.ts`
  - modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/frontend/chat/src/lib/settings/providers/main-agent-reassign-popover.component.spec.ts`
  - modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/frontend/chat/src/lib/settings/providers/main-agent-section.component.ts`
  - modify (D-50): `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/frontend/chat/src/lib/settings/providers/main-agent-section.component.spec.ts`
  - modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/frontend/core/src/lib/services/providers-connection-setup.service.ts`
- Read set: plan rows :162 and their anchors; design-spec.md:161-179
- Contract excerpts: quoted in `brief-G9a.md`
- Verify (coordinator inner loop): `npm run verify -- --related -p @ptah-extension/chat,@ptah-extension/core` ; `npm run verify -- -t lint,typecheck -p @ptah-extension/chat,@ptah-extension/core` ; `npm run verify -- -t typecheck-templates -p ptah-extension-webview`
- Acceptance: F5, parity 98,99: failed save keeps prior assignment; broken current driver kept with recovery. Keep the `codexSignInLabels` call (C6a).
- Angular templates: yes, Electron visual review
- Recommended executor: CLI lane, TypeScript Angular implementation; tier/effort via ptah_route_decide
- Parallel-safe: yes (within its wave) | Execution mode: sequential (one lane)
- Fallback order: other family same capability -> same family other provider/model -> subagent
- Subagent reason: N/A | Review family: different from implementer
- Tasks: 1 | Depends on: G8a
- Phase: Gemini | Phase review: code-logic + visual
- Brief: `brief-G9a.md` | Required Skills: angular-developer

### Task G9a.1 — COMPLETE

- Plan reference: implementation-plan.md:162

## Batch G4g: G-KEY — COMPLETE

- Goal: The memory-curator auth fallback never moves a native pin to its sibling credential (D-12, D-57). Coordinator batch.
- Write set:
  - modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/backend/agent-sdk/src/lib/curator-llm-adapter/sdk-internal-query.curator-llm.ts`
  - modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/backend/agent-sdk/src/lib/curator-llm-adapter/sdk-internal-query.curator-llm.provider-session.spec.ts`
- Verify (coordinator inner loop): `npm run verify -- --related -p @ptah-extension/agent-sdk` ; `npm run verify -- -t lint,typecheck -p @ptah-extension/agent-sdk`
- Tasks: 1 | Depends on: none

### Task G4g.1 — COMPLETE

## Batch G10a: G-GATE — COMPLETE

- Goal: Backend fixes for the Gemini phase review findings 1-3 (D-60, D-62).
- Brief: `brief-G10a.md` | Report: `report-G10a.md`

### Task G10a.1 — COMPLETE

## Batch G10b: G-GATE — COMPLETE

- Goal: Frontend fixes for the Gemini phase review findings 4-5 (D-60, D-62).
- Brief: `brief-G10b.md` | Report: `report-G10b.md`

### Task G10b.1 — COMPLETE

## Batch G9b: G-USE — COMPLETE

- Goal: Consumer rows and assignments: Gemini choices with credential label, eligibility and tools disclosure; natives kept out of generic CLI creation.
- Shape: logic
- Estimated weight (tokens): ~12k (estimated: cited line ranges + write files + 10% framing)
- Actual weight (lane tokens): pending
- Write set:
  - modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/frontend/chat/src/lib/settings/providers/provider-consumer-rows.ts`
  - modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/frontend/chat/src/lib/settings/providers/provider-consumer-rows.spec.ts`
  - modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/frontend/chat/src/lib/settings/providers/provider-consumer-assignments.component.ts`
  - modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/frontend/chat/src/lib/settings/providers/provider-consumer-assignments.component.spec.ts`
  - modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/frontend/chat/src/lib/settings/providers/add-cli-instance-modal.component.ts`
  - modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/frontend/core/src/lib/services/providers-commit.service.ts`
- Read set: plan rows :163, :164 and their anchors
- Contract excerpts: quoted in `brief-G9b.md`
- Verify (coordinator inner loop): `npm run verify -- --related -p @ptah-extension/chat,@ptah-extension/core` ; `npm run verify -- -t lint,typecheck -p @ptah-extension/chat,@ptah-extension/core` ; `npm run verify -- -t typecheck-templates -p ptah-extension-webview`
- Acceptance: Parity 102,103,105,106: curator pinned to Gemini API, enhancement follows main, switch main to Antigravity: only main and follower move; setup undo kept. Leave `codexSignInLabels` at provider-consumer-rows.ts:296-303 (C6a).
- Angular templates: yes, Electron visual review
- Recommended executor: CLI lane, TypeScript Angular implementation; tier/effort via ptah_route_decide
- Parallel-safe: yes (within its wave) | Execution mode: sequential (one lane)
- Fallback order: other family same capability -> same family other provider/model -> subagent
- Subagent reason: N/A | Review family: different from implementer
- Tasks: 1 | Depends on: G8f
- Phase: Gemini | Phase review: code-logic + visual
- Brief: `brief-G9b.md` | Required Skills: angular-developer

### Task G9b.1 — COMPLETE

- Plan reference: implementation-plan.md:163,164

## Batch G9c: G-USE — COMPLETE

- Goal: Lane matrix offers an explicit Gemini lane; run headers show the bound payer.
- Shape: logic
- Estimated weight (tokens): ~9k (estimated: cited line ranges + write files + 10% framing)
- Actual weight (lane tokens): pending
- Write set:
  - modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/frontend/chat/src/lib/settings/ptah-ai/cli-matrix-rows.ts`
  - modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/frontend/chat/src/lib/settings/ptah-ai/cli-matrix-rows.spec.ts`
  - modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/frontend/chat/src/lib/settings/ptah-ai/cli-lane-default-cell.component.ts`
  - modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/frontend/chat/src/lib/components/molecules/execution-header/execution-header.component.ts`
  - modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/frontend/chat/src/lib/components/molecules/agent-card/agent-card-header.component.ts`
  - modify (D-54): `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/frontend/chat-streaming/src/lib/agent-monitor.store.ts`
  - modify (D-54): `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/frontend/chat-streaming/src/lib/agent-monitor.store.spec.ts`
- Read set: plan rows :165 and their anchors
- Contract excerpts: quoted in `brief-G9c.md`
- Verify (coordinator inner loop): `npm run verify -- --related -p @ptah-extension/chat` ; `npm run verify -- -t lint,typecheck -p @ptah-extension/chat` ; `npm run verify -- -t typecheck-templates -p ptah-extension-webview`
- Acceptance: Unknown binding shows an unavailable reason, never a guessed charge.
- Angular templates: yes, Electron visual review
- Recommended executor: CLI lane, TypeScript Angular implementation; tier/effort via ptah_route_decide
- Parallel-safe: yes (within its wave) | Execution mode: sequential (one lane)
- Fallback order: other family same capability -> same family other provider/model -> subagent
- Subagent reason: N/A | Review family: different from implementer
- Tasks: 1 | Depends on: G5c, G8a
- Phase: Gemini | Phase review: code-logic + visual
- Brief: `brief-G9c.md` | Required Skills: angular-developer

### Task G9c.1 — COMPLETE

- Plan reference: implementation-plan.md:165

## Batch G9d: G-USE — COMPLETE

- Goal: Chat view and sender use the exact current or restored id; settings Used By rows and overview counts.
- Shape: logic
- Estimated weight (tokens): ~11k (estimated: cited line ranges + write files + 10% framing)
- Actual weight (lane tokens): pending
- Write set:
  - modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/frontend/chat/src/lib/components/templates/chat-view.component.ts`
  - modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/frontend/chat/src/lib/services/message-sender.service.ts`
  - modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/frontend/chat/src/lib/settings/providers/providers-settings.component.ts`
  - modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/frontend/chat/src/lib/settings/providers/providers-settings.component.spec.ts`
  - modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/frontend/chat/src/lib/settings/providers/connection-drawer/overview-tab.component.ts`
  - modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/frontend/chat/src/lib/settings/providers/connection-drawer/overview-tab.component.spec.ts`
- Read set: plan rows :162, :163 and their anchors
- Contract excerpts: quoted in `brief-G9d.md`
- Verify (coordinator inner loop): `npm run verify -- --related -p @ptah-extension/chat` ; `npm run verify -- -t lint,typecheck -p @ptah-extension/chat` ; `npm run verify -- -t typecheck-templates -p ptah-extension-webview`
- Acceptance: Parity 102: loading, incomplete, error with Retry and confirmed zero stay distinct; blocked names and deep links kept.
- Angular templates: yes, Electron visual review
- Recommended executor: CLI lane, TypeScript Angular implementation; tier/effort via ptah_route_decide
- Parallel-safe: yes (within its wave) | Execution mode: sequential (one lane)
- Fallback order: other family same capability -> same family other provider/model -> subagent
- Subagent reason: N/A | Review family: different from implementer
- Tasks: 1 | Depends on: G9b, G8f, G8e
- Phase: Gemini | Phase review: code-logic + visual
- Brief: `brief-G9d.md` | Required Skills: angular-developer

### Task G9d.1 — COMPLETE

- Plan reference: implementation-plan.md:162,163

## Batch G9e: G-USE — COMPLETE

- Goal: Dashboard: API usage-only account view, grouped and deduped by connection and owner.
- Shape: logic
- Estimated weight (tokens): ~10k (estimated: cited line ranges + write files + 10% framing)
- Actual weight (lane tokens): pending
- Write set:
  - modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/frontend/dashboard/src/lib/components/provider-account-card/provider-account-grouping.model.ts`
  - modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/frontend/dashboard/src/lib/components/provider-account-card/provider-account-grouping.model.spec.ts`
  - modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/frontend/dashboard/src/lib/components/plan-limits/plan-limits-panel.component.ts`
  - modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/frontend/dashboard/src/lib/components/plan-limits/provider-limit-card.view-model.ts`
  - modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/frontend/dashboard/src/lib/components/plan-limits/provider-limit-card.view-model.spec.ts`
- Read set: plan rows :166 and their anchors; design-spec.md:300-308
- Contract excerpts: quoted in `brief-G9e.md`
- Verify (coordinator inner loop): `npm run verify -- --related -p @ptah-extension/dashboard` ; `npm run verify -- -t lint,typecheck -p @ptah-extension/dashboard` ; `npm run verify -- -t typecheck-templates -p ptah-extension-webview`
- Acceptance: Parity 119,120: "Recorded by Ptah", "No plan limits for API keys. Showing usage only.", Today/7-day/30-day; zero, partial, unpriced and unavailable distinct; CLI windows unchanged.
- Angular templates: yes, Electron visual review
- Recommended executor: CLI lane, TypeScript Angular implementation; tier/effort via ptah_route_decide
- Parallel-safe: yes (within its wave) | Execution mode: sequential (one lane)
- Fallback order: other family same capability -> same family other provider/model -> subagent
- Subagent reason: N/A | Review family: different from implementer
- Tasks: 1 | Depends on: G7d, G8a
- Phase: Gemini | Phase review: code-logic + visual
- Brief: `brief-G9e.md` | Required Skills: angular-developer

### Task G9e.1 — COMPLETE

- Plan reference: implementation-plan.md:166

## Batch G9f: G-USE — COMPLETE

- Goal: Plan-limits store and settings state select once per connection and owner.
- Shape: logic
- Estimated weight (tokens): ~6k (estimated: cited line ranges + write files + 10% framing)
- Actual weight (lane tokens): pending
- Write set:
  - modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/frontend/core/src/lib/services/plan-limits.store.ts`
  - modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/frontend/core/src/lib/services/plan-limits.store.spec.ts`
  - modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/frontend/core/src/lib/services/providers-settings-state.service.ts`
- Read set: plan rows :166, :168 and their anchors
- Contract excerpts: quoted in `brief-G9f.md`
- Verify (coordinator inner loop): `npm run verify -- --related -p @ptah-extension/core` ; `npm run verify -- -t lint,typecheck -p @ptah-extension/core`
- Acceptance: One Selected; inactive or stale sibling kept; link back by id.
- Angular templates: no
- Recommended executor: CLI lane, TypeScript Angular implementation; tier/effort via ptah_route_decide
- Parallel-safe: yes (within its wave) | Execution mode: sequential (one lane)
- Fallback order: other family same capability -> same family other provider/model -> subagent
- Subagent reason: N/A | Review family: different from implementer
- Tasks: 1 | Depends on: G9e, G8b
- Phase: Gemini | Phase review: code-logic
- Brief: `brief-G9f.md` | Required Skills: angular-developer

### Task G9f.1 — COMPLETE

- Plan reference: implementation-plan.md:166,168

## Batch N1: C-NAMES — COMPLETE

- Goal: Consistent connection display names from one shared source (D-65).
- Write set: see `brief-N1.md` (shared, frontend libs and specs; runs alone).
- Verify (coordinator inner loop): `--related` and lint,typecheck for every touched project; `typecheck-templates -p ptah-extension-webview`.
- Tasks: 1 | Depends on: C1a
- Brief: `brief-N1.md`

### Task N1.1 — COMPLETE

- Lane: codex 892f3a05; report: `report-N1.md`. Coordinator fixes: D-69.

## Batch C1a: C-ID — COMPLETE

- Goal: Register `codex-api` (App Server runtime, usage pricing, empty endpoint); set stale `requiresProxy: true` on OpenAI Codex to false; extend native id guards.
- Shape: contract
- Estimated weight (tokens): ~8k (estimated: cited line ranges + write files + 10% framing)
- Actual weight (lane tokens): pending
- Write set:
  - modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/shared/src/lib/providers/native-connection-ids.ts`
  - modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/shared/src/lib/providers/native-connection-ids.spec.ts`
  - modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/shared/src/lib/providers/entries/codex-provider-entry.ts`
  - modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/shared/src/lib/providers/entries/codex-provider-entry.spec.ts`
  - modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/shared/src/lib/providers/provider-registry.ts`
  - modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/shared/src/lib/providers/provider-registry.spec.ts`
- Read set: plan rows :178, :182, :183 and their anchors
- Contract excerpts: quoted in `brief-C1a.md`
- Verify (coordinator inner loop): `npm run verify -- --related -p @ptah-extension/shared` ; `npm run verify -- -t lint,typecheck -p @ptah-extension/shared`
- Acceptance: Parity 40,43: `providerRuntimeFor('codex-api')` = `codex-app-server`; not in `PROVIDER_SESSION_PROVIDER_IDS`; `isCodexConnectionId` exactly two ids; `codex-api -> codex` slot.
- Angular templates: no
- Recommended executor: CLI lane, TypeScript backend implementation; tier/effort via ptah_route_decide
- Parallel-safe: yes (within its wave) | Execution mode: sequential (one lane)
- Fallback order: other family same capability -> same family other provider/model -> subagent
- Subagent reason: N/A | Review family: different from implementer
- Tasks: 1 | Depends on: GEMINI
- Phase: Codex | Phase review: code-logic
- Brief: `brief-C1a.md` | Required Skills: none

### Task C1a.1 — COMPLETE

- Plan reference: implementation-plan.md:178,182,183

## Batch C1b: C-ID — COMPLETE

- Goal: Catalogue row `codex-api -> openai-codex`; Codex role cells; widen `CodexProfileSeed.providerId`.
- Shape: contract
- Estimated weight (tokens): ~7k (estimated: cited line ranges + write files + 10% framing)
- Actual weight (lane tokens): pending
- Write set:
  - modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/shared/src/lib/providers/claude-connection-ids.ts`
  - modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/shared/src/lib/providers/claude-connection-ids.spec.ts`
  - modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/shared/src/lib/providers/background-role-matrix.ts`
  - modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/shared/src/lib/providers/background-role-matrix.spec.ts`
  - modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/shared/src/lib/types/session-runtime.types.ts`
- Read set: plan rows :183, :184 and their anchors
- Contract excerpts: quoted in `brief-C1b.md`
- Verify (coordinator inner loop): `npm run verify -- --related -p @ptah-extension/shared` ; `npm run verify -- -t lint,typecheck -p @ptah-extension/shared`
- Acceptance: Parity 42: shared models only.
- Angular templates: no
- Recommended executor: CLI lane, TypeScript backend implementation; tier/effort via ptah_route_decide
- Parallel-safe: yes (within its wave) | Execution mode: sequential (one lane)
- Fallback order: other family same capability -> same family other provider/model -> subagent
- Subagent reason: N/A | Review family: different from implementer
- Tasks: 1 | Depends on: C1a
- Phase: Codex | Phase review: code-logic
- Brief: `brief-C1b.md` | Required Skills: none

### Task C1b.1 — COMPLETE

- Lane: codex ffc03dc5; report: `report-C1b.md`. Coordinator fixes: D-70.

- Plan reference: implementation-plan.md:183,184

## Batch C1c: C-ID — COMPLETE

- Goal: Empty env for both Codex ids with the legacy `codex` alias kept; native refusal and proxy guards.
- Shape: logic
- Estimated weight (tokens): ~8k (estimated: cited line ranges + write files + 10% framing)
- Actual weight (lane tokens): pending
- Write set:
  - modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/backend/auth-providers/src/lib/auth/provider-env-resolver.ts`
  - modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/backend/auth-providers/src/lib/auth/provider-env-resolver.spec.ts`
  - modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/backend/auth-providers/src/lib/auth/codex-native-runtime-refusal.ts`
  - create: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/backend/auth-providers/src/lib/auth/codex-native-runtime-refusal.spec.ts`
  - modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/backend/auth-providers/src/lib/auth/strategies/oauth-proxy.strategy.ts`
  - modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/backend/auth-providers/src/lib/auth/curator-proxy-manager.ts`
  - modify (D-67): `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/backend/auth-providers/src/lib/auth/provider-auth-resolver.ts` + spec
- Read set: plan rows :183, :186 and their anchors
- Contract excerpts: quoted in `brief-C1c.md`
- Verify (coordinator inner loop): `npm run verify -- --related -p @ptah-extension/auth-providers` ; `npm run verify -- -t lint,typecheck -p @ptah-extension/auth-providers`
- Acceptance: Zero SDK or proxy construction on both routes; alias behavior unchanged.
- Angular templates: no
- Recommended executor: CLI lane, TypeScript backend implementation; tier/effort via ptah_route_decide
- Parallel-safe: yes (within its wave) | Execution mode: sequential (one lane)
- Fallback order: other family same capability -> same family other provider/model -> subagent
- Subagent reason: N/A | Review family: different from implementer
- Tasks: 1 | Depends on: C1a
- Phase: Codex | Phase review: code-logic
- Brief: `brief-C1c.md` | Required Skills: none

### Task C1c.1 — COMPLETE

- Lane: codex 4735eb96 (resumed 570967e0 after host restart); report: `report-C1c.md`. Coordinator fixes: D-70.

- Plan reference: implementation-plan.md:183,186

## Batch C1d: C-ID — COMPLETE

- Goal: Validation and target-resolution tests for `codex-api` (and `gemini-api` via `isKnownProvider`).
- Shape: test (tests/guards only)
- Estimated weight (tokens): ~7k (estimated: cited line ranges + write files + 10% framing)
- Actual weight (lane tokens): pending
- Write set:
  - modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/backend/rpc-handlers/src/lib/handlers/auth-rpc.schema.ts`
  - modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/backend/rpc-handlers/src/lib/handlers/auth-rpc.schema.spec.ts`
  - modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/backend/auth-providers/src/lib/auth/workspace-llm-resolver.spec.ts`
  - modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/backend/auth-providers/src/lib/auth/background-target-resolver.spec.ts`
  - modify (D-67): `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/backend/rpc-handlers/src/lib/handlers/llm-rpc-app.handlers.ts` + spec
- Read set: plan rows :184, :186 and their anchors
- Contract excerpts: quoted in `brief-C1d.md`
- Verify (coordinator inner loop): `npm run verify -- --related -p @ptah-extension/auth-providers,@ptah-extension/rpc-handlers` ; `npm run verify -- -t lint,typecheck -p @ptah-extension/auth-providers,@ptah-extension/rpc-handlers`
- Acceptance: Both `gemini-api` and `codex-api` pass `isKnownProvider` through target resolution; distinct quotas.
- Angular templates: no
- Recommended executor: CLI lane, TypeScript backend implementation; tier/effort via ptah_route_decide
- Parallel-safe: yes (within its wave) | Execution mode: sequential (one lane)
- Fallback order: other family same capability -> same family other provider/model -> subagent
- Subagent reason: N/A | Review family: different from implementer
- Tasks: 1 | Depends on: C1a, C1b
- Phase: Codex | Phase review: none if test-only; else in Codex phase review
- Brief: `brief-C1d.md` | Required Skills: none

### Task C1d.1 — COMPLETE

- Lane: codex 1a80f96a; report: `report-C1d.md`. Coordinator fixes: D-71.

- Plan reference: implementation-plan.md:184,186

## Batch C2a: C-HOME — COMPLETE

- Goal: Four home kinds from fresh `account/read`; shared snapshot and admission in the home-auth service; create `codex-activation-state.ts` (no key material, keyed by home digest).
- Shape: logic
- Estimated weight (tokens): ~12k (estimated: cited line ranges + write files + 10% framing)
- Actual weight (lane tokens): pending
- Write set:
  - modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/backend/codex-runtime/src/lib/codex-account-probe.ts`
  - modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/backend/codex-runtime/src/lib/codex-account-probe.spec.ts`
  - modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/backend/auth-providers/src/lib/providers/codex/codex-home-auth.service.ts`
  - modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/backend/auth-providers/src/lib/providers/codex/codex-home-auth.service.spec.ts`
  - create: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/backend/auth-providers/src/lib/providers/codex/codex-activation-state.ts`
  - create: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/backend/auth-providers/src/lib/providers/codex/codex-activation-state.spec.ts`
- Read set: plan rows :192, :196, :197, :198, :201, :203 and their anchors; B/platform-core/src/interfaces/state-storage.interface.ts:12-23, B/platform-electron/src/implementations/electron-state-storage.ts:46-88
- Contract excerpts: quoted in `brief-C2a.md`
- Verify (coordinator inner loop): `npm run verify -- --related -p @ptah-extension/auth-providers,@ptah-extension/codex-runtime` ; `npm run verify -- -t lint,typecheck -p @ptah-extension/auth-providers,@ptah-extension/codex-runtime`
- Acceptance: Parity 86. Rebase check 6 as tests: two restarts, normalized-home equivalence, storage failure = no ownership; marker and E mutually exclusive; the null-account exception grants neither payer.
- Angular templates: no
- Recommended executor: CLI lane, TypeScript backend implementation; tier/effort via ptah_route_decide
- Parallel-safe: yes (within its wave) | Execution mode: sequential (one lane)
- Fallback order: other family same capability -> same family other provider/model -> subagent
- Subagent reason: N/A | Review family: different from implementer
- Tasks: 1 | Depends on: C1a
- Phase: Codex | Phase review: code-logic
- Brief: `brief-C2a.md` | Required Skills: none

### Task C2a.1 — COMPLETE

- Lane: codex be1872a4 (resumed 630d7f72 after host restart); report: `report-C2a.md`. Coordinator fixes: D-70.

- Plan reference: implementation-plan.md:192,196,197,198,201,203

## Batch C2b: C-HOME — COMPLETE

- Goal: Serialized per-home queue, generation and invalidation in the status cache and Codex runtime composition.
- Shape: logic
- Estimated weight (tokens): ~8k (estimated: cited line ranges + write files + 10% framing)
- Actual weight (lane tokens): pending
- Write set:
  - modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/backend/rpc-handlers/src/lib/handlers/auth/auth-status-cache.ts`
  - modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/apps/ptah-electron/src/di/codex-runtime-composition.ts`
- Read set: plan rows :199 and their anchors
- Contract excerpts: quoted in `brief-C2b.md`
- Verify (coordinator inner loop): `npm run verify -- --related -p ptah-electron,@ptah-extension/rpc-handlers` ; `npm run verify -- -t lint,typecheck -p ptah-electron,@ptah-extension/rpc-handlers`
- Acceptance: Parity 66: late generation results discarded; a switch marks both routes busy.
- Angular templates: no
- Recommended executor: CLI lane, TypeScript backend implementation; tier/effort via ptah_route_decide
- Parallel-safe: yes (within its wave) | Execution mode: sequential (one lane)
- Fallback order: other family same capability -> same family other provider/model -> subagent
- Subagent reason: N/A | Review family: different from implementer
- Tasks: 1 | Depends on: C2a
- Phase: Codex | Phase review: code-logic
- Brief: `brief-C2b.md` | Required Skills: none

### Task C2b.1 — COMPLETE

- Lane: codex 76615e6b; report: `report-C2b.md`. Coordinator fixes: D-71.

- Plan reference: implementation-plan.md:199

## Batch C3a: C-ACTION — COMPLETE

- Goal: Optional Codex-only consent fields on shared key RPCs; new `auth:activateSavedCodexKey` and `auth:setCodexActiveAccountConsent`; RPC map, exposure and baseline.
- Shape: contract
- Estimated weight (tokens): ~9k (estimated: cited line ranges + write files + 10% framing)
- Actual weight (lane tokens): pending
- Write set:
  - modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/shared/src/lib/types/rpc/rpc-auth.types.ts`
  - modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/shared/src/lib/types/rpc.types.ts`
  - modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/shared/src/lib/types/rpc/host-source-registry.baseline.ts`
  - modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/backend/rpc-handlers/src/lib/handlers/auth-rpc.schema.ts`
  - modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/backend/rpc-handlers/src/lib/handlers/auth-rpc.schema.spec.ts`
  - modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/backend/rpc-handlers/src/lib/handlers/provider-account-rpc.schema.ts`
- Read set: plan rows :213, :216, :218 and their anchors
- Contract excerpts: quoted in `brief-C3a.md`
- Verify (coordinator inner loop): `npm run verify -- --related -p @ptah-extension/rpc-handlers,@ptah-extension/shared` ; `npm run verify -- -t lint,typecheck -p @ptah-extension/rpc-handlers,@ptah-extension/shared`
- Acceptance: Fields optional and ignored for `antigravity` and registry providers; strict variants only in the Codex branch.
- Angular templates: no
- Recommended executor: CLI lane, TypeScript backend implementation; tier/effort via ptah_route_decide
- Parallel-safe: yes (within its wave) | Execution mode: sequential (one lane)
- Fallback order: other family same capability -> same family other provider/model -> subagent
- Subagent reason: N/A | Review family: different from implementer
- Tasks: 1 | Depends on: C1d, C2b
- Phase: Codex | Phase review: code-logic
- Brief: `brief-C3a.md` | Required Skills: none

### Task C3a.1 — COMPLETE

- Lane: codex 2bb9a376; report: `report-C3a.md`. Coordinator fixes: D-72.

- Plan reference: implementation-plan.md:213,216,218

## Batch C3b: C-ACTION — COMPLETE

- Goal: Login service and App Server login client: saved-key activation only on the resolved home.
- Shape: logic
- Estimated weight (tokens): ~7k (estimated: cited line ranges + write files + 10% framing)
- Actual weight (lane tokens): pending
- Write set:
  - modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/backend/auth-providers/src/lib/providers/codex/codex-login.service.ts`
  - modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/backend/auth-providers/src/lib/providers/codex/codex-login.service.spec.ts`
  - modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/backend/codex-runtime/src/lib/codex-account-login-client.ts`
  - modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/backend/codex-runtime/src/lib/codex-account-login-client.spec.ts`
- Read set: plan rows :214, :223 and their anchors
- Contract excerpts: quoted in `brief-C3b.md`
- Verify (coordinator inner loop): `npm run verify -- --related -p @ptah-extension/auth-providers,@ptah-extension/codex-runtime` ; `npm run verify -- -t lint,typecheck -p @ptah-extension/auth-providers,@ptah-extension/codex-runtime`
- Acceptance: Only `account/login/start {type: apiKey}` receives the saved sentinel; browser/device login and cancel preserved.
- Angular templates: no
- Recommended executor: CLI lane, TypeScript backend implementation; tier/effort via ptah_route_decide
- Parallel-safe: yes (within its wave) | Execution mode: sequential (one lane)
- Fallback order: other family same capability -> same family other provider/model -> subagent
- Subagent reason: N/A | Review family: different from implementer
- Tasks: 1 | Depends on: C2a
- Phase: Codex | Phase review: code-logic
- Brief: `brief-C3b.md` | Required Skills: none

### Task C3b.1 — COMPLETE

- Lane: codex 8382322b; report: `report-C3b.md`. Coordinator fixes: D-71.

- Plan reference: implementation-plan.md:214,223

## Batch C3c: C-ACTION — COMPLETE

- Goal: Confirmed save, activate, delete, login and consent handlers with the outcome contract.
- Shape: logic
- Estimated weight (tokens): ~12k (estimated: cited line ranges + write files + 10% framing)
- Actual weight (lane tokens): pending
- Write set:
  - modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/backend/rpc-handlers/src/lib/handlers/auth/api-key-methods.ts`
  - modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/backend/rpc-handlers/src/lib/handlers/auth/api-key-methods.spec.ts`
  - modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/backend/rpc-handlers/src/lib/handlers/auth/interactive-login-methods.ts`
  - create: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/backend/rpc-handlers/src/lib/handlers/auth/interactive-login-methods.spec.ts`
  - modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/backend/rpc-handlers/src/lib/handlers/auth-rpc.handlers.ts`
- Read set: plan rows :222, :223, :224, :225, :226, :228, :230, :234 and their anchors; design-spec.md:204-267
- Contract excerpts: quoted in `brief-C3c.md`
- Verify (coordinator inner loop): `npm run verify -- --related -p @ptah-extension/rpc-handlers` ; `npm run verify -- -t lint,typecheck -p @ptah-extension/rpc-handlers`
- Acceptance: Parity 65,69,82-85 and the regression row at plan :234: Gemini and `openrouter` save/delete unchanged with and without consent fields; zero Codex probes.
- Angular templates: no
- Recommended executor: CLI lane, TypeScript backend implementation; tier/effort via ptah_route_decide
- Parallel-safe: yes (within its wave) | Execution mode: sequential (one lane)
- Fallback order: other family same capability -> same family other provider/model -> subagent
- Subagent reason: N/A | Review family: different from implementer
- Tasks: 1 | Depends on: C3a, C3b
- Phase: Codex | Phase review: code-logic
- Brief: `brief-C3c.md` | Required Skills: none

### Task C3c.1 — COMPLETE

- Lane: codex d24b1860; report: `report-C3c.md`. Coordinator fixes: D-73.

- Plan reference: implementation-plan.md:222,223,224,225,226,228,230,234

## Batch C4a: C-RUN — COMPLETE

- Goal: Admission by exact id: ChatGPT for `openai-codex`; API activation or E for `codex-api`.
- Shape: logic
- Estimated weight (tokens): ~12k (estimated: cited line ranges + write files + 10% framing)
- Actual weight (lane tokens): pending
- Write set:
  - modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/backend/auth-providers/src/lib/auth/workspace-provider-profile-resolver.ts`
  - modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/backend/auth-providers/src/lib/auth/workspace-provider-profile-resolver.spec.ts`
  - modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/backend/agent-sdk/src/lib/codex-app-server/routing-agent-adapter.ts`
  - modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/backend/agent-sdk/src/lib/codex-app-server/routing-agent-adapter.spec.ts`
  - modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/backend/agent-sdk/src/lib/codex-app-server/codex-chat-adapter.ts`
  - modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/backend/agent-sdk/src/lib/codex-app-server/codex-chat-adapter.spec.ts`
- Read set: plan rows :244, :245 and their anchors
- Contract excerpts: quoted in `brief-C4a.md`
- Verify (coordinator inner loop): `npm run verify -- --related -p @ptah-extension/agent-sdk,@ptah-extension/auth-providers` ; `npm run verify -- -t lint,typecheck -p @ptah-extension/agent-sdk,@ptah-extension/auth-providers`
- Acceptance: Parity 17,100,114: mismatch blocks without login, fallback or rewrite.
- Angular templates: no
- Recommended executor: CLI lane, TypeScript backend implementation; tier/effort via ptah_route_decide
- Parallel-safe: yes (within its wave) | Execution mode: sequential (one lane)
- Fallback order: other family same capability -> same family other provider/model -> subagent
- Subagent reason: N/A | Review family: different from implementer
- Tasks: 1 | Depends on: C3c
- Phase: Codex | Phase review: code-logic
- Brief: `brief-C4a.md` | Required Skills: none

### Task C4a.1 — COMPLETE

- Lane: codex 6a0c9fdf; report: `report-C4a.md`. Coordinator fixes: D-74.

- Plan reference: implementation-plan.md:244,245

## Batch C4b: C-RUN — COMPLETE

- Goal: Chat host guards the context before open, resume and each turn.
- Shape: logic
- Estimated weight (tokens): ~9k (estimated: cited line ranges + write files + 10% framing)
- Actual weight (lane tokens): pending
- Write set:
  - modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/backend/rpc-handlers/src/lib/chat/codex-host/codex-chat-host-ports.ts`
  - modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/backend/rpc-handlers/src/lib/chat/codex-host/codex-chat-host-ports.spec.ts`
  - modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/backend/codex-runtime/src/lib/codex-context.ts`
- Read set: plan rows :245 and their anchors
- Contract excerpts: quoted in `brief-C4b.md`
- Verify (coordinator inner loop): `npm run verify -- --related -p @ptah-extension/codex-runtime,@ptah-extension/rpc-handlers` ; `npm run verify -- -t lint,typecheck -p @ptah-extension/codex-runtime,@ptah-extension/rpc-handlers`
- Acceptance: Switch between admission and turn: zero wrong-account turns; the saved key never reaches a run.
- Angular templates: no
- Recommended executor: CLI lane, TypeScript backend implementation; tier/effort via ptah_route_decide
- Parallel-safe: yes (within its wave) | Execution mode: sequential (one lane)
- Fallback order: other family same capability -> same family other provider/model -> subagent
- Subagent reason: N/A | Review family: different from implementer
- Tasks: 1 | Depends on: C3c
- Phase: Codex | Phase review: code-logic
- Brief: `brief-C4b.md` | Required Skills: none

### Task C4b.1 — COMPLETE

- Lane: codex 85766e40; report: `report-C4b.md`. Coordinator fixes: D-74.

- Plan reference: implementation-plan.md:245

## Batch C4c: C-RUN — COMPLETE

- Goal: System lane takes the selected home confirmed account id; the probe label stays non-payer.
- Shape: logic
- Estimated weight (tokens): ~9k (estimated: cited line ranges + write files + 10% framing)
- Actual weight (lane tokens): pending
- Write set:
  - modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/apps/ptah-electron/src/di/codex-lane-composition.ts`
  - modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/apps/ptah-electron/src/di/codex-lane-composition.spec.ts`
  - modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/apps/ptah-electron/src/di/codex-runtime-composition.ts`
  - modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/backend/cli-engine/src/lib/codex-lane-runtime-composition.ts`
  - modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/backend/cli-engine/src/lib/codex-lane-runtime-composition.spec.ts`
- Read set: plan rows :246 and their anchors
- Contract excerpts: quoted in `brief-C4c.md`
- Verify (coordinator inner loop): `npm run verify -- --related -p ptah-electron,@ptah-extension/cli-engine` ; `npm run verify -- -t lint,typecheck -p ptah-electron,@ptah-extension/cli-engine`
- Acceptance: N-3, parity 87: lane usage carries only `openai-codex` or `codex-api`, never `codex`; `buildCodexAccountProbeProfile` unchanged.
- Angular templates: no
- Recommended executor: CLI lane, TypeScript backend implementation; tier/effort via ptah_route_decide
- Parallel-safe: yes (within its wave) | Execution mode: sequential (one lane)
- Fallback order: other family same capability -> same family other provider/model -> subagent
- Subagent reason: N/A | Review family: different from implementer
- Tasks: 1 | Depends on: C4a
- Phase: Codex | Phase review: code-logic
- Brief: `brief-C4c.md` | Required Skills: none

### Task C4c.1 — COMPLETE

- Lane: codex d03df095; report: `report-C4c.md`. Coordinator fixes: D-75.

- Plan reference: implementation-plan.md:246

## Batch C4d: C-RUN — COMPLETE

- Goal: Lane adapter and background runner carry the confirmed id.
- Shape: logic
- Estimated weight (tokens): ~10k (estimated: cited line ranges + write files + 10% framing)
- Actual weight (lane tokens): pending
- Write set:
  - modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/backend/cli-agent-runtime/src/lib/cli-agents/cli-adapters/codex/codex-app-server-lane.adapter.ts`
  - modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/backend/cli-agent-runtime/src/lib/cli-agents/cli-adapters/codex/codex-app-server-lane.adapter.spec.ts`
  - modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/backend/cli-agent-runtime/src/lib/background-run/codex-background-runner.ts`
  - modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/backend/cli-agent-runtime/src/lib/background-run/codex-background-runner.spec.ts`
- Read set: plan rows :245, :246 and their anchors
- Contract excerpts: quoted in `brief-C4d.md`
- Verify (coordinator inner loop): `npm run verify -- --related -p @ptah-extension/cli-agent-runtime` ; `npm run verify -- -t lint,typecheck -p @ptah-extension/cli-agent-runtime`
- Acceptance: Unknown or displaced consumers denied; prior turns kept.
- Angular templates: no
- Recommended executor: CLI lane, TypeScript backend implementation; tier/effort via ptah_route_decide
- Parallel-safe: yes (within its wave) | Execution mode: sequential (one lane)
- Fallback order: other family same capability -> same family other provider/model -> subagent
- Subagent reason: N/A | Review family: different from implementer
- Tasks: 1 | Depends on: C3c
- Phase: Codex | Phase review: code-logic
- Brief: `brief-C4d.md` | Required Skills: none

### Task C4d.1 — COMPLETE

- Lane: codex 506df50b + follow-up 1be23016; report: `report-C4d.md`. Coordinator fixes: D-74.

- Plan reference: implementation-plan.md:245,246

## Batch C4e: C-RUN — COMPLETE

- Goal: Codex restore projection: legacy `openai-codex` with API billing -> `codex-api`.
- Shape: logic
- Estimated weight (tokens): ~9k (estimated: cited line ranges + write files + 10% framing)
- Actual weight (lane tokens): pending
- Write set:
  - modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/shared/src/lib/providers/native-session-restore.ts`
  - modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/shared/src/lib/providers/native-session-restore.spec.ts`
  - modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/backend/agent-sdk/src/lib/codex-app-server/session-runtime-identity.ts`
  - modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/backend/agent-sdk/src/lib/session-metadata-store.ts`
  - modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/backend/agent-sdk/src/lib/session-metadata-store.spec.ts`
- Read set: plan rows :247, :249 and their anchors; G/codex-app-server/codex-session-usage-owner.ts:70-90,200-240
- Contract excerpts: quoted in `brief-C4e.md`
- Verify (coordinator inner loop): `npm run verify -- --related -p @ptah-extension/agent-sdk,@ptah-extension/shared` ; `npm run verify -- -t lint,typecheck -p @ptah-extension/agent-sdk,@ptah-extension/shared`
- Acceptance: Parity 101. Rebase check 5 as tests: pre-first-turn resume works; older records without a trustworthy mode stay unresolved.
- Angular templates: no
- Recommended executor: CLI lane, TypeScript backend implementation; tier/effort via ptah_route_decide
- Parallel-safe: yes (within its wave) | Execution mode: sequential (one lane)
- Fallback order: other family same capability -> same family other provider/model -> subagent
- Subagent reason: N/A | Review family: different from implementer
- Tasks: 1 | Depends on: C1b
- Phase: Codex | Phase review: code-logic
- Brief: `brief-C4e.md` | Required Skills: none

### Task C4e.1 — COMPLETE

- Lane: codex 6a369653 + follow-up 5cd4b0f5 (D-73); report: `report-C4e.md`. Coordinator fixes: D-73.

- Plan reference: implementation-plan.md:247,249

## Batch C5a: C-COST — COMPLETE

- Goal: Dispatch-time mode and owner on Codex turns and checkpoints.
- Shape: logic
- Estimated weight (tokens): ~11k (estimated: cited line ranges + write files + 10% framing)
- Actual weight (lane tokens): pending
- Write set:
  - modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/backend/agent-sdk/src/lib/codex-app-server/codex-chat-turn-stream.ts`
  - create: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/backend/agent-sdk/src/lib/codex-app-server/codex-chat-turn-stream.spec.ts`
  - modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/backend/agent-sdk/src/lib/codex-app-server/codex-session-usage-owner.ts`
  - modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/backend/agent-sdk/src/lib/codex-app-server/codex-session-usage-owner.spec.ts`
  - modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/backend/agent-sdk/src/lib/session-metadata-store.ts`
  - modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/backend/rpc-handlers/src/lib/chat/codex-host/codex-chat-host-ports.ts`
- Read set: plan rows :261 and their anchors
- Contract excerpts: quoted in `brief-C5a.md`
- Verify (coordinator inner loop): `npm run verify -- --related -p @ptah-extension/agent-sdk,@ptah-extension/rpc-handlers` ; `npm run verify -- -t lint,typecheck -p @ptah-extension/agent-sdk,@ptah-extension/rpc-handlers`
- Acceptance: Parity 115: one accepted delta per revision; unknown stays unknown.
- Angular templates: no
- Recommended executor: CLI lane, TypeScript backend implementation; tier/effort via ptah_route_decide
- Parallel-safe: yes (within its wave) | Execution mode: sequential (one lane)
- Fallback order: other family same capability -> same family other provider/model -> subagent
- Subagent reason: N/A | Review family: different from implementer
- Tasks: 1 | Depends on: C4b, C4e
- Phase: Codex | Phase review: code-logic
- Brief: `brief-C5a.md` | Required Skills: none

### Task C5a.1 — COMPLETE

- Lane: codex 4b4fcdca; report: `report-C5a.md`. Coordinator fixes: D-76.

- Plan reference: implementation-plan.md:261

## Batch C5b: C-COST — COMPLETE

- Goal: Home API spend address separate from the snapshot owner; ChatGPT-only quota.
- Shape: logic
- Estimated weight (tokens): ~11k (estimated: cited line ranges + write files + 10% framing)
- Actual weight (lane tokens): pending
- Write set:
  - modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/backend/auth-providers/src/lib/quota/provider-owner.resolver.ts`
  - modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/backend/auth-providers/src/lib/quota/provider-owner.resolver.spec.ts`
  - modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/backend/auth-providers/src/lib/providers/codex/codex-account-usage.service.ts`
  - modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/backend/auth-providers/src/lib/providers/codex/codex-account-usage.service.spec.ts`
  - modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/backend/auth-providers/src/lib/quota/plan-usage.service.ts`
  - modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/backend/codex-runtime/src/lib/codex-account-probe.ts`
- Read set: plan rows :262, :263 and their anchors
- Contract excerpts: quoted in `brief-C5b.md`
- Verify (coordinator inner loop): `npm run verify -- --related -p @ptah-extension/auth-providers,@ptah-extension/codex-runtime` ; `npm run verify -- -t lint,typecheck -p @ptah-extension/auth-providers,@ptah-extension/codex-runtime`
- Acceptance: Parity 116: API and unknown homes never request ChatGPT quota; legacy home total kept in place.
- Angular templates: no
- Recommended executor: CLI lane, TypeScript backend implementation; tier/effort via ptah_route_decide
- Parallel-safe: yes (within its wave) | Execution mode: sequential (one lane)
- Fallback order: other family same capability -> same family other provider/model -> subagent
- Subagent reason: N/A | Review family: different from implementer
- Tasks: 1 | Depends on: C4a
- Phase: Codex | Phase review: code-logic
- Brief: `brief-C5b.md` | Required Skills: none

### Task C5b.1 — COMPLETE

- Lane: codex 99b9c77d; report: `report-C5b.md`. Coordinator fixes: D-75.

- Plan reference: implementation-plan.md:262,263

## Batch C5c: C-COST — COMPLETE

- Goal: Lane owner and plan-limit discovery separate `spendOwnerKey`; the rollout reader keeps raw `codex`.
- Shape: logic
- Estimated weight (tokens): ~10k (estimated: cited line ranges + write files + 10% framing)
- Actual weight (lane tokens): pending
- Write set:
  - modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/backend/cli-agent-runtime/src/lib/cli-agents/limits/lane-owner.resolver.ts`
  - modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/backend/cli-agent-runtime/src/lib/cli-agents/limits/plan-limit-owner-discovery.service.ts`
  - modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/backend/cli-agent-runtime/src/lib/cli-agents/limits/plan-limit-owner-discovery.service.spec.ts`
  - modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/backend/cli-agent-runtime/src/lib/cli-agents/cli-adapters/codex/codex-rollout-usage.reader.ts`
  - modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/backend/cli-agent-runtime/src/lib/cli-agents/cli-adapters/codex/codex-rollout-usage.reader.spec.ts`
- Read set: plan rows :262, :263, :264 and their anchors
- Contract excerpts: quoted in `brief-C5c.md`
- Verify (coordinator inner loop): `npm run verify -- --related -p @ptah-extension/cli-agent-runtime` ; `npm run verify -- -t lint,typecheck -p @ptah-extension/cli-agent-runtime`
- Acceptance: Parity 117,121: one sum per home; no duplicate import.
- Angular templates: no
- Recommended executor: CLI lane, TypeScript backend implementation; tier/effort via ptah_route_decide
- Parallel-safe: yes (within its wave) | Execution mode: sequential (one lane)
- Fallback order: other family same capability -> same family other provider/model -> subagent
- Subagent reason: N/A | Review family: different from implementer
- Tasks: 1 | Depends on: C4d
- Phase: Codex | Phase review: code-logic
- Brief: `brief-C5c.md` | Required Skills: none

### Task C5c.1 — COMPLETE

- Lane: codex 3fc5323c; report: `report-C5c.md`. Coordinator fixes: D-75.

- Plan reference: implementation-plan.md:262,263,264

## Batch C5d: C-COST — COMPLETE

- Goal: Snapshot selection by projected connection and owner; `codex-api -> openai-codex` family mapping.
- Shape: logic
- Estimated weight (tokens): ~6k (estimated: cited line ranges + write files + 10% framing)
- Actual weight (lane tokens): pending
- Write set:
  - modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/backend/rpc-handlers/src/lib/services/plan-limits-snapshot.service.ts`
  - modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/backend/rpc-handlers/src/lib/services/plan-limits-snapshot.service.spec.ts`
  - modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/shared/src/lib/providers/usage-attribution.ts`
  - modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/shared/src/lib/providers/usage-attribution.spec.ts`
- Read set: plan rows :263, :264, :266 and their anchors
- Contract excerpts: quoted in `brief-C5d.md`
- Verify (coordinator inner loop): `npm run verify -- --related -p @ptah-extension/rpc-handlers,@ptah-extension/shared` ; `npm run verify -- -t lint,typecheck -p @ptah-extension/rpc-handlers,@ptah-extension/shared`
- Acceptance: Both entries discoverable; stale values marked inactive.
- Angular templates: no
- Recommended executor: CLI lane, TypeScript backend implementation; tier/effort via ptah_route_decide
- Parallel-safe: yes (within its wave) | Execution mode: sequential (one lane)
- Fallback order: other family same capability -> same family other provider/model -> subagent
- Subagent reason: N/A | Review family: different from implementer
- Tasks: 1 | Depends on: C5b
- Phase: Codex | Phase review: code-logic
- Brief: `brief-C5d.md` | Required Skills: none

### Task C5d.1 — COMPLETE

- Lane: codex 427566ac; report: `report-C5d.md`. Coordinator fixes: D-76.

- Plan reference: implementation-plan.md:263,264,266

## Batch C6a: C-VIEW — COMPLETE

- Goal: D-9, #1764-merged path: delete the `codexSignInLabels` helper; label sites read `credentialLabels(id)`; replace "Provider sign-in" drawer copy (issue #1771 D4).
- Shape: logic
- Estimated weight (tokens): ~10k (estimated: cited line ranges + write files + 10% framing)
- Actual weight (lane tokens): pending
- Write set:
  - delete (move): `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/frontend/chat/src/lib/settings/providers/codex-sign-in-mode.ts`
  - modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/frontend/chat/src/lib/settings/providers/main-agent-options.ts`
  - modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/frontend/chat/src/lib/settings/providers/main-agent-options.spec.ts`
  - modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/frontend/chat/src/lib/settings/providers/provider-consumer-rows.ts`
  - modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/frontend/chat/src/lib/settings/providers/providers-settings.component.ts`
  - modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/frontend/chat/src/lib/settings/providers/connection-detail-drawer.component.ts`
- Read set: plan rows :276, :277 and their anchors; design-spec.md:161-179
- Contract excerpts: quoted in `brief-C6a.md`
- Verify (coordinator inner loop): `npm run verify -- --related -p @ptah-extension/chat` ; `npm run verify -- -t lint,typecheck -p @ptah-extension/chat` ; `npm run verify -- -t typecheck-templates -p ptah-extension-webview`
- Acceptance: Parity 95: no `codexSignInLabels` or `signInMode` reads left in chat; ChatGPT vs API key labels by id even with stale billing; wizard browser/device toggle untouched. The helper deletion is a replacement, not a capability removal.
- Angular templates: yes, Electron visual review
- Recommended executor: CLI lane, TypeScript Angular implementation; tier/effort via ptah_route_decide
- Parallel-safe: yes (within its wave) | Execution mode: sequential (one lane)
- Fallback order: other family same capability -> same family other provider/model -> subagent
- Subagent reason: N/A | Review family: different from implementer
- Tasks: 1 | Depends on: GEMINI
- Phase: Codex | Phase review: code-logic + visual
- Brief: `brief-C6a.md` | Required Skills: angular-developer

### Task C6a.1 — COMPLETE

- Lane: codex 873f3836; report: `report-C6a.md`. Coordinator fixes: D-76.

- Plan reference: implementation-plan.md:276,277

## Batch C6b: C-VIEW — COMPLETE (codex 0eb0a46f, C-W9)

- Goal: Remove the derived `signInMode`; Codex state resolver (§6.2 C1-C18 states and actions).
- Shape: logic
- Estimated weight (tokens): ~11k (estimated: cited line ranges + write files + 10% framing)
- Actual weight (lane tokens): pending
- Write set:
  - modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/frontend/core/src/lib/services/providers-settings.types.ts`
  - modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/frontend/core/src/lib/services/providers-settings-state.service.ts`
  - modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/frontend/core/src/lib/services/providers-settings-state.service.spec.ts`
  - modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/frontend/chat/src/lib/settings/providers/provider-connection-card.state.ts`
  - modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/frontend/chat/src/lib/settings/providers/provider-connection-card.state.spec.ts`
- Read set: plan rows :276, :278, :284, :285, :286, :287, :288, :289, :290, :291, :292 and their anchors; design-spec.md:119-160
- Contract excerpts: quoted in `brief-C6b.md`
- Verify (coordinator inner loop): `npm run verify -- --related -p @ptah-extension/chat,@ptah-extension/core` ; `npm run verify -- -t lint,typecheck -p @ptah-extension/chat,@ptah-extension/core`
- Acceptance: C1-C18 field fixtures; parity 93,96.
- Angular templates: no
- Recommended executor: CLI lane, TypeScript Angular implementation; tier/effort via ptah_route_decide
- Parallel-safe: yes (within its wave) | Execution mode: sequential (one lane)
- Fallback order: other family same capability -> same family other provider/model -> subagent
- Subagent reason: N/A | Review family: different from implementer
- Tasks: 1 | Depends on: C6a, C3a
- Phase: Codex | Phase review: code-logic
- Brief: `brief-C6b.md` | Required Skills: angular-developer

### Task C6b.1 — COMPLETE

- Plan reference: implementation-plan.md:276,278,284,285,286,287,288,289,290,291,292

## Batch C6c: C-VIEW — COMPLETE (codex d0bd922f, C-W9)

- Goal: Pure §9 confirmation model; add the `[codex-api, openai-codex]` pair.
- Shape: logic
- Estimated weight (tokens): ~8k (estimated: cited line ranges + write files + 10% framing)
- Actual weight (lane tokens): pending
- Write set:
  - create: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/frontend/chat/src/lib/settings/providers/codex-connection-confirmation.ts`
  - create: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/frontend/chat/src/lib/settings/providers/codex-connection-confirmation.spec.ts`
  - modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/frontend/chat/src/lib/settings/providers/connection-pairs.ts`
  - modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/frontend/chat/src/lib/settings/providers/connection-pairs.spec.ts`
- Read set: plan rows :272, :279 and their anchors; design-spec.md:204-267
- Contract excerpts: quoted in `brief-C6c.md`
- Verify (coordinator inner loop): `npm run verify -- --related -p @ptah-extension/chat` ; `npm run verify -- -t lint,typecheck -p @ptah-extension/chat`
- Acceptance: §9 truth table incl. A/B/C/D/E/F/H/I and stale or forged variants.
- Angular templates: no
- Recommended executor: CLI lane, TypeScript Angular implementation; tier/effort via ptah_route_decide
- Parallel-safe: yes (within its wave) | Execution mode: sequential (one lane)
- Fallback order: other family same capability -> same family other provider/model -> subagent
- Subagent reason: N/A | Review family: different from implementer
- Tasks: 1 | Depends on: C3a
- Phase: Codex | Phase review: code-logic
- Brief: `brief-C6c.md` | Required Skills: angular-developer

### Task C6c.1 — COMPLETE

- Plan reference: implementation-plan.md:272,279

## Batch C6d: C-VIEW — COMPLETE (codex 0903bc1f, C-W10)

- Goal: Codex key editor moves to the `codex-api` drawer with confirmations.
- Shape: logic
- Estimated weight (tokens): ~11k (estimated: cited line ranges + write files + 10% framing)
- Actual weight (lane tokens): pending
- Write set:
  - modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/frontend/chat/src/lib/settings/providers/connection-drawer/codex-api-key-block.component.ts`
  - modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/frontend/chat/src/lib/settings/providers/connection-drawer/codex-api-key-block.component.spec.ts`
  - modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/frontend/chat/src/lib/settings/providers/connection-drawer/credentials-tab.component.ts`
  - modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/frontend/chat/src/lib/settings/providers/connection-drawer/credentials-tab.component.spec.ts`
- Read set: plan rows :279 and their anchors; design-spec.md:204-299
- Contract excerpts: quoted in `brief-C6d.md`
- Verify (coordinator inner loop): `npm run verify -- --related -p @ptah-extension/chat` ; `npm run verify -- -t lint,typecheck -p @ptah-extension/chat` ; `npm run verify -- -t typecheck-templates -p ptah-extension-webview`
- Acceptance: Parity 52,58,60-64,68,84: cancel at confirm keeps the draft; partial success clears it and offers retry, replace or remove.
- Angular templates: yes, Electron visual review
- Recommended executor: CLI lane, TypeScript Angular implementation; tier/effort via ptah_route_decide
- Parallel-safe: yes (within its wave) | Execution mode: sequential (one lane)
- Fallback order: other family same capability -> same family other provider/model -> subagent
- Subagent reason: N/A | Review family: different from implementer
- Tasks: 1 | Depends on: C6b, C6c
- Phase: Codex | Phase review: code-logic + visual
- Brief: `brief-C6d.md` | Required Skills: angular-developer

### Task C6d.1 — COMPLETE

- Plan reference: implementation-plan.md:279

## Batch C6e: C-VIEW — COMPLETE (codex 9576c35a, C-W9)

- Goal: ChatGPT sign-in gated by confirm B on API and unknown homes, wizard included.
- Shape: logic
- Estimated weight (tokens): ~10k (estimated: cited line ranges + write files + 10% framing)
- Actual weight (lane tokens): pending
- Write set:
  - modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/frontend/chat/src/lib/settings/providers/connection-drawer/codex-sign-in-block.component.ts`
  - modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/frontend/chat/src/lib/settings/providers/connection-drawer/codex-sign-in-block.component.spec.ts`
  - modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/frontend/chat/src/lib/settings/providers/connection-drawer/codex-agent-behavior.component.ts`
  - modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/frontend/core/src/lib/services/codex-sign-in.service.ts`
  - modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/frontend/core/src/lib/services/codex-sign-in.service.spec.ts`
  - modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/frontend/core/src/lib/services/auth-state.service.ts`
- Read set: plan rows :280, :293 and their anchors; design-spec.md:204-267
- Contract excerpts: quoted in `brief-C6e.md`
- Verify (coordinator inner loop): `npm run verify -- --related -p @ptah-extension/chat,@ptah-extension/core` ; `npm run verify -- -t lint,typecheck -p @ptah-extension/chat,@ptah-extension/core` ; `npm run verify -- -t typecheck-templates -p ptah-extension-webview`
- Acceptance: Parity 79,80,81: progress, device code copy, restart and cancel kept; behavior/sandbox only on OpenAI Codex.
- Angular templates: yes, Electron visual review
- Recommended executor: CLI lane, TypeScript Angular implementation; tier/effort via ptah_route_decide
- Parallel-safe: yes (within its wave) | Execution mode: sequential (one lane)
- Fallback order: other family same capability -> same family other provider/model -> subagent
- Subagent reason: N/A | Review family: different from implementer
- Tasks: 1 | Depends on: C3c
- Phase: Codex | Phase review: code-logic + visual
- Brief: `brief-C6e.md` | Required Skills: angular-developer

### Task C6e.1 — COMPLETE

- Plan reference: implementation-plan.md:280,293

## Batch C6f: C-VIEW — COMPLETE (codex d3aaeca2, C-W10)

- Goal: Consumers and dashboard for the Codex pair: system lane counted once under the confirmed id; O1 hint; Codex API usage-only title.
- Shape: logic
- Estimated weight (tokens): ~11k (estimated: cited line ranges + write files + 10% framing)
- Actual weight (lane tokens): pending
- Write set:
  - modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/frontend/chat/src/lib/settings/providers/connection-usage.ts`
  - modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/frontend/chat/src/lib/settings/providers/connection-usage.spec.ts`
  - modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/frontend/chat/src/lib/settings/providers/providers-settings.component.ts`
  - modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/frontend/chat/src/lib/settings/providers/providers-settings.component.spec.ts`
  - modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/frontend/dashboard/src/lib/components/plan-limits/provider-limit-card.view-model.ts`
  - modify: `/home/abdo/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109/libs/frontend/dashboard/src/lib/components/plan-limits/provider-limit-card.view-model.spec.ts`
- Read set: plan rows :280, :281, :293 and their anchors; design-spec.md:300-308
- Contract excerpts: quoted in `brief-C6f.md`
- Verify (coordinator inner loop): `npm run verify -- --related -p @ptah-extension/chat,@ptah-extension/dashboard` ; `npm run verify -- -t lint,typecheck -p @ptah-extension/chat,@ptah-extension/dashboard` ; `npm run verify -- -t typecheck-templates -p ptah-extension-webview`
- Acceptance: Parity 98,104,119,120: "Codex home total, all keys. Not split by key."; never highlight both owners.
- Angular templates: yes, Electron visual review
- Recommended executor: CLI lane, TypeScript Angular implementation; tier/effort via ptah_route_decide
- Parallel-safe: yes (within its wave) | Execution mode: sequential (one lane)
- Fallback order: other family same capability -> same family other provider/model -> subagent
- Subagent reason: N/A | Review family: different from implementer
- Tasks: 1 | Depends on: C6a, C6b, C6e
- Phase: Codex | Phase review: code-logic + visual
- Brief: `brief-C6f.md` | Required Skills: angular-developer

### Task C6f.1 — COMPLETE

- Plan reference: implementation-plan.md:280,281,293

