# Code Logic Review: live-run fixes (D1–D4), `TASK_2026_2391_6671`

Scope: the uncommitted diff on top of `fc7aa8cfd8`, plus the two untracked e2e files. I read decisions 16–20, `live-fix-report.md` and every changed file in full where it carries logic.
Check run: `npx jest ... --runTestsByPath mcp-gateway.service.spec.ts` passed 60 of 60 (`.ptah/tmp/review-live-fixes-jest.log`).
Verdict: **REVISE**. There are 0 blocking, 1 serious, 3 moderate and 3 minor findings.

## Serious

### S1 — If the run is killed or times out, the user's real `~/.ptah/mcp-installed.json` is not restored
- File: `apps/ptah-electron-e2e/src/specs/lanes/lane-mcp-parity-evidence.spec.ts:385-388` (backup and register) and `:495-502` (restore in `finally`).
- Scenario: the restore runs only in the test body's `finally`. Three cases bypass it:
  - Playwright test timeout. `test.setTimeout(1_800_000)`, and the waits inside are 180 s launch, 300 s poll, 720 s completions and 180 s audit. Playwright abandons the pending test promise and then tears the worker down.
  - Ctrl-C.
  - A worker crash.
- In all three cases the user's real intent store keeps `parity-echo` and `context7`. They point at a scratch workspace and at `npx @upstash/context7-mcp@latest`, and the user's own Ptah then serves them. The backup survives only in `os.tmpdir()`, and nothing tells the user it is there.
- Every catchable failure path is correct:
  - The byte-for-byte check runs at `:142`.
  - The write keeps the real path of a symlinked file (`realpathSync` + `atomicWrite`).
  - The backup is kept when the restore throws, because `restore?.()` sits before the `try` that removes `scratch`.
- Fix (best first):
  - (a) Point the app at a scratch intent store through an env or path override, so `$HOME` is never written.
  - (b) Otherwise, do the backup and restore in a worker-scoped fixture or `test.afterAll`. Also register `process.once('SIGINT'|'exit')` to run a synchronous restore. Print the backup path when the spec starts.

## Moderate

### M1 — D1 widens what agy may auto-grant, and after D2 nothing legitimate needs the hyphen
- File: `libs/backend/acp-runtime/src/lib/profiles/antigravity-acp-profile.ts:170,172`.
- Scenario: agy also loads the user's shared `~/.gemini/config/mcp_config.json` (`:121-127`). Suppose a user server key starts with `ptah_lane` followed by a hyphen, for example `ptah_lane-fs`. Its tools appear as `mcp_ptah_lane-fs_write`. That name now matches `[\w-]+` and is granted under `plan`/`auto-edit` with `kind: other`. The old `\w+` did not match it.
- D2 now makes every gateway name `[A-Za-z0-9_]`, and the host tools are `ptah_*`. Hyphens therefore never reach the lane's own server, and the widening adds only attack surface.
- Pre-existing and not caused by this diff:
  - `mcp_ptah_lane_x_*` look-alikes, where a user server is literally named `ptah_lane_x`, already matched `\w+`.
  - `kind === undefined` passes at `:187`.
- Exec and edit kinds are still refused at `:187`, because a non-`other` kind returns false before any name test. The changed spec rows at `antigravity-acp-profile.spec.ts:154-187` confirm this.
- Fix: revert both matchers to `[A-Za-z0-9_]+` and keep the hyphen rows as **refused** cases. Optionally, require a `kind` of `other` instead of allowing `undefined`.

### M2 — A gateway name now depends on the server's sibling tools, so names are no longer stable when an upstream adds a tool
- Files: `gateway-tool-list.ts:49-62` and `gateway-tool-naming.ts:183-196`.
- Scenario: a server lists `query-docs`, and the gateway serves `ctx__query_docs`. Later the upstream adds `query_docs`:
  - The new tool takes the bare name.
  - `query-docs` is renamed to `ctx__query_docs_<6hex>`.
  - A stored allow rule or the model's cached list for `ctx__query_docs` now silently refers to a **different upstream tool**.
- This is the one case where an exact-name allow rule moves to another tool instead of failing closed. It is rare, but the effect is the wrong tool being granted.
- The routing itself is correct and does not depend on list order:
  - `routes.set(name, {upstreamName: tool.name})` at `gateway-tool-list.ts:70`.
  - `callTool` resolves through that table (`mcp-gateway.service.ts:272-304`). An unknown old name returns `Unknown gateway tool` (`:281`).
  - The spec at `mcp-gateway.service.spec.ts` (new case) covers both list orders.
