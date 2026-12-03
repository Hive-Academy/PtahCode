# TASK_2026_2391_6671 live-run fixes

Reviewed decisions 16–20 and the saved Electron run in
`.ptah/tmp/electron-evidence/lane-mcp-parity-gfAEGh/`. Main Claude, Codex and
Kimi wrote audit files and both gateway calls succeeded. Codex and Kimi
reported one completion block and respectively two and four report-rule
mentions. Antigravity ended with `no-deliverable` after refusing the gateway
call. Grok ended with `failed` after exhausting its account usage balance.
The saved markdown summary recorded the audit as interrupted before
validation when the second Send click timed out.

## D1 — Antigravity gateway permission matching

- `libs/backend/acp-runtime/src/lib/profiles/antigravity-acp-profile.ts:169`
  accepts hyphens in both the Ptah lane tool name and title matchers. The
  existing kind check still refuses execute requests.
- `libs/backend/acp-runtime/src/lib/profiles/antigravity-acp-profile.spec.ts:153`
  covers both hyphenated examples under plan and auto-edit and verifies the
  execute-kind refusal.

## D2 — Canonical gateway names and reverse routes

- `libs/backend/cli-agent-runtime/src/lib/mcp-directory/gateway/gateway-tool-naming.ts:50`
  limits emitted names to ASCII letters, digits and underscores. Aliases
  lowercase, collapse and trim separators. Upstream tool parts replace
  invalid characters with underscores and retain case. Names keep the
  `__` separator and 53-character cap.
- `libs/backend/cli-agent-runtime/src/lib/mcp-directory/gateway/gateway-tool-list.ts:49`
  detects normalized collisions before publishing routes. A canonical tool
  keeps its spelling and colliding normalized names receive six hex digits
  from the hash of the original name. Alias collisions retain the four-digit
  suffix and the `ptah` reservation. The route table stores the exact original
  upstream name at line 70. `mcp-gateway.service.ts:272` resolves the served
  name through that table and passes `route.upstreamName` at line 304.
- `libs/backend/cli-agent-runtime/src/lib/mcp-directory/gateway/gateway-tool-naming.spec.ts:23`
  pins alias normalization, the reserved alias, the character set, the length
  budget and hash suffixes. `mcp-gateway.service.spec.ts:585` exercises
  independent routes for colliding spellings in both upstream list orders.
  `libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-core/lane-mcp-gateway-parity.spec.ts:193`
  calls `context7__query_docs` via MCP `tools/call` and asserts upstream
  `query-docs` for both plain and Antigravity-tagged requests.
- Consumer audit covered `server-sources.ts:100` for alias construction and
  `mcp-gateway.service.ts:485` for alias assignment. The MCP bridge forwards
  the served name at `libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-core/gateway-tool-bridge.ts:365`.
  The SDK permission code
  uses the Ptah prefix and host-name registry via
  `libs/backend/agent-sdk/src/lib/permission/gateway-approval-gate.ts:100`
  and `libs/backend/agent-sdk/src/lib/helpers/gateway-session-wiring.ts:50`.
  Renderer labels accept the full suffix and format underscores in
  `libs/frontend/chat-ui/src/lib/utils/tool-target.utils.ts:408` and
  `libs/frontend/chat-ui/src/lib/molecules/agent-card/agent-card-output.component.ts:405`.
  Direct consumer edits were gateway list construction, the Antigravity
  matchers and the Electron audit. The SDK and renderer required no edits.
  The Ptah dependency graph was partial and `ptah_lsp_references` returned
  zero qualified hits for the naming symbols. Scoped Ptah and native text
  searches supplied the cross-check.

## D3 — Single reporting instruction

- `libs/backend/cli-agent-runtime/src/lib/cli-agents/cli-adapters/cli-adapter.utils.ts:480`
  directs headless lanes to decide from evidence and refers reserved
  escalations to the reporting rules below.
- `cli-adapter.utils.spec.ts:141` pins the wording.
  `libs/backend/vscode-lm-tools/src/lib/code-execution/lane-policy-sync.spec.ts:124`
  verifies the headless line leaves the reporting tool name to the reporting rules.

## D4 — Electron evidence

All references below are to
`apps/ptah-electron-e2e/src/specs/lanes/lane-mcp-parity-evidence.spec.ts`.

- Line 239 waits for the active turn to end and Send to become enabled before
  clicking. Lines 329 and 427 record terminal envelope verdicts, stop reasons
  and previews directly. A missing audit produces a `no file` row and usage
  or authentication stops are recorded as `SKIPPED`. The run no longer needs
  a second prompt to classify missing files.
- Line 291 strips the known Ptah vendor prefixes. Line 311 compares gateway
  names using lowercase ASCII alphanumerics, including the single-separator
  Kimi form. Line 301 excludes the five interactive-only cron writes from the
  Claude reference when comparing lane inventories.
