# Code Logic Review — `TASK_2026_2350_e21a`

## Summary

| Metric              | Value                                |
| ------------------- | ------------------------------------- |
| Overall score       | 5/10                                  |
| Assessment          | NEEDS_REVISION                        |
| Blocking issues     | 1                                     |
| Serious issues      | 0                                     |
| Moderate issues     | 2                                     |
| Failure modes found | 2                                     |

Scope reviewed: the full working-tree diff against `main` (225 files, +1693/-11455),
read in full for every file in the brief's risk list, plus the lane-spawn-policy
machinery those files feed into (`lane-spawn-policy.ts`, `cli-lane-policy-resolver.ts`,
`cli-lane-defaults.types.ts`) that the brief did not name but that the new Kimi
manifest's correctness depends on. `context.md` read in full. Not independently
re-run: `npm run verify` (per instructions — verification already reported green).

## Five logic questions

### 1. How does this fail silently?

- The clearest silent failure is **not** a runtime swallow — it is a design mismatch
  that fails loudly but in a place nobody is asserting against: `KimiCliAdapter.capabilities()`
  (`libs/backend/cli-agent-runtime/src/lib/cli-agents/cli-adapters/kimi-cli.adapter.ts:119-124`)
  marks all four permission modes `'unsupported'`. `resolveCliLaneDefaultPair`
  (`libs/shared/src/lib/types/cli-lane-defaults.types.ts:48-68`) can then never pick a
  built-in default for Kimi, and `resolveCliLanePolicy`
  (`libs/backend/cli-agent-runtime/src/lib/cli-agents/cli-lane-policy-resolver.ts:140-148`)
  throws `LaneSpawnPolicyError` for every spawn that does not carry an explicit
  permission. The unit test added for this adapter
  (`kimi-cli.adapter.spec.ts:102-113`) asserts exactly the broken state
  ("declares no usage source and no native permission flags") without ever
  exercising `resolveCliLanePolicy`/`validateLaneSpawnPolicy`, so the suite is green
  while the integration is dead. See **Blocking issues** below.
- Minor silent-pass case: `keyAuthMode` / `keyFallback()` in
  `libs/frontend/chat/src/lib/settings/providers/connection-drawer/credentials-tab.component.ts:61-64,452`
  still reads `AnthropicProvider.apiKeyFallback` from the registry. With no entry
  setting it `true` any more, the branch is permanently dead — confirmed harmless
  (verified below), but it is a silent "feature" that looks live in the component and
  is not: a future registry entry that sets `apiKeyFallback: true` again would
  silently re-activate UI behaviour nobody is testing for today.

### 2. What user action produces unexpected behaviour?

- A user who selects Kimi as a CLI lane (or as the `kimi-cli` main-chat provider
  session) and runs it with the product's normal default flow (no explicit
  permission override) gets a `LaneSpawnPolicyError` instead of a running lane —
  the entire feature this PR exists to ship. This is the same Blocking issue as
  question 1, reached through the UI instead of through test code.
- A user who explicitly picks "yolo" for a Kimi lane in the UI (if the UI even
  offers it — see Moderate issues) also gets refused, because `yolo`'s `state` is
  `'unsupported'` too (`kimi-cli.adapter.ts:123`), unlike Grok where `yolo` is the
  one mode marked `'supported'` (`grok-cli.adapter.ts:203`) specifically so a
  default exists.

### 3. What input data produces a wrong answer?

- No clear wrong-answer (as opposed to hard failure) path was found in the
  reviewed files. The removed/kept `apiKeyFallback` branch (question 1) renders a
  value that happens to coincide with the correct one today, which is a "right
  answer by accident" rather than a wrong one, but is fragile per the note above.
