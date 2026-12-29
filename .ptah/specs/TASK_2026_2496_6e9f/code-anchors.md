# Code anchors — verified by a read-only exploration pass

Every reference below was verified in the worktree
`docs-local-model-roles-design-63bd10111038`. Use these anchors instead of searching again.
Verify an anchor before you cite it in a way that changes its meaning.

---

## 1. CLI lane runtime

### Tool entry points (MCP HTTP dispatcher)

`libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-core/protocol-dispatcher.ts`

- `:1378` `case 'ptah_agent_spawn'`; arguments validated at `:1400` with
  `AgentSpawnArgsSchema.safeParse`; rejection text from `describeZodIssues` at `:1406`.
- `:1785` `ptah_agent_status`; `:1796` `ptah_agent_read` (read budget at `:1830`).
- `:1837` `ptah_agent_message`; `:1877`, `:1916`, `:1953` message status, control and ack.
- `:1984` `ptah_agent_report`; `:2039` `ptah_agent_stop`; `:2049` `ptah_agent_list`.
- `:728-730` the lane-tool name allowlist.
- `mcp-stdio/agent-tool.dispatcher.ts:320-340` the stdio twin, including `outcome_report`.
- `mcp-core/tool-description.builder.ts:815`, `:976`, `:1003`, `:1059`, `:1218` published schemas.
- `namespace-builders/agent-namespace.builder.ts:337` `UntypedSpawnRequest`, the `execute_code` path.

### Lane process lifecycle

`libs/backend/cli-agent-runtime/src/lib/cli-agents/agent-process-manager.service.ts` (5151 lines)

- `:454` `class AgentProcessManager`; `:781 spawn()`, `:786 beginSpawn()`, `:830 executeSpawn()`,
  `:856 failSpawn()`. Spawn is a three-phase admission, execute and reply handshake.
- `:1201 resumeRecord()`, `:1333 prepareSdkHandleSpawn()`, `:1769 spawnFromSdkHandle()`,
  `:1975 trackSdkHandle()`.
- `:2063-2067` the tracked record starts with empty `stdoutBuffer` and `stderrBuffer`.
- `:2128 updateCliSessionId()` and `:2315 sdkHandle.onSessionResolved(...)` — **session id capture,
  two paths**: adapter-reported and SDK-resolved.
- `:2034`, `:2065`, `:4031-4042` inactivity timeout resolution.
  `agent-process-manager-helpers.ts:51` `DEFAULT_INACTIVITY_TIMEOUT = 60 * 60 * 1000`.
- `:4074-4092` timeout timer arm and clear.
- `:3002 readOutput()` backs `ptah_agent_read`. `:3202 readOutputForPersistence()` is the
  read-only snapshot taken at lane exit.
- `:2402 countLaneToolCall()`, `:2412 releaseLaneCounter()`, `:2955 recordAgentNote()`,
  `:2973 markReportDelivered()`, `:2980 markReportAttempt()` — per-lane telemetry hooks.
- `:4631`, `:4664` stdout tail fed to the limit classifier.
- `:749 laneToolGateFor(agentId)` the per-lane tool gate.
- `cli-agents/tracked-agent.ts:75-84` the in-memory record; `:22 modelLog`.
- `cli-agents/agent-output-buffer.service.ts:30 AgentOutputBuffer`;
  `:61 appendOutput(..., stream: 'stdout' | 'stderr')`; `MAX_BUFFER_SIZE` trim at `:75`;
  `:93 appendSegment`, `:154 appendStreamEvent`, `:232` delta emit.
- `cli-agents/lane-resume-gate.ts` resume admission; `cli-agents/lane-restore.ts` restore after a
  restart; `cli-agents/lane-spawn-policy.ts` permission and network policy resolution.
- Raw child streams per adapter, for example `cli-adapters/cli-adapter.utils.ts:606`,
  `opencode-cli.adapter.ts:583`, `pi-cli.adapter.ts:746`, `antigravity-cli.adapter.ts:600`.

### Lane output on disk

- Crash-safe checkpoint: `cli-agents/agent-output-journal.service.ts:26` key prefix
  `ptah:agent-output-checkpoint:v1:`; `:28` 15 s interval; `:29` 64 KiB `stdoutTail` cap;
  `:30` 200-segment cap; `:37` 7-day retention; `:47 AgentOutputCheckpointSchema`;
  `:128 class AgentOutputJournal`; `:179 checkpointNow`. Stored through `IStateStorage`.
- Durable transcript: `libs/backend/agent-sdk/src/lib/session-metadata-store.ts:805
  PersistedAgentOutput` with `agentId`, `savedAt`, `cli`, `model`, `startedAt`,
  `segmentsTruncated`, `toolCallSummary`, `segments`, `streamEvents`.
  `:999 agentOutputBlobName(agentId)` gives the blob name `agent-output.<agentId>`.
  Written at `:2791`, `:2877`, `:3004`; removed at `:3025`.
- Blob file layout: `libs/backend/persistence-sqlite/src/lib/session-store/file-session-blob-store.ts:19`
  `<root>/<sessionId>/<name>.json`; path built at `:64`. **Lane output is one JSON file per lane
  under the session folder, not raw log text.**
- Exit-time trigger: `libs/backend/cli-agent-runtime/src/lib/wiring/agent-events.ts:649` calls
  `readOutputForPersistence(info.agentId)` once the lane is terminal; `:655-660` warns when the
  output was already reaped.

### Where the episode facts live today