- Line 325 still asserts one completion block for each lane with evidence.
  Line 490 logs the self-reported reporting count in the run summary.
- Verification is the Electron e2e TypeScript check and targeted lint below.
  The saved Electron run was input evidence. A fresh Playwright run remains
  for the coordinating session under the CLI lane verification rules.

## Decisions

- **Collision handling.** Prefer the canonical upstream spelling when one
  exists. Hash the changed spelling when it collides, using the existing
  suffix format. Alternatives included hashing every normalized tool and
  picking the first listed name. The requested `context7__query_docs`
  spelling and order-independent routing favor collision-only hashing.
  The change is reversible in the name builder. Existing exact-name allow
  rules for renamed gateway tools may require re-approval.
- **Evidence collection.** Use host completion envelopes instead of an extra
  model turn. The terminal RPC supplies the verdict and structured
  `usage-limit` and `auth` stop reasons. The earlier follow-up could not
  complete once Send stayed disabled. This evidence-only change is reversible
  in the spec. Terminal messages in the RPC preview are limited to 160
  characters, so the verdict and stop reason are retained alongside it.

## Checks

The focused commands ran sequentially. Logs are under
`.ptah/tmp/lane-mcp-live-fix-*.log`. Both attempts at scoped
`ptah_get_diagnostics` returned “TypeScript check still running after 45s”.
Direct TypeScript project checks provide the compiler results below. Jest
reported a config-loading warning for each `jest.config.ts` and completed all
8 suites.

### jest-acp

```sh
npx jest --config libs/backend/acp-runtime/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/acp-runtime/src/lib/profiles/antigravity-acp-profile.spec.ts
```

```text
Test Suites: 1 passed, 1 total
Tests:       64 passed, 64 total
Snapshots:   0 total
Time:        13.896 s
Exit code:   0
```

### jest-cli

```sh
npx jest --config libs/backend/cli-agent-runtime/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/cli-agent-runtime/src/lib/mcp-directory/gateway/gateway-tool-naming.spec.ts libs/backend/cli-agent-runtime/src/lib/mcp-directory/gateway/mcp-gateway.service.spec.ts libs/backend/cli-agent-runtime/src/lib/cli-agents/cli-adapters/cli-adapter.utils.spec.ts libs/backend/cli-agent-runtime/src/lib/mcp-directory/gateway/server-sources.spec.ts
```

```text
Test Suites: 4 passed, 4 total
Tests:       241 passed, 241 total
Snapshots:   0 total
Time:        12.581 s
Exit code:   0
```

### jest-lm

```sh
npx jest --config libs/backend/vscode-lm-tools/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/vscode-lm-tools/src/lib/code-execution/lane-policy-sync.spec.ts libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-core/lane-mcp-gateway-parity.spec.ts libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-core/gateway-tool-bridge.spec.ts
```

```text
Test Suites: 3 passed, 3 total
Tests:       15 passed, 15 total
Snapshots:   0 total
Time:        22.026 s
Exit code:   0
```

### TypeScript and ESLint

Each command exited 0 and produced an empty output tail.

```sh
npx tsc --noEmit --project libs/backend/acp-runtime/tsconfig.lib.json
npx tsc --noEmit --project libs/backend/acp-runtime/tsconfig.spec.json
npx tsc --noEmit --project libs/backend/cli-agent-runtime/tsconfig.lib.json
npx tsc --noEmit --project libs/backend/cli-agent-runtime/tsconfig.spec.json
npx tsc --noEmit --project libs/backend/vscode-lm-tools/tsconfig.lib.json
npx tsc --noEmit --project libs/backend/vscode-lm-tools/tsconfig.spec.json
npx tsc --noEmit --project apps/ptah-electron-e2e/tsconfig.spec.json
npx eslint libs/backend/acp-runtime/src/lib/profiles/antigravity-acp-profile.ts libs/backend/acp-runtime/src/lib/profiles/antigravity-acp-profile.spec.ts libs/backend/cli-agent-runtime/src/lib/mcp-directory/gateway/gateway-tool-naming.ts libs/backend/cli-agent-runtime/src/lib/mcp-directory/gateway/gateway-tool-list.ts libs/backend/cli-agent-runtime/src/lib/mcp-directory/gateway/gateway-tool-naming.spec.ts libs/backend/cli-agent-runtime/src/lib/mcp-directory/gateway/mcp-gateway.service.spec.ts libs/backend/cli-agent-runtime/src/lib/cli-agents/cli-adapters/cli-adapter.utils.ts libs/backend/cli-agent-runtime/src/lib/cli-agents/cli-adapters/cli-adapter.utils.spec.ts libs/backend/vscode-lm-tools/src/lib/code-execution/lane-policy-sync.spec.ts libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-core/lane-mcp-gateway-parity.spec.ts apps/ptah-electron-e2e/src/specs/lanes/lane-mcp-parity-evidence.spec.ts
```