- `PROFILE_TABLE.kimi.ptahMcpToolPrefix = 'mcp_ptah_'` (`provider-session-composition.ts:124`)
  is an explicitly-documented guess. If Kimi's agent happens to name tool calls
  with that exact prefix for a reason unrelated to the documented assumption, the
  UI would relabel the wrong tool calls as "Ptah" tools. The code comment already
  accepts this risk ("simply never matches... instead of mislabeling something
  else"), which undersells the one way it *could* mislabel: a coincidental prefix
  match. Noted as a low-probability Moderate concern, not blocking, since the
  documented fallback (no match) is the overwhelmingly likely outcome.

### 4. What happens when a dependency fails?

- `kimi acp` exiting or refusing to spawn is handled the same way Grok's and
  Antigravity's ACP processes are (shared `createProviderSessionLaneHandle` /
  `createAcpProviderSessionRuntime` machinery, unchanged by this diff) — not
  specific to this PR's risk surface, and no Kimi-specific regression found there.
- A Kimi `kimi acp` process that sends usage-looking data in some future CLI
  version will be silently dropped: `kimiAcpProfile` sets no `extensions.usage`
  reader (`kimi-acp-profile.ts` — no `extensions` key at all), and Kimi is in
  `NO_USAGE_SOURCE_CLIS` (`lane-limit-lookup.service.ts:143`). This is the
  documented, evidence-based decision in `context.md` ("Live ACP usage: Kimi
  sends no billing-relevant usage today") — correctly implemented, not a defect.

### 5. What is missing that the requirements never mentioned?

- An integration-level test that actually spawns (or calls
  `resolveCliLanePolicy`/`AgentSpawnEnvironment.resolveLanePolicy`) for `cli: 'kimi'`
  with no explicit permission and asserts it does **not** throw. Every other
  system CLI adapter's test suite implicitly relies on at least one `'supported'`
  permission mode existing; Kimi's test suite instead asserts the absence of any
  supported mode as if that were a feature, without a companion test proving the
  lane can still start. This is the test-coverage gap that let the Blocking issue
  ship.
- A documented note that Kimi's `/usage` slash-command probe (mentioned in
  `context.md`'s "Quota meter: CLI usage probe" section) was dropped in favour of
  `NO_USAGE_SOURCE_CLIS`. The context.md section describing the probe shape exists
  alongside the later "Live ACP usage" section that supersedes it; nothing in the
  diff implements a `kimi-cli-usage.source.ts`-style prober. That is consistent
  with the task's final decision, but there is no single file in the diff that
  says "the probe described above was abandoned for this reason" — only the two
  context.md sections juxtaposed. Not a code defect; a documentation-completeness
  note only.

## Failure modes

### Kimi lanes refuse to spawn under the default policy

- Trigger: any lane spawn for `cli: 'kimi'` (CLI lane or `kimi-cli` provider
  session) where the caller does not pass an explicit `permission`, and no saved
  `agentOrchestration.cliLaneDefaults.kimi` override exists. This is the default,
  common case for most callers (MCP tool spawns, UI defaults that rely on the
  adapter's built-in mode).
- Symptom: `LaneSpawnPolicyError` ("The kimi adapter supports no verified
  permission mode for a built-in default and no explicit permission was
  provided.") surfaces to the caller instead of a running Kimi session. A user
  explicitly requesting any of the four permission modes gets the same refusal
  via `validateLaneSpawnPolicy`, because every mode's `state` is `'unsupported'`.
- Evidence:
  `libs/backend/cli-agent-runtime/src/lib/cli-agents/cli-adapters/kimi-cli.adapter.ts:108-133`
  (`permissionModes: { plan: unverified(...), ask: unverified(...), 'auto-edit':
  unverified(...), yolo: unverified(...) }`, all built from the same `unverified()`
  helper that sets `state: 'unsupported'`);
  `libs/shared/src/lib/types/cli-lane-defaults.types.ts:54-67`
  (`resolveCliLaneDefaultPair` returns `{ unsupported: ... }` when no permission in
  `CLI_LANE_BUILT_IN_PERMISSION_ORDER` has `state === 'supported'`);
  `libs/backend/cli-agent-runtime/src/lib/cli-agents/cli-lane-policy-resolver.ts:140-148`
  (throws when `'unsupported' in pair && selectedPermission === undefined`);
  `libs/backend/cli-agent-runtime/src/lib/cli-agents/lane-spawn-policy.ts:72-83`
  (`validateLaneSpawnPolicy` refuses an explicit request too, since
  `permissionCapability.state !== 'supported'`).
  Contrast: `grok-cli.adapter.ts:203` keeps `yolo: { state: 'supported', nativeMode:
  '--always-approve', ... }` specifically so Grok always has a default; and
  `antigravity-acp-lane.ts:67-89` marks `plan`, `auto-edit` and `yolo` `'supported'`
  with `nativeMode` strings that describe pure ACP session modes (e.g. `'ACP mode
  plan'`), not CLI flags — proving the codebase already has a pattern for marking
  an ACP-round-trip-only permission mode `'supported'`, which Kimi's adapter does
  not use for any mode.
- Current handling: none. `kimi-cli.adapter.spec.ts:102-113` asserts the broken
  state directly (`expect(manifest.permissionModes[mode]?.state).toBe('unsupported')`
  for all four modes) and never calls `resolveCliLanePolicy` or
  `validateLaneSpawnPolicy`, so the test suite is green while the integration path
  is provably dead by static trace. I did not execute a live spawn or add a test
  to observe the throw at runtime (out of scope per the review brief: no `npm run
  verify`/new test runs), so this is reported as a high-confidence static-trace
  finding through four files, not an observed runtime failure.
- Recommendation: mark at least one Kimi permission mode (most plausibly `yolo`,
  matching the ACP `session/request_permission` auto-approve intent documented in
  `kimi-acp-profile.ts:12-15`) `state: 'supported'` with a `nativeMode` string
  describing the ACP-level behaviour (the `antigravity-acp-lane.ts` pattern), or
  add a regression test that proves a Kimi lane can be spawned with no explicit
  permission before merging. Confirm with the PR author whether `kimi acp`'s
  `session/request_permission` round trip can actually auto-approve when the lane
  harness answers yolo-style — if it cannot (i.e., it genuinely always needs a
  human in the loop, a materially different shape from Grok/Antigravity), then
  Kimi CLI lanes need either a redesigned default-resolution path (a new
  `LaneSupportState` value distinguishing "no default possible" from "always
  interactive") or an explicit product decision that Kimi lanes are unusable
  without the caller supplying `permission` on every spawn — which would then need
  to be documented and enforced consistently rather than discovered as a thrown
  error.

### `ptahMcpToolPrefix` guess can coincidentally mismatch

- Trigger: a future `kimi acp` release that happens to prefix its own tool calls
  with `mcp_ptah_` for a reason unrelated to Ptah's MCP attachment naming.
- Symptom: the renderer relabels an unrelated tool call as a "Ptah" tool call.
- Evidence: `apps/ptah-electron/src/di/provider-session-composition.ts:112-126`.
- Current handling: the comment documents the opposite failure (no match → no
  relabeling) but not this one; `load: false` and the rest of the row are
  otherwise conservative.
- Recommendation: no code change needed now (low probability, cosmetic-only
  impact); worth a one-line addition to the existing comment acknowledging the
  coincidental-match direction too, for the next person who revisits this file
  once a live `kimi acp` probe exists.

## Blocking issues

### Kimi CLI lanes cannot be spawned through the default policy-resolution path

- File:
  `libs/backend/cli-agent-runtime/src/lib/cli-agents/cli-adapters/kimi-cli.adapter.ts:108-133`
  (root cause), consumed by
  `libs/shared/src/lib/types/cli-lane-defaults.types.ts:48-68` and
  `libs/backend/cli-agent-runtime/src/lib/cli-agents/cli-lane-policy-resolver.ts:94-150`.
- Scenario: any spawn of `cli: 'kimi'` (lane or provider session) without an
  explicit `permission` in the request, which is the default/common case for most
  callers today.
- Impact: the feature this entire PR exists to deliver — Kimi usable as a system
  CLI lane and as a main-chat provider session — does not work end to end. Every
  other change in the diff (registry wiring, owner discovery, orphan sweep, DI
  registrations, test repoints) is correct in isolation but sits on top of an
  adapter that the lane-spawn policy will refuse by default.
- Fix: see **Failure modes → Kimi lanes refuse to spawn...** above for options.
  Minimum bar before merge: either mark one permission mode `'supported'` (with
  the ACP-round-trip `nativeMode` pattern `antigravity-acp-lane.ts` already
  establishes) or add a test that spawns/validates a Kimi lane end to end with no
  explicit permission and shows it does not throw, proving the current shape is
  intentional and the resolution logic has an exception the reviewer missed.

## Serious issues

None found in the reviewed files.

## Moderate and minor issues

- `apps/ptah-electron/src/di/provider-session-composition.ts:112-126` —
  `ptahMcpToolPrefix: 'mcp_ptah_'` coincidental-match risk; see Failure modes
  above. Moderate, cosmetic only.
- `apps/ptah-docs/src/content/docs/getting-started/signing-in.md:27` and
  `apps/ptah-docs/src/content/docs/providers/index.md:25` still list "Kimi Code"
  with a `/providers/kimi-code/` link, which now points at a removed provider
  entry. Outside the diff and outside this review's product-code scope (docs
  content, not logic), but flagged since it is a direct, visible consequence of
  this change that nothing in the diff addresses. Minor.

## Data flow

1. UI/MCP spawn request (`permission` optional) → `AgentProcessManager.doSpawn`
   (`agent-process-manager.service.ts:923`) — OK, unchanged by this diff.
2. `AgentSpawnEnvironment.resolveLanePolicy` → `resolveCliLanePolicy`
   (`cli-lane-policy-resolver.ts:94`) — reads `adapter.capabilities()`. For `kimi`,
   gap: no permission mode is `'supported'`, so with no explicit request this
   throws before a process ever spawns (see Blocking issues).
3. (If permission is explicit) `validateLaneSpawnPolicy`
   (`lane-spawn-policy.ts:63`) — gap: refuses the explicit request too, for the
   same reason.
4. (Hypothetically, if policy passed) `KimiCliAdapter.runSdk` →
   `createProviderSessionLaneHandle` with `kimiAcpProfile` — OK, structurally
   identical to Grok's `runSdk`.
5. `kimiAcpProfile.buildSpawn` → `{ args: ['acp'] }`, no permission flag threaded
   — OK, consistent with the profile's documented design (every mode answers
   through the ACP round trip).
6. `kimiAcpProfile.buildMcpServers` → maps `options.mcp` attachments through
   `toAcpMcpServer` — OK, identical pattern to Grok/Antigravity.
7. Provider registry: `KIMI_CLI_PROVIDER_ENTRY` appended to `ANTHROPIC_PROVIDERS`,
   `AnthropicProviderId`, `PROVIDER_SESSION_PROVIDER_IDS`
   (`provider-registry.ts:137,155,163`) — OK, mechanically correct, additive only.
8. `provider-session-composition.ts`'s `PROFILE_TABLE.kimi` row and
   `ELECTRON_PROVIDER_SESSION_PROFILES` — OK, generic over the profiles array
   (`profiles.map(...)` at line 341, 350), no singular/off-by-one assumption found.
9. `PlanLimitOwnerDiscoveryService.providerSessionOwner`'s `case 'kimi'` and
   `provider-session-orphan-sweep.ts`'s `PROFILE_BINARIES.kimi` — OK, consistent
   with the Grok/Antigravity pattern in the same files.
10. Removed `kimi-code` provider id, `KimiCodeTranslationProxy`, in-app login flow,
    `ownerForKimiCode` — OK, grep confirmed no dangling reference in `libs`/`apps`
    source outside documentation pages (item above) and the two intentional
    `.kimi-code` *directory name* references (`provider-owner.resolver.ts`,
    `kimi-cli.adapter.ts`), which are the CLI's real install path, not the removed
    registry id.

## Requirements fulfilment

| Requirement | Status | Gap |
| --- | --- | --- |
| Remove Kimi CLI OAuth reuse, spoofed headers, credential-file rotation | COMPLETE | Grep confirms no leftover `ownerForKimiCode`, `KimiCodeTranslationProxy`, or `kimi-code` registry id in source. |
| Add Kimi as a system ACP CLI (`'kimi'`), modeled on Grok | PARTIAL | Structurally modeled on Grok, but the permission-modes manifest diverges in a way that breaks default spawning (Blocking issue). |
| Quota meter: usage probe or documented no-usage-source fallback | COMPLETE | `kimi` is in `NO_USAGE_SOURCE_CLIS`; the live-ACP-usage finding in `context.md` documents why. |
| Kimi as a main-chat provider-session profile (owner addition) | PARTIAL | Wiring (registry, DI table, owner discovery, orphan sweep) is complete and generic, but inherits the same spawn-refusal defect since it shares `kimiAcpProfile`/`KimiCliAdapter`-equivalent capability data through the ACP runtime. |
| In-app Kimi sign-in removed, CLI matrix updated | COMPLETE | Not independently re-verified against the live UI (frontend-focused, delegated to this review's scope on backend/logic); diff shows consistent removal across service, state, and component files. |
| `apiKeyFallback` left as dead code, documented as a follow-up | COMPLETE | Confirmed the one live reader (`credentials-tab.component.ts:64,452`) always evaluates falsy now; genuinely dead, not a latent bug. |

Implicit requirements not addressed: a test proving a Kimi lane can actually
start under the product's default conditions (see Blocking issues and Five Logic
Questions #5).

## Edge cases

| Case | Handled | How | Concern |
| --- | --- | --- | --- |
| Spawn Kimi lane, no explicit permission | NO | `resolveCliLanePolicy` throws `LaneSpawnPolicyError` | This is the default path for most callers — Blocking. |
| Spawn Kimi lane, explicit `permission: 'yolo'` | NO | `validateLaneSpawnPolicy` refuses (`yolo` is `'unsupported'`) | Same root cause. |
| Kimi binary not installed | YES | `KimiCliAdapter.detect()` catches and reports `installed: false`, mirrors Grok | None. |
| Kimi not signed in (`kimi login` never run) | YES (by design) | No credential-file read; surfaces only through the ACP session's own auth-required error, documented explicitly | Acceptable per the architecture decision; untestable without a live binary, which this phase lacks. |
| Resuming a Kimi provider session | PARTIAL | `PROFILE_TABLE.kimi.load: false` conservatively disables history replay | Documented, deliberate, acceptable given no live probe exists. |
| Stale `anthropicProviderId: 'kimi-code'` setting after upgrade | YES | New id `kimi-cli` is distinct; `kimi-code` stays unknown to the registry so `ProviderAuthResolver`'s fail-closed guard keeps covering it (per context.md, not independently traced into `ProviderAuthResolver` in this review) | Not independently verified; flagged as a trust-but-note since it was asserted rather than traced. |

## Verdict

- Recommendation: REVISE
- Confidence: HIGH (the policy-refusal trace is a direct, four-file static read,
  not a guess; the two files establishing the comparison — Grok's native `yolo`
  flag and Antigravity's ACP-mode-as-`'supported'` pattern — are read in full)
- Top risk: Kimi CLI lanes and the Kimi main-chat provider session, the entire
  purpose of this PR, cannot be spawned under default conditions because no
  permission mode is marked `'supported'` in `KimiCliAdapter.capabilities()`,
  and the lane-spawn-policy machinery requires at least one to produce any
  built-in default.
- What a robust implementation would add: (1) a resolution for the permission-
  modes manifest — either mark one mode `'supported'` via the ACP-round-trip
  pattern `antigravity-acp-lane.ts` already uses, or extend `LaneSupportState`
  with a third value if Kimi's permission model is genuinely different enough
  that no default should exist, with `resolveCliLaneDefaultPair` and
  `resolveCliLanePolicy` updated to handle it explicitly rather than throwing;
  (2) an integration test (not just the isolated `capabilities()` assertion in
  `kimi-cli.adapter.spec.ts`) that spawns or validates a Kimi lane end to end
  with no explicit permission and shows it succeeds; (3) a one-line update to
  the two docs pages that still advertise "Kimi Code" sign-in at a URL this PR
  retires.
