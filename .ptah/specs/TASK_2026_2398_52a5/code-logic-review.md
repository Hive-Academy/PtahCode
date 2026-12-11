# Code Logic Review — `TASK_2026_2398_52a5`

## Summary

| Metric | Value |
| --- | --- |
| Overall score | 8/10 |
| Assessment | APPROVED |
| Blocking issues | 0 |
| Serious issues | 0 |
| Moderate issues | 0 |
| Failure modes found | 0 |

The prior findings are resolved in the current code. UI skill authoring now distinguishes source creation from native projection failure, accepts Codex/Antigravity's canonical Markdown transform, and passed the rebuilt Dev probe. An inactive full chat pane receives its own approval projection. The UI writer uses the same home resolver as plugin discovery. A fresh Codex CLI lane with an explicit slash skill reloads the native catalog within a five-second bound and refuses before a turn if the skill is absent. The locked Ptah Dev first-turn native skill probe passed 1/1 with a fresh proof artifact. The MCP authoring path has a separate native-copy assertion and passed live Codex invocation; rebuilt Dev Codex Luna and Grok connector/guidance probes passed. This is a code-logic approval of the examined paths. The carrier/context in this folder describe an older MCP follow-up, so the current provider-parity request and live fixture evidence define scope.

## Five logic questions

### 1. How does this fail silently?

The prior source-only UI failure no longer looks successful: `harness:create-skill` awaits `propagateWithReport`, validates refresh, health, native files, and manifest source, then throws `AuthoredSkillProjectionError` with the retained source path on failure (`harness-rpc.handlers.ts:373-458,577-610`). The native-copy comparison now uses the same transform as the rival target copy engine (`harness-rpc.handlers.ts:416-429`; `copy-engine.ts:163-170`). A fresh Codex lane with `/skill` resolves native skill input before `runTurn`; an empty catalog produces `LaneTurnInputRefusal` instead of a prose turn (`codex-app-server-lane.adapter.ts:1104-1147,1175-1189`). No supported current silent-failure scenario was found in these changed paths.

### 2. What user action produces unexpected behaviour?

The former two-pane case now renders an approval in the inactive owning pane: `ChatViewComponent` calls `unmatchedPermissionsForTab(resolvedTabId)` (`chat-view.component.ts:1479-1484`), and the test uses the real permission service while the active tab remains different (`chat-view.component.spec.ts:1615-1645`). No remaining unexpected user action was established.

### 3. What input data produces a wrong answer?

A report with `userLayer: 'failed'` or `'skipped'` is rejected; so are non-ok sources, a source collision, target `missing`/`foreign`/`keptLocalEdit`/`writeFailed`, a missing or differing canonical native file, and an absent or wrong manifest source (`harness-rpc.handlers.ts:378-455`). The pane projection uses the target tab's own message/tool tree rather than the active tab's (`permission-handler.service.ts:342-364`). No wrong-answer input was found in the reviewed cases.

### 4. What happens when a dependency fails?

A refresh rejection becomes `'failed'` (`harness-propagation.service.ts:195-220`); the UI RPC rejects rather than returning source-only success (`harness-rpc.handlers.ts:378-379,602-610`). A target write failure also rejects (`harness-rpc.handlers.ts:408-415`). A fresh Codex lane skill lookup error becomes `LaneTurnInputRefusal`, while an empty catalog is retried and then refused before the turn (`codex-app-server-lane.adapter.ts:1111-1147,1175-1189`). Each `skills/list` request has a bounded timeout and late timed-out replies are ignored (`codex-app-server-process.ts:348-378,465-550`). A Codex main-chat catalog timeout rejects before the first turn (`codex-chat-adapter.ts:449-464`), and ACP strict chat rejects a missing attachment before process open (`provider-session-pool.ts:367-383`).

### 5. What is missing that the requirements never mentioned?

The rebuilt Dev first-turn Codex CLI probe now has a passing proof artifact (`provider-parity-live.spec.ts:325-389`; `.ptah/tmp/provider-parity-live/codex-native-skill.json:1-5`). The parent composer explicitly selected Haiku, and the spawn prompt requested child model `gpt-6-luna`; the test does not independently inspect the child's reported model (`provider-parity-live.spec.ts:347-370`). Grok's corrected Dev probe listed and called the connector and read project guidance (`live-retest-results.md:13`); role delivery was not exercised there. The command picker exposes Codex native skills only after its context opens (`live-retest-results.md:11`); first-turn picker availability remains a UX limit.

## Failure modes

No supported failure mode remains in the re-reviewed fixes. Canonical Codex copy acceptance, stale body refusal, and wrong native name refusal are tested (`harness-rpc.handlers.spec.ts:733-791`). The first-turn Codex lane tests cover missing skill, failed catalog, native skill input, empty-then-ready catalog, and plain text without lookup (`codex-app-server-lane.adapter.spec.ts:379-461`). Protocol validation covers `forceReload` (`codex-protocol-validator.spec.ts:49-54`), matching the frozen schema (`codex-app-server-protocol.schema.json:20935-20951`). The opt-in Dev probe verified a spawn call and the unique proof file's exact content, then recorded only booleans (`provider-parity-live.spec.ts:325-389`; `codex-native-skill.json:1-5`). Earlier refresh/target/selection, inactive-pane, and Dev root tests remain in place.

## Blocking issues

None found.

## Serious issues

None found.

## Moderate and minor issues