- `libs/shared/src/lib/types/agent-process.types.ts:587 SpawnAgentRequest` — `task` `:597`,
  `cli` `:600`, `timeout` `:617`, `taskFolder` `:627`, `deliverables` `:639`, `model` `:640`,
  `effort` `:647`, `resumeSessionId` `:649`, `modelTier` `:669`, `taskKind` `:681`,
  `routingSource` `:688`, `permission` `:698`, `route`, `phase` and `skills` `:589-595`.
- `:303 AgentProcessInfo` — `task` `:313`, `cli` `:312`, `model` `:340`, `reasoningEffort` `:343`,
  `spawnEffort` provenance `:346-351`, `effectivePolicy` and `requestedPolicy` `:376-380`,
  `deliverables` `:390`, `role` `:381`, `cliSessionId` `:331`, `originalTask` `:417`.
- `CliSessionReference` carries `task`, `cli`, `model`, `agentId`, `cliSessionId`,
  `effectivePolicy`, `requestedPolicy`, `accountBinding`.
- The **brief** is assembled in `libs/backend/lane-routing/src/lib/brief/assemble-brief.ts` and
  `brief/do-args.ts:29`, typed in `contracts/decision-brief.schema.ts:138` and `:349`. The brief
  is handed to the caller as `do.args`. **It is not stored on the lane record.**
- Completion contract text injected into every lane task:
  `cli-agents/lane-reporting-contract.ts:23 LANE_PLAN_MODE_INSTRUCTION`,
  `:32 withLanePlanModeInstruction`, `:42 TWO_WAY_MESSAGING_GUIDANCE`,
  `:49 renderLaneMessagingGuidance`; assembly points named at `:7-11`. Deliverable-name fallback
  at `cli-adapter.utils.ts:803`.
- `ptah_outcome_report`: `mcp-core/tools/outcome-report.tool.ts:21` name, `:48 outcomeInputSchema()`,
  `:69 buildOutcomeReportTool()`, `:83 runOutcomeReport()` (`:87` parse, `:88` refusal when the
  store is absent).

---

## 2. Outcome and verdict tables

### `lane_outcome_records`

- Schema: `libs/backend/persistence-sqlite/src/lib/migrations/0054_lane_outcome_records.ts:39-70`,
  27 columns: `run_id` primary key, `executor_kind`, `lane_id`, `agent_id`, `family`, `provider`,
  `model`, `role`, `task_kind`, `task_id`, `verdict`, `failure_class`, `budget_stopped`,
  `started_at`, `ended_at`, `duration_ms`, `input_tokens`, `output_tokens`, `cost_usd`,
  `routing_source`, `revise_rounds`, `final_review`, `deliverables_declared_at`,
  `subagent_session_id`, `parent_session_id`, `workspace_root`, timestamps. The header `:3-37`
  documents the UPDATE-patch-on-`run_id` contract, the sibling tables
  `lane_outcome_report_receipts` and `lane_outcome_held_reports`, and the deliberate absence of
  CHECK constraints.
- Later columns: `0064_lane_outcome_task_kind_source.ts`, `0078_lane_outcome_choice_keys.ts`,
  `0079_lane_outcome_calibration.ts`, `0085_lane_outcome_route_identity.ts`,
  `0089_lane_outcome_limit_reset.ts`, and the phase half of `0075_phase_grade_keys.ts`.
- Row type: `libs/backend/lane-outcomes/src/lib/lane-outcome.schema.ts:56 LaneOutcomeRowSchema`;
  `resolvedModel` and `modelSource` `:94-96`; effort fields `:100-109`; `routeId` and `phaseId`
  `:112-113`; calibration `:114-123`. **No task text, no brief, no tool-call list.**
- Writer: `lane-outcomes/src/lib/store/sqlite-lane-outcome.store.ts:89 INSERT`, `:90 UPDATE`,
  `:94 SELECT`; revise-round bump `:226`; budget stop `:270`, `:321`; task-kind classify `:361`;
  patch block `:378`.
- Recorder: `lane-outcomes/src/lib/lane-outcome-recorder.service.ts:153 class LaneOutcomeRecorder`,
  `:191 recordLaneCompletion`, `:247 recordSubagentStop`, `:267 recordSubagentEnded`,
  `:311 declareSubagentDeliverables`, `:348 attachReview`, `:375 captureReview`.
- Reader: `lane-outcomes/src/lib/lane-outcome-reader.service.ts:38 class LaneOutcomeReader`,
  `:55 recentWorkspaceOutcomes`, `:67 recentOutcomes`, `:94 laneEvidenceOutcomes`,
  `:112 agentSignals`, `:144 get(runId)`.
- Write pipeline: `lane-outcomes/src/lib/write/outcome-write-pipeline.ts`,
  `write/outcome-write-op.schema.ts`, `write/report-effect.ts:102 reportEffectOf`,
  `:69 deterministicReviewReportId`, `:77 hostDeliverablesReportId`,
  `:85 deliverablesVerdictOf`.

### `skill_session_verdicts`

- Schema: `migrations/0034_skill_session_verdicts.ts:71-94`. `session_id` primary key, nullable
  `intent`, `outcome`, `evidence_class` and `routine`, `friction_map TEXT NOT NULL DEFAULT '[]'`,
  `turn_count`, `lane`, `model`, `passes`, `degraded_reason`, indexes `idx_ssv_ws`,
  `idx_ssv_evidence`, `idx_ssv_degraded`. The header `:4-50` states the three-state nullability
  contract. **Read it before extending the table.**