- Fix: accept the trade-off but document it in the PR note. Alternatively, always hash the tool part when it was changed by sanitizing, which keeps every name a function of that tool alone. Only that variant keeps the old "pure function" guarantee.

### M3 — Persisted state keyed by hyphenated names is orphaned, not migrated
- Every alias that contained `-` is renamed, for example `linear-tools` to `linear_tools`. Tool parts change too: hyphenated and dotted names are now bare underscores where they used to be hashed.
- Stored SDK allow rules such as `mcp__ptah__linear-tools__*` (`sdk-permission-handler.ts:88` prefix family) no longer match anything.
- Old aliases never contained `_`, because the old sanitizer mapped `_` to `-`. No new alias can therefore collide with an old stored rule, so this fails closed: the user is asked again.
- Fix: state this in the PR and release note. No code change is needed unless a silent re-prompt is unacceptable.

## Minor

- m1 `cli-adapter.utils.ts:480`: "under the reporting rules below" is accurate for `buildTaskPrompt`, where the messaging block and completion contract follow (`:640-651`). In `ptah-cli-spawn-options.service.ts:262-268` and `pi-cli.adapter.ts:515-520`, however, the policy is the **last** part of the system prompt, and the rules arrive in a separate user prompt. Suggested wording: "under the reporting rules in this prompt".
  - D3 otherwise holds. `ptah_agent_report` now appears only in `lane-reporting-contract.ts:43` and the MCP guidance. The policy is shorter than before, and the byte caps (`cli-adapter.utils.spec.ts:116,174`; `buildArgvTaskPrompt` `:659-666`) are unchanged.
- m2 `antigravity-acp-profile.spec.ts:186`: the execute-kind row lost its `name` field, so "execute + matching `name`" is no longer covered. Keep one row with both fields.
- m3 `lane-mcp-parity-evidence.spec.ts:432-437`: `completions.json` stores provider `preview` text of up to 160 characters, and `electron.png` is a full-page screenshot. Either can show an account email or an org name. No tokens or settings are written to the evidence folder: the settings copy goes to `scratch` with mode 0600 and is deleted at `:530`. If you keep the screenshot, redact the preview or note the possible exposure.
- Info: `registerUpstreams` (`:166`) creates `~/.ptah/` when it is missing, and the restore leaves that directory behind. This is harmless.

## Focus checklist

| Item | Result |
| --- | --- |
| D1: matchers limited to the lane's own server | PARTIAL. M1 adds new `ptah_lane-*` look-alikes. Exec and edit kinds are still refused. |
| D2: names use only `[A-Za-z0-9_]`, 53-char cap | OK. `VALID_GATEWAY_TOOL_NAME` and `isValidGatewayToolName` run on every name (`naming.ts:50,199-221`). The tool budget is at least 53−2−25=26, so the hash slice never goes negative. |
| D2: aliases contain no `__` | OK. `[^a-z0-9]+` becomes a single `_`, with trimming (`naming.ts:60-68`). `ptah` stays reserved (`:171`). Aliases that collide after normalizing get the 4-hex suffix. |
| D2: `query-docs` vs `query_docs` | OK. The canonical spelling stays bare and the other gets `_<6hex>`, in any order. See M2 for stability. |
| D2: calls route to the exact upstream name | OK (`gateway-tool-list.ts:70`, `mcp-gateway.service.ts:304`). |
| D2: consumers that parse `__` | Display only: `permission-description.ts:41` and `tool-target.utils.ts:388`. Neither depends on hyphens. No other importer of the naming module exists outside the `gateway/` folder and `server-sources.ts`. |
| D3: report rule stated once, byte caps kept | OK, see m1. |
| D4: restore byte-for-byte on every failure path | Holds for catchable paths, not for timeout, kill or SIGINT (S1). |
| D4: opt-in only | OK. `test.skip(PTAH_EVIDENCE !== '1')` at `:355`, and `.github/workflows/electron-e2e.yml` never sets it. |
| D4: no secrets in evidence | OK, with the m3 caveat. |

## Decisions

- I rate S1 as serious and not blocking. The spec is opt-in and developer-only, and the backup survives in the temp folder. The cost is a quietly altered user config.
- I rate M2 as moderate. It needs an upstream to ship two spellings of one tool name.