None found in the re-reviewed logic. The final merge audit found no blocking lifecycle regression. `ptah_get_diagnostics` was unavailable for the merged Codex runtime and Electron DI files because its TypeScript check exceeded its 1024 MB limit; this report does not claim a diagnostics pass. The parent reported the post-merge Codex runtime test target, affected lint/typecheck, and final merged Dev Codex main/native lane 2/2 passing; those checks are the verification source.

## Data flow

1. UI `harness:create-skill` writes the source, then awaits a full propagation report (`harness-rpc.handlers.ts:566-586`) — OK.
2. It requires a refreshed user layer, valid health and source, a non-colliding skill, and a detected supported native target (`harness-rpc.handlers.ts:371-402`) — OK.
3. The UI writer stores its source under `resolvePtahHomeDir()/plugins` (`harness-fs.service.ts:96-123`), the same root `ContentDownloadService` uses for plugin discovery (`content-download.service.ts:97-102`). The resolver follows an absolute `PTAH_SETTINGS_DIR` and otherwise uses the normal home (`file-settings-manager.ts:72-94`); Electron Dev sets the isolated root before service construction (`apps/ptah-electron/src/main.ts:75-80`) — OK.
4. For each detected target it checks failure rows, native `SKILL.md` content, and manifest source content (`harness-rpc.handlers.ts:403-455`); Codex/Antigravity content is compared with the copy engine's canonical transform (`copy-engine.ts:163-170`), while Claude remains byte-identical — OK.
5. The stream router attaches verified approval target tabs (`stream-router.service.ts:432-469`). The pane calls through `ChatStore` to the permission service (`chat.store.ts:127-129`; `chat-view.component.ts:1479-1484`) — OK.
6. The service selects the owning tab's raw requests and tool tree, suppresses already-inline tools, and rejects closed tabs (`permission-handler.service.ts:341-364`) — OK.
7. Codex's scoped credential and authenticated catalog evidence release the first turn only after `ptah_grep` was served (`codex-chat-host-ports.ts:528-545`; `http-server.handler.ts:675-697`; `codex-chat-adapter.ts:449-464`) — OK; rebuilt Dev Luna probe passed.
8. ACP main-chat requires the requested Ptah attachment before process open (`provider-session-start-options.ts:153-184`; `provider-session-pool.ts:367-383`) — OK for attachment, without a universal pre-prompt catalog claim.
9. A fresh Codex CLI slash command forces `skills/list` with the official `forceReload` parameter and a per-request timeout, retries empty results for at most five seconds, and refuses before `runTurn` if absent (`codex-app-server-lane.adapter.ts:1104-1147,1175-1189`; `codex-context.ts:1001-1029`) — OK in tested failure and success paths.
10. The merged runtime tracks pending opens before executable selection, fences late opens on abort/shutdown, observes a spawned child's actual exit, registers the native skill catalog only after context open, and unregisters it on close (`codex-runtime.ts:313-341,394-455,553-569`; `codex-runtime-composition.ts:248-274`) — OK. Tests cover delayed selection, initialization abort, late exit receipt, and catalog lifetime (`codex-runtime.spec.ts:388-560`).

## Requirements fulfilment

| Requirement | Status | Gap |
| --- | --- | --- |
| UI authored skill reaches native catalogs or fails visibly | COMPLETE | Canonical rival copy, stale body, wrong name, failed refresh, target write, missing copy, and Dev root are tested; rebuilt Dev authoring passed. |
| MCP authored skill reaches native catalogs | COMPLETE | Separate native assertion and live Codex invocation passed. |
| Codex first turn waits for authenticated Ptah catalog | COMPLETE | Rebuilt Dev Luna probe passed. |
| Inactive full pane displays its own approval | COMPLETE | Real-service render test passes. |
| Grok connector and guidance parity | COMPLETE | Corrected Dev lane listed and called connector and read project guidance; role assignment was not tested. |
| Codex CLI first-turn native slash skill | COMPLETE | Locked Dev probe passed 1/1 with unique exact-content proof artifact; child model was requested, not independently reported. |
| Active-provider command picker | COMPLETE | Provider-specific after context opens; Codex first-turn picker remains limited. |

Implicit requirements addressed by these fixes: preserve source details when projection fails, and route approval by the pane's tab rather than global active tab.

## Edge cases

| Case | Handled | How | Concern |
| --- | --- | --- | --- |
| Refresher fails while reconcile has health | YES | Report status rejected | None |
| Native target write or file mismatch | YES | Health, file, and manifest checks | None |
| Skill selected out | YES | Missing native copy rejected | Source remains for later action |
| Approval targets inactive pane | YES | Raw request plus tab target | None |
| Target pane has inline tool call | YES | Target tab tool tree suppresses duplicate | None |
| Target tab closes | YES | No live tab yields no pane card | Backend cancellation remains a separate flow |
| Ptah catalog timeout | YES | Codex open rejects before turn | No live timeout injection in this review |
| Codex lane skill absent after five seconds | YES | Typed refusal before turn | Missing-skill branch tested, while live probe covered successful invocation |
| Late response to timed-out skill request | YES | Detached negative-ID reply ignored | None |
| Shutdown while Codex selection or initialization is pending | YES | Pending-open abort and drain; child close | No merge-specific failure found |

## Verdict

- Recommendation: APPROVE the re-reviewed code paths.
- Confidence: HIGH for the reviewed code paths and first-turn proof; MEDIUM for unverified provider/model cases outside this probe.
- Top risk: Antigravity and Kimi remain blocked before meaningful tool evidence.
- What a robust task completion would add: independent child-model reporting for the Codex lane, and a distinct role-delivery probe for Grok if role parity is part of the acceptance gate.