- Writer and reader: `libs/backend/skill-synthesis/src/lib/archaeology/session-verdict.store.ts:83
  UPDATE_SQL`, `:89 INSERT_SQL`, `:96 class SessionVerdictStore` (`:135`, `:139` UPDATE then
  INSERT inside `BEGIN IMMEDIATE`); reads `:205`, `:217`, `:245`, `:283`, `:299`.
- Types exported at `skill-synthesis/src/index.ts:182-196`: `EVIDENCE_CLASSES`, `FRICTION_KINDS`,
  `SESSION_VERDICT_JSON_SCHEMA`, `SessionVerdict`.
- **The table has 0 rows today.**

### `skill_task_grades`

- Schema: `migrations/0056_skill_nullable_grades.ts:50-67`, primary key
  `(task_id, subject_kind, subject_slug, attribution_key)` plus `run_id`, `verdict`,
  `source_file`, `source_digest`, `evidence_source`, `workspace_root`, `graded_at`,
  `findings_ref`; indexes `:68-70`; backfill from `skill_invocation_events` at `:74-97`.
  Widened by `0075_phase_grade_keys.ts`.
- Store: `skill-synthesis/src/lib/skill-task-grade.store.ts:159 class SkillTaskGradeStore`;
  upsert `:190-195`; attribution `:228`, `:261-320`; coverage `:376`, `:417`, `:434`;
  helpers `:109 rolesForPhase`, `:116 groupGradeAttributions`.

### `skill_invocation_events`

- Schema: `migrations/0021_skill_invocation_events.ts:2-13`; extended by
  `0027_skill_event_reconciliation.ts`, `0030_skill_event_metrics.ts`,
  `0055_skill_invocation_run_id.ts`, `0071_skill_inv_events_task_unreconciled.ts`; indexes
  rebuilt in `0056_skill_nullable_grades.ts:45-48`.
- Store: `skill-synthesis/src/lib/skill-invocation-event.store.ts:86 INSERT`; reads `:107`,
  `:116`, `:142`, `:166`, `:174`, `:206`, `:288`; reconcile UPDATE `:239`.
- Facade: `skill-synthesis/src/lib/skill-invocation-recorder.ts:26 class SkillInvocationRecorder`,
  `:35 recordSkillEvent`.

### The SQLite state store and the migration convention

- One shared handle: `libs/backend/persistence-sqlite/src/lib/sqlite-connection.service.ts:2`,
  `:879 return new Database(filePath)`. DI token `persistence-sqlite/src/lib/di/tokens.ts:13`.
- **Corrected:** that doc comment says `~/.ptah/ptah.db`, and it is stale. The real path comes
  from `persistence-sqlite/src/lib/db-path.ts`, which builds
  `os.homedir()/.ptah/state/<file>` (`:60-63`) with the file chosen per profile at `:11-15`:
  `production: 'ptah.sqlite'`, `development: 'ptah-dev.sqlite'`, `test: 'ptah-test.sqlite'`.
  So the production database is `~/.ptah/state/ptah.sqlite`, which matches the observed file in
  `context.md`. A design must name no file and rely on `db-path.ts`. The header at `:27-33`
  explains why the `test` profile is separate (TASK_2026_291).
- Migrations live in `libs/backend/persistence-sqlite/src/lib/migrations/`. The registry is
  `migrations/index.ts`; its header `:1-20` explains why the SQL is inlined as TypeScript
  template literals and that `${...}` interpolation is banned by the ESLint rule
  `no-template-curly-in-migration` and the Semgrep rule `sql-injection-in-migration`.
  Runner: `persistence-sqlite/src/lib/migration-runner.ts`.
- **New table convention:** a new file `NNNN_snake_case_name.ts` that exports
  `export const sql = \`...\`` (or `run` for an imperative migration), a sibling `.spec.ts`, and
  an entry `{ version: N, name: '00NN_snake_case_name', sql: sqlNNName }` appended to the array
  at the tail of `migrations/index.ts`. The latest applied version is `97`
  (`0097_provider_account_codex`). Versions 80 and 92 are absent. **The next free integer is 98.**

---

## 3. Skill synthesis

- Public API: `libs/backend/skill-synthesis/src/index.ts` (202 lines). `resolveSkillsRoot` `:3`,
  `TrajectoryExtractor` `:8`, DI tokens `:14-20`, lane types and runner `:21-74`,
  `registerSkillSynthesisServices` `:79`, skill-md migration `:80-88`, `SkillTriggerService` `:89`,
  `SkillRegistryStore` `:100`, `SkillEnhancerService` `:111`,
  `SKILL_FILE_WRITER_TOKEN` and `SkillFileWriterPort` `:136-142`, `SPEC_FINDINGS_TOKEN` `:144`,
  `SpecHarvesterService` with `HarvestResult` and `TaskHarvestResult` `:149-155`,
  `resolveCompletion` `:162`, `extractSpec`, `parseBatchVerdicts` and `HARVEST_MARKER_FILE`
  `:167-175`, `SkillScorecardService` `:176`, session-verdict types and store `:182-196`.
- 43 non-spec files under `skill-synthesis/src/lib/`. Notable: `spec-harvester.service.ts`,
  `spec-extractor.ts`, `spec-findings.port.ts`, `spec-skip-cache.ts`, `trajectory-extractor.ts`,
  `subagent-metrics-extractor.ts`, `model-resolver.ts`, `skill-judge.service.ts`,
  `skill-scorecard.service.ts`, `outcome-seam/skill-telemetry-seam.adapter.ts`.
- **Harvest entry point:** RPC `skillSynthesis:harvestSpecs` registered at
  `libs/backend/rpc-handlers/src/lib/handlers/skills-synthesis-rpc.handlers.ts:187`, handled at
  `:1190`. Contract `libs/shared/src/lib/types/rpc.types.ts:2795` and `:4280`. Host-source
  baseline `libs/shared/src/lib/types/rpc/host-source-registry.baseline.ts:300`. Frontend callers
  `libs/frontend/skill-synthesis-ui/src/lib/services/skill-synthesis-rpc.service.ts:501`,
  `skill-synthesis-state.service.ts:268`, `components/skill-specs-control.component.ts:146`.
- **Close-out learning step:** `HarvestPort.harvestTask` declared at
  `libs/backend/task-end-hook/src/lib/ports/harvest.port.ts:11-31` with outcomes
  `harvested | already-harvested | no-carrier | harvest-failed | not-completed`, plus a
  `reconciled` count and nothing else ("a count, never text"). Implemented by
  `SpecHarvesterService.harvestTask`, driven by `task-end-hook/src/lib/steps/harvest.step.ts:76
  class HarvestStep` (`:56 mapHarvestResult`, `:103` the call).
- **Lesson to `SKILL.md`:** `skill-synthesis/src/lib/skill-enhancer.service.ts` — prompt
  construction `:1043`, `:1053`, `:1128-1154` (skill-creator frontmatter rules); candidate
  cleaning `:1101`; frontmatter validation gate `:485` ("candidate missing valid frontmatter;
  skip write"); target read `:928-939`; apply `:530`; staleness check `:579`. The write goes
  through `skill-synthesis/src/lib/skill-file-writer.port.ts:52 SkillFileWriterPort`
  (`writeEnhancedSkillFile` `:54`, `revertSkillFile` `:56`, token `:59`), bound in
  `libs/backend/cli-engine/src/lib/thoth/register-thoth-libraries.ts:143`.
- **Where skills land on disk:** root resolved at `skill-synthesis/src/lib/skills-root.ts:16
  resolveSkillsRoot` — `~/.ptah/skills` unless the setting `ptah.skillSynthesis.skillsRoot`
  overrides it (`:6-7`, `:19`). Files are written by the user-layer mirror:
  `libs/backend/user-layer-composition/src/lib/user-layer/user-layer-mirror.service.ts:982`,
  `:1212`, `:1364` (`kind === 'skill' ? 'SKILL.md' : '<slug>.md'`), and
  `user-layer-skill-phase-writer.ts:66` for phase files.
- Registry and gates: `skill-registry.store.ts`, `skill-registry-catalog.service.ts`,
  `skill-judge.service.ts`, `skill-scorecard.service.ts`, `triggers/skill-trigger.service.ts`,
  `triggers/skill-trigger-config.ts`.
- Lanes used by synthesis itself: `lanes/lane-runner.service.ts`,
  `lanes/lane-resolver.service.ts` (`resolveLaneModel`), `lanes/skill-lane-config.ts`,
  `lanes/provider-network-backoffs.ts`.

---

## 4. Task close-out

- Tools: `mcp-core/task-close-out.tools.ts:29` (`ptah_task_close_out`, description at `:32`) and
  `:48` (`ptah_task_close_out_status`); `mcp-core/task-cleanup-completed.tool.ts:21`
  (`ptah_task_cleanup_completed`). Namespace wrapper
  `namespace-builders/task-close-out.namespace.ts`.
- Implementation: `libs/backend/task-end-hook/src/lib/close-out/task-close-out.service.ts:59
  class TaskCloseOutService` — `:76 run()`, `:103` persist-merge-identity-only,
  `:131 cleanupCompleted()`, `:161 execute()`, `:167` the memory step, `:198 learn()` (the
  learning step, with `learningRecheckAfter` at `:62` and `:208-227`, deferred reason
  `awaiting-main-update` at `:219`), `:241 cleanupSteps()` (worktree `:250`, branch `:281`),
  `:295 step()` journalling wrapper, `:358 cleanupResult`. `:307` and `:335` encode the
  `learning-pending` refusal that blocks cleanup until learning is terminal. Request schema `:23`
  and `:51`.
- Steps: `steps/close-curate.step.ts` (memory curation; doc `:20-29`, `CloseCurateGates` `:36`,
  `CloseCurateRecorded` `:44`, `STEP` `:54`, `curator-failed` `:70`, `memory-disabled` `:75`),
  `steps/harvest.step.ts` (learning), `steps/dispose-evaluate.step.ts` (cleanup evaluation),
  `steps/census-coordinator.ts`, `steps/index-request.step.ts`.
- Ports: `ports/curation.port.ts`, `ports/harvest.port.ts`, `ports/git-cleanup.port.ts`,
  `ports/census.port.ts`, `ports/session-link.port.ts`, `ports/pr-status.port.ts`,
  `ports/activity.port.ts`.
- Close-out store: `task-end-hook/src/lib/persistence/sqlite-task-end.store.ts` with
  `task-end-row.mapper.ts`, `task-end-rows.ts`, `task-end-store.interface.ts`; read side
  `read/task-end-run.reader.ts`; worker `worker/task-end-run-worker.ts` and
  `worker/carrier-reader.ts`. Migrations `0087_task_close_out_learning.ts`,
  `0090_task_close_out_linked.ts` (header `:2`, the evidence-only manual path),
  `0094_task_end_retired_reason.ts`.
- Disposal logic: `dispose/decide-disposal.ts`, `dispose/disposal-input.collector.ts`,
  `dispose/git-porcelain.parser.ts`, `dispose/candidate-path.resolver.ts`.

---

## 5. Provider and model plumbing

- **`unsloth-local` does not exist in code.** The only references are the task-spec notes in this
  worktree. No `unsloth` identifier appears anywhere under `libs/`. The generic custom-provider
  machinery is complete, so this is a configuration row to create, not code to find.
- Custom-provider schema: `libs/shared/src/lib/providers/provider-registry.ts:393-410
  customProviderFields` — `id` pattern-checked, `name`, `baseUrl` must be http or https
  (`:401-403`), `lane`, `authEnvVar` in `{ANTHROPIC_AUTH_TOKEN, ANTHROPIC_API_KEY}`, `keyPrefix`,
  `helpUrl`, `modelsEndpoint`, `defaultTiers`, `pricing`. Full schema `:412
  CustomProviderEntrySchema`, type `:421`. **Tier models** `:369-373 CustomProviderTiersSchema`
  = `{ sonnet, opus, haiku }`, each a non-empty string. Runtime registration `:486-546`
  (validate, accept and reject at `:500` and `:544`); rejection type `:466`.
- Storage: `libs/backend/settings-core/src/repositories/custom-provider-store.ts:52
  CUSTOM_PROVIDER_ENTRIES_KEY = 'provider.custom.entries'`, `:85 class CustomProviderStore`,
  read `:102`, write `:247`, malformed-array warning `:289`. Persisted in `~/.ptah/settings.json`.
  Loaded at startup by `libs/backend/cli-engine/src/lib/container.ts:1019-1022`. CRUD RPC at
  `libs/backend/rpc-handlers/src/lib/handlers/provider-rpc.handlers.ts:972` load, `:991` add,
  `:1019` update, `:1064` remove, `:1092` get.
- **The key is deliberately not in that file.** `provider-registry.ts:375-381`: "NON-SECRET
  METADATA ONLY ... the API key lives exclusively in
  `AuthSecretsService.setProviderKey(id, ...)`".
- Key storage: `libs/backend/vscode-core/src/services/auth-secrets.service.ts:82 getProviderKey`,
  `:96 setProviderKey`; implementations `:269` and `:285`; "Provider key stored" log `:295`.
  Handle wrapper `settings-core/src/repositories/secret-handle.ts`; active key pointer
  `settings-core/src/repositories/active-provider-auth-key.ts`.
- CLI instance model resolution: `libs/backend/cli-agent-runtime/src/lib/ptah-cli/ptah-cli-registry.ts`
  — provider resolution doc `:117-119`, custom-instance detection `:101-102`, proxy fingerprint
  of `(providerId, resolved API key, resolved tier mapping)` `:143-144`, injected `ModelResolver`
  `:188`, truly-local providers need no key `:254-260`, credential source resolution `:272-288`,
  readiness and cached model count `:307-329`. Helper
  `ptah-cli/helpers/ptah-cli-spawn-options.service.ts`. Also
  `libs/backend/auth-providers/src/lib/auth/model-resolver.ts`,
  `skill-synthesis/src/lib/lanes/lane-resolver.service.ts` (`resolveLaneModel`), and
  `cli-agents/lane-model-log.ts` (per-lane model evidence).
- OpenAI-compatible request build:
  `libs/backend/auth-providers/src/lib/providers/custom/custom-openai-translation-proxy.ts` —
  routing doc `:18` (`→ <user base URL>/chat/completions`), `:64 normalizeOpenAiApiRoot`,
  `:89 class CustomOpenAiTranslationProxy`, `:101 completionsPath: '/chat/completions'`,
  `:103 this.apiRoot = ...`, `:161 Authorization: Bearer ...`. Base class
  `translation/translation-proxy-base.ts`. Layer files: `request-translator.ts`,
  `response-translator.ts`, `openai-translation.types.ts`, `responses-request-translator.ts`,
  `responses-stream-translator.ts`, `responses-stream-collector.ts`, `responses-tool-names.ts`,
  `responses-error-mapping.ts`, `translation-proxy-helpers.ts`.
- `CUSTOM_PROXY_TOKEN_PLACEHOLDER = 'custom-provider-proxy-token'` at
  `auth-providers/src/lib/providers/custom/custom-provider.types.ts:25`. Proxy isolation rules in
  `auth-providers/src/lib/auth/strategies/api-key.strategy.ts:72`, `:272`, `:301`.

---

## 6. Tool-call validity — the thin area

- Argument validation at the MCP boundary: every agent tool runs `safeParse` and returns an
  `isError` tool result with a readable issue list. `protocol-dispatcher.ts:1400` spawn,
  `:1797` read, `:1838` message, `:1878`, `:1917`, `:1954`, `:1985` report, `:2076`, `:2137`,
  `:2188`, `:3491`. The message builder is `describeZodIssues`, imported at `:232` from
  `./route-tool-handlers`. `ptah_outcome_report` parses at `tools/outcome-report.tool.ts:87`.
- Error-shaped responses rather than repair: `protocol-dispatcher.ts:3395-3433
  harnessProposalErrorMessage` is the only place a `ZodError` becomes retry guidance; a generic
  missing-string-argument helper sits near `:3436`.
- Tool errors are **counted, not repaired**: `libs/shared/src/lib/types/agent-process.types.ts:1118
  ToolCallSummaryToolStats {calls, errors}`, `:1139 ToolCallSummary` with `ptahErrors`,
  `nativeErrors`, `unknownOutcomes`, `callsBeforeFirstPtahSuccess`, `byTool`, `byToolOverflow`.
  `:1131-1135` states: "No arguments, results, commands, or paths are stored". Recorders
  re-exported at `cli-agents/tool-call-summary.ts:1-13` from
  `libs/shared/src/lib/tool-guidance/tool-call-summary.ts:24`. Per-lane counter
  `cli-agents/lane-tool-call-counter.ts`.
- A malformed lane tool call is detected only as a provider-side error segment mapped to
  `'tool-result-error'`: `cli-adapters/pi-cli.adapter.ts:1086`,
  `cli-adapters/codex/codex-lane-events.ts:189`, `cli-adapters/cursor-cli.adapter.ts:784`,
  `ptah-cli/helpers/ptah-cli-stream-loop.service.ts:662`,
  `libs/backend/provider-session-contracts/src/lib/cli-segment-projector.ts:57`. It increments the
  counters and renders in the transcript. **Nothing retries or rewrites it.**
- The only JSON repair in the repository is file-level: `ptah_json_validate` — definition
  `tool-description.builder.ts:1425-1430`, dispatch `protocol-dispatcher.ts:2296-2325`,
  implementation `namespace-builders/json-namespace.builder.ts`, parameters
  `code-execution/types.ts:597`, formatter `mcp-response-formatter.ts:2355` with the re-validate
  nudge at `:2399`.
- **Gap:** no backend component validates, repairs or retries a model tool-call JSON payload. The
  two candidate seams are `response-translator.ts:300-312` (before the `input_json_delta` is
  relayed) and a new wrapper around the per-adapter `'tool-result-error'` projection.

---

## 7. Review flow

- Child to parent delivery: `cli-agents/agent-report-router.service.ts:281 class AgentReportRouter`
  — `:353 deliver()`, `:373 deliverOnce()`, parent resolution `:405-412`, parent-id trim `:262-271`.
  Refusals `:139-161` (`no-parent-recorded`, `parent-session-not-active`, `parent-inbox-full`,
  `parent-session-deleted`). Caps `:86 MAX_AGENT_REPORT_LENGTH = 1_048_576`,
  `:106 AGENT_REPORT_BURST_LIMIT = 30`, `:109 AGENT_REPORT_BURST_WINDOW_MS = 60_000`,
  `:124 AGENT_REPORT_HISTORY_SIZE = 8`. Durable inbox:
  `cli-agents/parent-delivery/parent-delivery-drainer.service.ts`,
  `parent-envelope-store.service.ts`, `parent-envelope.schema.ts`.
- Completion signalling: `cli-agents/lane-completion-notifier.service.ts`; refusal reasons
  `agent-process.types.ts:1162-1175`; truncation suffix `mcp-core/completion-delivery.ts:19`;
  external hand-off `cli-agents/external-delivery/external-completion-outbox.ts:134`.
- **Verdict persistence is partial, and only from a file.**
  `libs/backend/lane-outcomes/src/lib/review-verdict.parser.ts` — `:31 ReviewVerdict = 'approved'
  | 'revise' | 'rejected'`, `:33 ReviewCaptureRefusal = 'no-target' | 'no-verdict' | 'ambiguous'
  | 'self-review' | 'too-large'`, `:60 parseReviewDeliverable()` with `:67-85` requiring one or
  more agreeing verdict lines and exactly one reviewed run. Caps
  `:41 REVIEW_DELIVERABLE_MAX_FILES = 3`, `:43 ...MAX_FILE_CHARS = 64 KiB`. The doc at `:26-28`
  is explicit: "Free-form praise or the mere existence of a file is never a verdict." The file is
  located by `cli-agents/review-deliverable.reader.ts` and recorded by
  `LaneOutcomeRecorder.captureReview` (`:375`); an explicit report goes through `attachReview`
  (`:348`). **A reviewer's prose in a report is never persisted as a verdict.**
- Where `ptah_outcome_report` puts what it receives: `tools/outcome-report.tool.ts:83
  runOutcomeReport` → `write/outcome-write-pipeline.ts` → `sqlite-lane-outcome.store.ts`. A
  `deliverables` report sets `deliverables_declared_at` and `verdict`; a `review` report sets
  `final_review` and bumps `revise_rounds` exactly once per `reportId` through
  `lane_outcome_report_receipts`; a report that arrives before its run's stop row is parked in
  `lane_outcome_held_reports` for 24 hours (`migrations/0054_lane_outcome_records.ts:11-21`).
  Result discriminator `tools/outcome-report.tool.ts:31-37`:
  `recorded: 'applied' | 'held' | 'queued'` or `{recorded: false, reason}`. Self-review rejection
  `write/report-effect.ts:48-67`; deliverable checking `lane-outcomes/src/lib/deliverable-check.ts`;
  subagent stop and report join `lane-outcomes/src/lib/subagent-join.ts`.
- The heavyweight review pipeline is separate: `libs/backend/review-core` —
  `lanes/review-lane.runner.ts:42` and `:209` read `out/lane-output.json`; the prompt fence
  `lanes/prompts/prompt-fence.ts:35` pins the output contract; stages at
  `stages/verification-stage.runner.ts:106`, `publication-stage.runner.ts`,
  `context-stage.runner.ts`.

---

## 8. MCP client machinery and the existing broker

- Tools: `protocol-dispatcher.ts:2755 ptah_harness_list_installed_mcp` (returns
  `{servers, count}`) and `:2771 ptah_harness_install_mcp_server` (validates `serverName` `:2789`,
  requires a transport-config object `:2795-2813`, delegates at `:2818`). Registry search `:2717`.
- Namespace: `namespace-builders/harness-namespace.builder.ts:498 listInstalledMcpServers()`,
  `:499 installMcpServer(...)`, implementations `:956` and `:965`, log line `:1078`;
  transport-config boundary schema `:248`; scope semantics `:116` (`user` is the explicit opt-in);
  install-intent feed `:206`; outcome shape `:213`. Helper
  `namespace-builders/harness-installed-mcp-servers.ts:2`. Doc strings
  `namespace-builders/system-namespace.builders.ts:290` and `:329`.
- Server definitions: `.vscode/mcp.json` and `.mcp.json` plus harness config rows
  (`system-namespace.builders.ts:290`). Service
  `libs/backend/cli-agent-runtime/src/lib/mcp-directory/mcp-install.service.ts:191
  class McpInstallService` — `:234 install()`, `:324 makeGlobal()`, `:363 uninstall()`,
  `:425 listInstalled()`, `:437 listInstalledStrict()`, `:482 listDeclarations()`,
  `:489 readInventory()`, `:544 harnessConfigRows()`; inventory types `:165` and `:175`.
  Claude's own user-scope file: `mcp-directory/claude-user-mcp.reader.ts`.
- MCP server credentials: `mcp-directory/oauth/mcp-oauth.service.ts`,
  `oauth/mcp-oauth-token-store.ts`, `oauth/mcp-oauth-installed-manifest.ts`,
  `oauth/mcp-oauth-metadata.ts`, `oauth/mcp-oauth-override-resolver.ts`, `oauth/pkce.ts`,
  `oauth/loopback-oauth-callback-listener.ts`.
- **An existing capability gate exists, in two layers. This is the hook for the senior-only
  broker.**
  1. `mcp-core/mcp-caller-policy.ts` — header `:1-15` states one table for `tools/list` and
     `tools/call`; an unlisted name defaults to class `agent-control`, so a new tool is denied to
     read-only callers until it is added; **any name that is not a host tool name is class
     `gateway`, and only `privileged` callers may list or call it**. Classes `:25-36`, origin
     `:41`, `READ_TOOLS` `:48-88`, `AGENT_CONTROL_TOOLS` `:89-116`, `TASK_GIT_TOOLS` `:117-125`,
     `HARNESS_TOOLS` `:126-134`. **`MCP_LEGACY_UNTOKENED_READ_ONLY = true` at `:23` is a grace
     period: an untokened POST is still accepted as read-only today.**
  2. `libs/backend/platform-core/src/interfaces/mcp-caller-credentials.interface.ts:15
     McpCallerCapability = 'read-only' | 'lane-report' | 'privileged'`, `:21 McpCallerBindingKind`,
     `:42 McpCallerBinding`, `:85 issue(binding, subject, ttlMs)`. Narrowing by credential kind:
     `isGatewayCallerPermitted`, exported at `platform-core/src/index.ts:191`, defined in
     `interfaces/mcp-gateway-caller-policy.ts`. Gateway interface
     `interfaces/mcp-gateway.interface.ts:11` ("the token itself never reaches the gateway"),
     `:32-38`.
  3. The gateway: `mcp-directory/gateway/mcp-gateway.service.ts:201 class McpGateway implements
     IMcpGateway` — `:241 listTools(scope)`, `:261 callTool(scope)`, and
     **`:419 permittedRoot(scope)`, the single choke point**, called first by both (`:245`,
     `:267`, `:344`); a scope without a `workspaceRoot` gets nothing (`:17`). Budgets `:131-144`.
     Support files `gateway/gateway-tool-list.ts`, `gateway-tool-naming.ts`,
     `gateway-call-result.ts`, `upstream-client.ts`, `server-sources.ts`, `stdio-server-host.ts`,
     `mcp-url-normalize.ts`, `refresh-bound-gateway.ts`.
  4. Lane-side token rules: `cli-agents/lane-mcp-token-rule.ts`,
     `cli-adapters/ptah-mcp-url.ts`, `cli-agents/mcp-attachment-probe.port.ts`,
     `agent-process-manager.service.ts:749 laneToolGateFor(agentId)`, plan-mode allowlist
     `libs/backend/agent-sdk/src/lib/permission/plan-lane-tool-policy.ts:16-61`.
- **For the Studio control plane:** reuse an `McpCallerBinding` with `capability: 'privileged'`,
  add an entry to the `mcp-caller-policy.ts` tables, and hold the full-access key in
  `AuthSecretsService`, never in `provider.custom.entries`. `McpGateway.permittedRoot` at `:419`
  is the choke point for "which agent may call which server".

---

## 9. Secret handling and redaction

- Electron keyring: `libs/backend/platform-electron/src/implementations/electron-secret-storage.ts`
  — doc `:2-13` (safeStorage uses DPAPI, Keychain or libsecret; a JSON file of encrypted values;
  only after `app.whenReady()`), plaintext fallback marker `:26-28`, `SafeStorageApi` `:33-38`,
  `storageMode()` `:42`, backend probe `:50-55`, injected api `:91`, read guard `:111-123`.
- Electron file path: `platform-electron/src/settings/file-settings-store.ts` — doc `:9`
  (`~/.ptah/secrets.enc.json`, master key from `IMasterKeyProvider`), `:22 secretsStore`,
  read `:64`, write `:71-75` (AES-256-GCM internally), delete `:80`, subscribe `:94`, sync flush
  `:105-113`. Key provider `settings/electron-master-key-provider.ts`, seed
  `settings/machine-seed-key.ts`, interface
  `platform-core/src/interfaces/master-key-provider.interface.ts`, registration
  `settings/electron-settings-registration.ts` and `src/registration.ts`.
- Provider keys: `vscode-core/src/services/auth-secrets.service.ts:82` and `:96` (interface),
  `:269` and `:285` (implementation), log `:295`. The metadata and secret split is asserted at
  `provider-registry.ts:375-381`.
- Gateway tokens: `libs/backend/messaging-gateway/src/lib/token-vault.interface.ts`,
  `settings-core/src/repositories/gateway-settings.ts`.
- Redaction helpers:
  - `libs/shared/src/lib/providers/redact-resolved-env.ts:106 redactResolvedEnv`,
    `:140 redactProviderEnvEntry`,
    `:171 redactProviderEnvAssignments(text, placeholder = REDACTED_ENV_VALUE)`,
    `:202 redactEnvValues`.
  - `cli-adapters/sdk-error-summary.ts:34 redactSecrets`, applied at `:63`.
  - **`libs/backend/cli-agent-runtime/src/lib/cli-agents/cli-adapters/provider-session/lane-stderr-redaction.ts:80
    redactLaneStderr(line, mcpToken?)` — the lane-transcript redactor. Episode capture must route
    stderr through it.** (Path corrected: an earlier copy of this entry dropped the
    `cli-adapters/` segment.)
  - `review-core/src/lib/publication/publication-text.ts:6 redactSecrets(value, secrets)`, `:17`;
    `review-core/src/lib/persistence/review-status-sync-read.ts:6 redactReviewText`; applied in
    `review-query.repository.ts:177` and `:184`.
  - Also `cli-adapters/codex/codex-model-rejection.ts:32`,
    `cli-agents/messaging/agent-message-dispatcher.ts`,
    `mcp-directory/gateway/gateway-call-result.ts`, `mcp-directory/gateway/stdio-server-host.ts`,
    `auth-providers/src/lib/auth/ambient-auth-scrub.ts`,
    `skill-synthesis/src/lib/trajectory-extractor.ts`.

---

## 10. Nx layout and boundaries

- Boundary rules: `eslint.config.mjs:288 depConstraints` (severity note `:228`).
  Scope edges: `scope:shared → [scope:shared]` `:290`;
  `scope:extension → [scope:shared, scope:extension]` `:294`;
  `scope:webview → [scope:shared, scope:webview]` `:298`; `scope:landing` `:305`;
  `scope:web` `:317`; `scope:electron → [scope:shared, scope:electron, scope:extension]` `:324`;
  `scope:cli → [scope:shared, scope:cli, scope:extension]` `:332`; `scope:e2e` `:344`.
  Type edges: `type:tool → ['*']` `:355`; `type:application` `:359`; `type:app` `:371`;
  `type:feature` `:381`; `type:data-access → [type:data-access, type:util]` `:391`;
  `type:ui → [type:ui, type:util]` `:395`; `type:util → [type:util]` `:399`;
  `type:core → [type:core, type:util]` `:403`; `type:e2e` `:409`.
- Observed tags (`project.json:6` in each): `libs/backend/lane-outcomes`
  `["scope:extension","type:feature"]`; `libs/backend/skill-synthesis` the same;
  `libs/backend/auth-providers` the same; `libs/backend/task-end-hook` the same;
  `libs/backend/persistence-sqlite` `["scope:extension","type:util"]`; `libs/shared`
  `["scope:shared","type:util"]`; `libs/frontend/skill-synthesis-ui`
  `["scope:webview","type:feature","platform:angular"]` (at `:7`).
- Package names follow `@ptah-extension/<dir-name>`. Builds use `@nx/esbuild:esbuild` with
  `sourceRoot: libs/<area>/<name>/src` and a `src/index.ts` barrel.
- `nx.json`: `namedInputs` `:15`, `targetDefaults` `:50` (ordering caveat `:14`),
  `generators` `:151`, `plugins` `:166`, `pluginsConfig.@nx/js` `:8-9`.
- **Placement note:** a new backend library at `libs/backend/<name>` tagged
  `["scope:extension","type:feature"]` may import `lane-outcomes`, `skill-synthesis`,
  `task-end-hook`, `auth-providers` and `shared`. A `type:util` library cannot import a
  `type:feature` library, so if `persistence-sqlite` must know about the new library, invert the
  dependency through a port, exactly as `task-end-hook/src/lib/ports/harvest.port.ts:4-6` does.

---

## What does not exist yet (treat as new, not as an extension)

1. **`unsloth-local` in code.** Only a configuration row is missing, not machinery.
2. **Tool-call JSON validation, repair or retry.** Nothing in the backend does it.
   `response-translator.ts:300-312` forwards unparsed argument fragments verbatim.
3. **A training-data exporter, a dataset writer, a LoRA adapter registry, or an evaluation and
   promotion gate.** Zero existing implementation. The closest primitives are `ToolCallSummary`
   (metadata only, no arguments), `PersistedAgentOutput.segments` (the full transcript, including
   `toolInput`), and `skill_task_grades` (pass or fail per subject).
4. `lane_outcome_records` stores **no task text and no brief**. Episode capture needs a new table
   joined on `run_id`.
5. `MCP_LEGACY_UNTOKENED_READ_ONLY = true` (`mcp-caller-policy.ts:23`) admits untokened callers as
   read-only, which weakens a senior-only broker until it is turned off.
