# Intern learning loop — architecture design

Task: `TASK_2026_2496_6e9f`. Design only. No product code changes with this document.

Today one senior session writes the intern ledger and the training pairs by hand. This document
designs the system that makes the loop automatic. Ptah captures every intern episode, scores it,
turns a senior correction into training data, turns a lesson into a skill, exports a dataset,
drives Unsloth Studio training behind a senior-only broker, and then evaluates and promotes an
adapter.

The host is the Electron desktop application `apps/ptah-electron`. The renderer is
`apps/ptah-extension-webview`. Every claim about current behavior carries a `file:line`
reference. Every reference was opened during this design pass.

Revision 2, 15 December 2026. It carries the answers to every open question of revision 1. Section
numbers are stable from revision 1. Section 13 no longer asks questions. It records the answers.

---

## Decisions of record

Decisions 1 to 4 are the user's answers. Decisions 5 to 8 are design defaults that the user asked
the design to choose, with the instruction to take the most conservative or the smallest-scope
option where the design is unsure. Every decision below is binding for this document.

| # | Decision | Source | Sections changed |
| --- | --- | --- | --- |
| 1 | **Studio key: option A.** A system keyring is required. The broker starts only when `getStorageBackend()` returns `protected`, which on Linux means an installed and unlocked `gnome-keyring` or KWallet. Training stays disabled until then, with a setup step and a refusal message that names the fix. | user | 7.4, 7.9, 11 (PR 6), 12 (risk 12) |
| 2 | **Scoring: sample the senior scores.** The counted metrics run on every replay episode. The senior scores the four axes on a random subset of about 25 percent per arm, selected with a fixed seed per evaluation, so the selection is reproducible. Promotion uses the counted metrics plus the sampled axes. | user | 8.1, 8.3, 8.4, 11 (PR 7), 12 (risk 5) |
| 3 | **Sequence length: start at 1,024.** A step up to 2,048 and then to 4,096 is allowed only after a stable measured run at the previous length, with memory, swap and step time recorded. | user | 6.4, 7.5, 7.6, 12 (risk 8) |
| 4 | **GPU priority: no preemption.** The voice refiner stays on the CPU. It never takes the device from the intern, and this design needs no intern cancel path. | user | 9.6, 12 (risk 11), Doc 1 section 1 |
| 5 | **Retention: short for bodies, long for counters.** Episode body files and call payload files live 30 days, with a 90 day ceiling for a file that an unexported pair still needs. Pair rows live 180 days after their last dataset use. Episode rows live without a limit, because they hold counters and scores and no raw argument. Dataset files follow the adapter that used them. | design default. Reason: the files hold real arguments and real results, the rows do not, so the short limit falls on the sensitive class only, and the metric history survives. | 2.6 (new), 3.9, 4.4, 6.8, 12 (risk 10) |
| 6 | **Healing override: assume none exists.** The design keeps the manual server setting and the recorded flag. The broker probes once for a per-request field and uses it only when the server reports one. No promotion reads an assumed value. | design default. Reason: the answer is outside this repository, so the conservative default is the behavior that already works. | 8.2 |
| 7 | **Renderer scope: minimal in the first release.** Each phase ships only the surface its own step needs to be operable. The complete ledger view is deferred to an optional later phase. | design default. Reason: smallest scope. The loop runs without a ledger view, and a view built before the data settles would be rebuilt. | 9.7, 11 (PR 3, PR 5, PR 7), 11 (PR 8) |
| 8 | **Benchmark and headless capture: stays off.** The recorder is bound in the Electron composition root only, for the life of this design. | design default. Reason: binding it in the benchmark container would make the benchmark write to the shared database, which changes its isolation for no measurement gain. | 1.1, 10.3, 11 (PR 2) |

---

## 0. Corrections to the inputs

Two statements in the task inputs are wrong. This document uses the corrected facts.

| Input statement | Correction | Evidence |
| --- | --- | --- |
| `context.md:133-137`: "There is no one-shot model-call surface in the application." | A one-shot surface exists, and a background model role registry exists. This document extends the registry instead of defining a second one. | `libs/backend/agent-sdk/src/lib/background-run/background-run.types.ts:106-111` declares `IBackgroundModelRunner.run`, which takes a prompt (`:30`) and returns text (`:87`). `libs/backend/agent-sdk/src/lib/internal-query/internal-query.service.ts:101-115` documents `execute` as "Run a one-shot query, waiting for a concurrency slot first". `libs/shared/src/lib/providers/background-role-matrix.ts:11` declares `BackgroundRole = 'setup' \| 'memory-curator' \| 'enhancement'`. |
| `code-anchors.md:469` gives the lane stderr redactor path as `cli-adapters/provider-session/lane-stderr-redaction.ts` under `cli-agent-runtime/src/lib/`. | The real path has one more segment. | `libs/backend/cli-agent-runtime/src/lib/cli-agents/cli-adapters/provider-session/lane-stderr-redaction.ts:80` declares `redactLaneStderr(line, mcpToken?)`. |

A third input disagreement is now resolved. `code-anchors.md:168-169` quotes the comment "owns the
single shared `~/.ptah/ptah.db` handle" at
`libs/backend/persistence-sqlite/src/lib/sqlite-connection.service.ts:2`, and `context.md:81`
reports the observed file as `~/.ptah/state/ptah.sqlite`. `context.md` is right and the comment is
stale. `libs/backend/persistence-sqlite/src/lib/db-path.ts:11-15` maps the production profile to
`ptah.sqlite`, and `:59-64` joins the home directory with `.ptah`, `state` and that file name.
`PTAH_DB_PATH` overrides everything (`:55-58`). Every episode table in this document lives in that
database.

---

## 1. Components and the data flow

### 1.1 Component list

| Id | Component | Library | Tags | Responsibility |
| --- | --- | --- | --- | --- |
| C1 | `EpisodeCapturePort` | `libs/backend/platform-core` (existing) | `scope:shared`, `type:util` | The interface the lane runtime calls. Declaration only, no implementation. |
| C2 | `EpisodeRecorder` | `libs/backend/intern-episodes` (new) | `scope:extension`, `type:feature` | Opens an episode, records a tool call, records a failure, closes an episode. |
| C2b | `EpisodePayloadWriter` | `libs/backend/intern-episodes` (new) | same | Writes the redacted call payloads of one episode to its own JSON Lines file. This file is the only source the exporter and the artifact diff read. |
| C3 | `EpisodeStore` | `libs/backend/intern-episodes` (new) | same | SQLite reads and writes for every episode table. |
| C4 | `CorrectionPairService` | `libs/backend/intern-episodes` (new) | same | Turns a senior correction into a `(bad, good)` pair row. |
| C5 | `LessonCollector` | `libs/backend/intern-episodes` (new) | same | Turns approved lessons into an input for `SkillEnhancerService`. |
| C6 | `DatasetExporter` | `libs/backend/training-export` (new) | `scope:extension`, `type:feature` | Redacts, truncates, de-duplicates, down-samples, splits, and writes JSONL. |
| C7 | `StudioBroker` | `libs/backend/studio-broker` (new) | `scope:extension`, `type:feature` | The only holder of the Studio full-access key. Calls a short allowlist of Studio MCP tools. |
| C8 | `AdapterEvaluator` and `PromotionGate` | `libs/backend/intern-episodes` (new) | same | Runs the adapter on and off comparison and decides promotion. |
| C9 | `LocalModelRoleRegistry` and `ILocalGpuLease` | `libs/backend/local-model-roles` (new) | `scope:extension`, `type:feature` | Role descriptors, provider resolution, and the single GPU lease. |

Four new backend libraries. Every one is tagged `["scope:extension","type:feature"]`, which may
depend on `type:feature`, `type:data-access`, `type:ui`, `type:util` and `type:core`
(`eslint.config.mjs:381-389`), and on `scope:shared` and `scope:extension`
(`eslint.config.mjs:293-296`). `libs/backend/lane-outcomes/project.json:6` carries the same two
tags, so the pattern is established.

`platform-core` is tagged `["scope:shared","type:util"]`
(`libs/backend/platform-core/project.json:6`), and a `type:util` library may only depend on
`type:util` (`eslint.config.mjs:398-401`). The capture port is therefore an interface only, with
its DI token added to the `PLATFORM_TOKENS` object that uses the `Symbol.for` convention
(`libs/backend/platform-core/src/di/tokens.ts:11-12`). This keeps `cli-agent-runtime` free of any
dependency on the learning loop, and it lets the host resolve the recorder optionally, exactly as
`libs/backend/cli-agent-runtime/src/lib/wiring/agent-events.ts:642-648` already resolves the
process manager through `container.isRegistered`.

Two dependencies of `studio-broker` need a port rather than a direct import. The broker needs a
secret reader and a logger, and both live in `vscode-core`
(`libs/backend/vscode-core/src/services/auth-secrets.service.ts:82`, `:96`). Adding a `vscode-core`
import to a new host-neutral library would widen a dependency this repository is shrinking. The
broker therefore declares `StudioKeyPort` with one method, `readKey(): Promise<string | undefined>`,
in its own library, and the Electron composition root binds an adapter that calls
`IAuthSecretsService.getProviderKey` (`auth-secrets.service.ts:82`). The logger is injected as the
existing structural one-method logging surface, which is the same pattern `settings-core` uses to
avoid depending on `vscode-core`
(`libs/backend/settings-core/src/repositories/custom-provider-store.ts:54-60`).

Capture is bound in the Electron composition root only. The benchmark container
(`libs/backend/cli-engine/src/lib/container.ts`) and the headless hosts bind no recorder, so a
benchmark lane and a CLI lane produce no episode. This is deliberate for the life of this design
(decision 8, with the reason in section 10.3), and it is stated here because the repository
requires the benchmark libraries to keep working. The no-op behavior of an unbound port is what
keeps them working.

### 1.2 Data flow

```
   SENIOR (Electron renderer, apps/ptah-extension-webview)
        |  role settings, scores, corrections, approvals
        v
+---------------------------------------------------------------+
|  HOST (apps/ptah-electron)                                      |
|                                                                 |
|  C9 LocalModelRoleRegistry ----- descriptor ----> lane spawn    |
|        |  ILocalGpuLease (one holder)                           |
|        |                                                        |
|        v                                                        |
|  +-- CLI lane runtime (libs/backend/cli-agent-runtime) -----+   |
|  |  executeSpawn :830        -> open episode                |   |
|  |  updateCliSessionId :2128 -> session id (append)         |   |
|  |  onSessionResolved :2315  -> session id (append)         |   |
|  |  appendSegment :93        -> tool call / tool result     |   |
|  |  appendStreamEvent :154   -> stream tool events          |   |
|  |  'tool-result-error'      -> failure, verbatim text      |   |
|  |  readOutputForPersistence :3202 -> close + reconcile     |   |
|  +----------------------------------------------------------+   |
|        |  C1 EpisodeCapturePort (platform-core interface)       |
|        v                                                        |
|  C2 EpisodeRecorder --> C3 EpisodeStore --> SQLite              |
|        |               ^              |                         |
|        |               |              +-- intern_episodes       |
|        |               |              +-- intern_episode_tool_calls  |
|        |               |              +-- intern_training_pairs |
|        |               |              +-- intern_lessons        |
|        |               |              +-- training_datasets     |
|        |               |              +-- dataset_episodes      |
|        |               |              +-- holdout_tasks         |
|        |               |              +-- local_training_runs   |
|        |               |              +-- local_adapters        |
|        |               |              +-- eval_suites           |
|        |               |              +-- adapter_evaluations   |
|        |               |              +-- adapter_evaluation_episodes |
|        |               |                                        |
|        +-- C2b EpisodePayloadWriter                             |
|              -> ~/.ptah/episodes/<episode_id>.jsonl  (0600)     |
|                 redacted arguments and truncated results,       |
|                 the ONLY source the exporter and the            |
|                 artifact diff read                              |
|        |                                                        |
|  verdict: read through the run_id join, never copied            |
|           (LaneOutcomeRecorder.attachReview :348, :375)         |
|  correction: ptah_episode_correction MCP tool (senior lane)     |
|  close-out: EpisodeLearningStep beside HarvestStep :76          |
|                                                                 |
|  C4 CorrectionPairService --> intern_training_pairs             |
|  C5 LessonCollector --> SkillEnhancerService :485               |
|                      --> SkillFileWriterPort :52                |
|                      --> ~/.ptah/skills/<slug>/SKILL.md         |
|                                                                 |
|  C6 DatasetExporter --> ~/.ptah/datasets/<role>/<id>/*.jsonl    |
|        |  (redact -> truncate -> de-duplicate -> down-sample    |
|        |   -> split by task and session)                        |
|        v                                                        |
|  C7 StudioBroker  ==[full-access key, senior only]==>           |
|        |            http://127.0.0.1:8888/mcp/                  |
|        |            nine exposed tools: studio_status,          |
|        |            list_models, list_training_runs, datasets,  |
|        |            start_training, cancel, export_model,       |
|        |            load_model, unload_model                    |
|        |            every other tool refused                    |
|        v                                                        |
|  C8 AdapterEvaluator (adapter on / adapter off, same task)      |
|        |  metrics read back from intern_episodes               |
|        v                                                        |
|  PromotionGate --> local_adapters.state = promoted              |
|        |                                                        |
|        +--> C9 role descriptor adapter reference (loop closes)  |
+---------------------------------------------------------------+
```

The loop closes at the role descriptor. A promoted adapter becomes the adapter reference of the
`intern` role, the next lane spawns with it, and the next episode measures it.

---

## 2. The episode record schema

### 2.1 What is reused and what is new

`lane_outcome_records` already holds the run identity, the model, the verdict and the cost. Its
27 columns are at `libs/backend/persistence-sqlite/src/lib/migrations/0054_lane_outcome_records.ts:39-70`,
and the row type is `LaneOutcomeRowSchema` at
`libs/backend/lane-outcomes/src/lib/lane-outcome.schema.ts:56`. It holds no task text, no brief
and no tool-call list. The episode tables therefore join it on `run_id` and never copy what it
already owns.

Columns read from `lane_outcome_records` by the join on `run_id`:

| Column | Line | Used for |
| --- | --- | --- |
| `run_id` | `0054_lane_outcome_records.ts:40` | The join key and the episode identity anchor. |
| `agent_id` | `:43` | Cross-check against the episode `agent_id`. |
| `model` | `:46` | The served model id. |
| `role` | `:47` | The lane role, which is not the local model role. |
| `task_kind`, `task_id` | `:48-49` | Dataset split keys. |
| `verdict` | `:50` | The senior verdict. |
| `failure_class` | `:51` | Failure attribution. |
| `budget_stopped` | `:52` | Excludes a budget-stopped episode from scoring. |
| `started_at`, `ended_at`, `duration_ms` | `:53-55` | Episode duration. |
| `input_tokens`, `output_tokens`, `cost_usd` | `:56-58` | Cost of the attempt. |
| `revise_rounds` | `:60` | The correction round count. |
| `final_review` | `:61` | The recorded review verdict. |
| `subagent_session_id`, `parent_session_id` | `:63-64` | Session provenance. |
| `workspace_root` | `:65` | Workspace scope. |

New columns live in new tables. The patch contract of `lane_outcome_records` is an UPDATE on
`run_id` and nothing else (`0054_lane_outcome_records.ts:3-14`), so this design adds no column to
it. That keeps the write pipeline at
`libs/backend/lane-outcomes/src/lib/write/outcome-write-pipeline.ts` unchanged.

**How `run_id` is obtained.** The episode cannot know its `run_id` when it opens. A lane without a
route is stored as `subagent:<agentId>` (`libs/backend/lane-outcomes/src/lib/subagent-join.ts:8-10
subagentRunId`, tested by `isSubagentRunId` at `:12-14`), a routed lane is stored under its own run
id, and both rows can exist at once. `LaneOutcomeRecorder.resolveReviewedRun` shows the exact
resolution and its failure mode: it reads `store.get(subagentRunId(id))` and
`store.findLatestByAgent(id)` in parallel, refuses with `'ambiguous'` when both exist and disagree,
and otherwise takes whichever row it found (`lane-outcome-recorder.service.ts:486-503`).

The episode therefore keys on `agent_id`, which it always knows, and `run_id` is nullable:

- `agent_id TEXT NOT NULL` is the identity written at open.
- `run_id TEXT` is null at open and is resolved once at close by the same two-step lookup that
  `resolveReviewedRun` performs. An ambiguous result leaves `run_id` null and sets
  `run_id_state = 'ambiguous'`.
- A report held for 24 hours (`0054_lane_outcome_records.ts:16-21`) can create the row after the
  episode closed, so a periodic reconcile retries every episode whose `run_id` is still null and is
  less than 48 hours old.
- Every metric query uses a LEFT JOIN, so an episode with no outcome row still counts its tool
  calls and is excluded only from the metrics that need the verdict.

### 2.2 Migration convention

Each new table follows the convention in `libs/backend/persistence-sqlite/src/lib/migrations/index.ts`.
A new file `NNNN_snake_case_name.ts` exports `export const sql = ` with a static template literal,
a sibling `.spec.ts` sits next to it, and an entry `{ version: N, name: '00NN_...', sql: sqlNNName }`
is appended to the array that ends at `migrations/index.ts:628`. Interpolation with `${...}` is
banned by the ESLint rule `no-template-curly-in-migration` and the Semgrep rule
`sql-injection-in-migration` (`migrations/index.ts:1-20`).

The latest applied version today is `97` (`migrations/index.ts:623-627`), so the next free integer
is `98`. Later phases take the next free integer at the time they land, because a concurrent task
may claim an integer first. No phase reserves a number in advance.

Text enum columns carry no CHECK constraint. SQLite cannot widen a CHECK without a table rebuild,
and the write edge validates with Zod (`0054_lane_outcome_records.ts:27-31`). The episode tables
follow the same rule. A JSON array in a TEXT column with a `'[]'` default follows
`friction_map TEXT NOT NULL DEFAULT '[]'` in `migrations/0034_skill_session_verdicts.ts:71-94`.

### 2.3 Table 1 — `intern_episodes` (migration 0098)

One row per attempt. This is the automated form of the per-attempt fact table in
`episode-data-notes.md:9-24`.

```sql
CREATE TABLE IF NOT EXISTS intern_episodes (
  episode_id TEXT NOT NULL PRIMARY KEY,
  run_id TEXT,
  run_id_state TEXT NOT NULL DEFAULT 'pending',
  agent_id TEXT NOT NULL,
  turn_ordinal INTEGER NOT NULL DEFAULT 1,
  cli_session_id TEXT,
  cli_session_ids TEXT NOT NULL DEFAULT '[]',
  parent_session_id TEXT,
  workspace_root TEXT,
  base_commit TEXT,
  task_id TEXT,
  task_folder TEXT,
  role_id TEXT NOT NULL,
  purpose TEXT NOT NULL DEFAULT 'production',
  suite_id TEXT,
  arm TEXT,
  variant TEXT,
  attempt INTEGER NOT NULL DEFAULT 1,
  resumed_from_episode_id TEXT,
  provider_id TEXT,
  model_id TEXT NOT NULL,
  quantization TEXT,
  adapter_id TEXT,
  adapter_version TEXT,
  sampling TEXT NOT NULL DEFAULT '{}',
  shared_inputs TEXT NOT NULL DEFAULT '[]',
  task_text_digest TEXT,
  task_text_chars INTEGER,
  brief_digest TEXT,
  brief_chars INTEGER,
  body_blob TEXT,
  payload_blob TEXT,
  total_tool_calls INTEGER,
  deduplicated_tool_calls INTEGER,
  decode_failures INTEGER NOT NULL DEFAULT 0,
  wrong_tool_calls INTEGER NOT NULL DEFAULT 0,
  schema_misuse_calls INTEGER NOT NULL DEFAULT 0,
  runtime_error_calls INTEGER NOT NULL DEFAULT 0,
  required_gate_runs INTEGER,
  expected_gate_runs INTEGER,
  segments_truncated INTEGER NOT NULL DEFAULT 0,
  capture_integrity TEXT NOT NULL DEFAULT 'unknown',
  -- 'present' or 'expired'. The retention sweeper of section 2.6 sets 'expired'
  -- after it deletes the body file and the call payload file, so an export
  -- refuses the episode instead of reading a missing file.
  payload_state TEXT NOT NULL DEFAULT 'present',
  score_fidelity INTEGER,
  score_code_quality INTEGER,
  score_judgment INTEGER,
  score_tool_use INTEGER,
  scored_by TEXT,
  scored_at INTEGER,
  closed_at INTEGER,
  close_reason TEXT,
  started_at INTEGER,
  ended_at INTEGER,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_intern_episodes_run ON intern_episodes (run_id);
CREATE INDEX IF NOT EXISTS idx_intern_episodes_agent ON intern_episodes (agent_id);
CREATE INDEX IF NOT EXISTS idx_intern_episodes_role_ended
  ON intern_episodes (role_id, ended_at DESC);
CREATE INDEX IF NOT EXISTS idx_intern_episodes_adapter
  ON intern_episodes (adapter_id, ended_at DESC);
CREATE INDEX IF NOT EXISTS idx_intern_episodes_purpose
  ON intern_episodes (purpose, suite_id, arm);
CREATE INDEX IF NOT EXISTS idx_intern_episodes_open
  ON intern_episodes (closed_at) WHERE closed_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_intern_episodes_task ON intern_episodes (task_id);
```

Design notes on the columns that carry a decision.

- `purpose` holds `'production'`, `'eval'` or `'replay'`, and `arm` holds `'adapter-on'` or
  `'adapter-off'`. Without them an evaluation episode is indistinguishable from an ordinary
  episode, a null `adapter_id` cannot tell the off-arm from a production run on the base model, and
  an evaluation replay would enter the next training set. The exporter selects
  `purpose = 'production'` only.
- `base_commit` holds the git commit of the worktree at open. Without it "the same starting file
  state" is a claim and not a fact, and a held-out task that the senior has since finished cannot
  be replayed against the state the intern saw.
- `payload_blob` names the per-episode JSON Lines file of section 3.9. It is the only source of the
  full arguments and the tool results.
- `closed_at` and `close_reason` make the close idempotent and let a boot sweeper find an orphan.
  `close_reason` holds `'exit'`, `'spawn-failed'`, `'sweeper'` or `'restored'`.
- `turn_ordinal` separates the turns of one `agentId`. A queued message starts a new turn, and the
  buffer marks the boundary (`agent-output-buffer.service.ts:141-147 markTurnBoundary`), so one
  lane can produce several episodes.

- `cli_session_ids` is a JSON array because a resumed lane may receive a new CLI session id
  (`episode-data-notes.md:103-105`). The recorder appends every observed id and keeps the latest
  in `cli_session_id`. Nothing overwrites the earlier id.
- `body_blob` names a JSON file outside the repository that holds the long text: the task text,
  the structured brief, the four score reasons, and the per-tool verdict table. SQLite keeps the
  digest, the length and the counters. This follows the existing split between metadata and bulk
  output, where `PersistedAgentOutput` lives in one JSON file per lane under the session folder
  (`libs/backend/persistence-sqlite/src/lib/session-store/file-session-blob-store.ts:19`,
  path built at `:64`). The file is `~/.ptah/episodes/<episode_id>.body.json`, the directory is
  created with mode `0700` and the file with mode `0600`, and the path is relative to the episode
  root so a moved home directory does not strand it. Deleting an episode row deletes its two files
  in the same operation, and a boot sweep deletes any file whose row is gone, so a blob never
  outlives the row that explains it.
- `capture_integrity` holds `'ok'`, `'mismatch'` or `'unknown'`. Section 3.6 defines it.

The four score columns hold the 5-point scale of `episode-data-notes.md:28-37`. A null score means
"not scored yet", which matches the three-state nullability contract that
`migrations/0034_skill_session_verdicts.ts:4-50` already documents for a verdict table.

### 2.4 Table 2 — `intern_episode_tool_calls` (migration 0098)

One row per de-duplicated tool call. This table is the automated form of the tool-use block in
`episode-data-notes.md:41-51` and it keeps the three failure categories of `:53-61` apart.

```sql
CREATE TABLE IF NOT EXISTS intern_episode_tool_calls (
  episode_id TEXT NOT NULL,
  tool_call_id TEXT NOT NULL,
  tool_call_id_source TEXT NOT NULL,
  ordinal INTEGER NOT NULL,
  tool_name TEXT NOT NULL,
  origin TEXT NOT NULL,
  args_bytes INTEGER,
  args_head TEXT,
  args_digest TEXT,
  validity TEXT NOT NULL,
  error_text TEXT,
  result_bytes INTEGER,
  result_is_error INTEGER NOT NULL DEFAULT 0,
  better_tool TEXT,
  corruption_marker TEXT,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (episode_id, tool_call_id)
);
CREATE INDEX IF NOT EXISTS idx_intern_tool_calls_validity
  ON intern_episode_tool_calls (validity, tool_name);
CREATE INDEX IF NOT EXISTS idx_intern_tool_calls_tool
  ON intern_episode_tool_calls (tool_name, episode_id);
```

`validity` holds exactly one of six values. The first three are the three distinct failure
categories of the notes, and they stay apart because they need different fixes.

| Value | Meaning | Source evidence |
| --- | --- | --- |
| `valid` | Well-formed, correct tool, complete arguments, successful result. | — |
| `decode-failure` | The payload never parsed as JSON. One `Edit` failed at 556 bytes, and one case emitted `<<` as `‹‹` and truncated at 63 bytes. | `episode-data-notes.md:55-57` |
| `wrong-tool` | Valid JSON and the wrong tool, for example a shell script to read a file when `ptah_grep` exists. Measured as avoidable `Bash`. | `episode-data-notes.md:58-59` |
| `schema-misuse` | Well-formed JSON, the right tool, a missing required argument. Two `ptah_read_symbol` calls passed only `file`. | `episode-data-notes.md:60-61` |
| `runtime-error` | Well-formed and correct, but the result returned an error for an environmental reason. The notes count malformed calls and failed calls separately. | `episode-data-notes.md:43-45` |
| `unknown` | No result arrived. A malformed call can hang a lane. | `episode-data-notes.md:63-64` |

`corruption_marker` records a character-corruption incident, for example the `‹‹` substitution.
The notes count corruption incidents as their own measure (`episode-data-notes.md:46`).

`args_head` is written only for a row whose `validity` is not `valid`, it is capped at 512
characters, and it passes the redaction chain of section 6.3 first. `error_text` is recorded
verbatim and never paraphrased (`episode-data-notes.md:93-94`), capped at 2,048 characters, and
redacted.

This table holds no full arguments and no tool result body on purpose. SQLite holds what a metric
query needs, and every metric in section 8.3 is a count or a ratio over these columns. The full
arguments and the truncated results live in the per-episode payload file of section 3.9, which is
the single source the exporter of section 6 and the artifact diff of section 4.3 read. Keeping the
bulk out of SQLite also keeps the shared database small, which matters because every host shares
one handle (`libs/backend/persistence-sqlite/src/lib/sqlite-connection.service.ts:879`).

### 2.5 TypeScript types

The types live in `libs/backend/intern-episodes/src/lib/episode.schema.ts` and are exported from
`libs/backend/intern-episodes/src/index.ts`. Zod validates at the write edge, which is the same
arrangement as `LaneOutcomeRowSchema` (`libs/backend/lane-outcomes/src/lib/lane-outcome.schema.ts:56`).

```ts
export type ToolCallValidity =
  | 'valid'
  | 'decode-failure'
  | 'wrong-tool'
  | 'schema-misuse'
  | 'runtime-error'
  | 'unknown';

export type CaptureIntegrity = 'ok' | 'mismatch' | 'unknown';

export type ToolCallOrigin = 'ptah' | 'native' | 'mcp' | 'unknown';

export interface EpisodeToolCall {
  readonly episodeId: string;
  readonly toolCallId: string;
  readonly toolCallIdSource: 'provider' | 'synthetic';
  readonly ordinal: number;
  readonly toolName: string;
  readonly origin: ToolCallOrigin;
  readonly argsBytes: number | null;
  readonly argsHead: string | null;
  readonly argsDigest: string | null;
  readonly validity: ToolCallValidity;
  readonly errorText: string | null;
  readonly resultBytes: number | null;
  readonly resultIsError: boolean;
  readonly betterTool: string | null;
  readonly corruptionMarker: string | null;
}

export interface EpisodeScores {
  readonly fidelity: number | null;
  readonly codeQuality: number | null;
  readonly judgment: number | null;
  readonly toolUse: number | null;
  readonly scoredBy: string | null;
  readonly scoredAt: number | null;
}

export interface EpisodeModelRef {
  readonly providerId: string | null;
  readonly modelId: string;
  readonly quantization: string | null;
  readonly adapterId: string | null;
  readonly adapterVersion: string | null;
  readonly sampling: Readonly<Record<string, number>>;
}

export type EpisodePurpose = 'production' | 'eval' | 'replay';
export type EpisodeArm = 'adapter-on' | 'adapter-off';
export type RunIdState = 'pending' | 'resolved' | 'ambiguous' | 'absent';
export type EpisodeCloseReason = 'exit' | 'spawn-failed' | 'sweeper' | 'restored';

export interface InternEpisodeRecord {
  readonly episodeId: string;
  /** Null until the outcome row is found. Never a key the recorder invented. */
  readonly runId: string | null;
  readonly runIdState: RunIdState;
  readonly agentId: string;
  readonly turnOrdinal: number;
  readonly purpose: EpisodePurpose;
  readonly suiteId: string | null;
  readonly arm: EpisodeArm | null;
  readonly baseCommit: string | null;
  readonly cliSessionId: string | null;
  readonly cliSessionIds: readonly string[];
  readonly parentSessionId: string | null;
  readonly workspaceRoot: string | null;
  readonly taskId: string | null;
  readonly taskFolder: string | null;
  readonly roleId: string;
  readonly variant: string | null;
  readonly attempt: number;
  readonly resumedFromEpisodeId: string | null;
  readonly model: EpisodeModelRef;
  readonly sharedInputs: readonly string[];
  readonly taskTextDigest: string | null;
  readonly taskTextChars: number | null;
  readonly briefDigest: string | null;
  readonly briefChars: number | null;
  readonly bodyBlob: string | null;
  readonly payloadBlob: string | null;
  readonly counters: EpisodeCounters;
  readonly segmentsTruncated: boolean;
  readonly captureIntegrity: CaptureIntegrity;
  /** 'expired' once the retention sweeper of section 2.6 removed the files. */
  readonly payloadState: 'present' | 'expired';
  readonly scores: EpisodeScores;
  readonly closedAt: number | null;
  readonly closeReason: EpisodeCloseReason | null;
  readonly startedAt: number | null;
  readonly endedAt: number | null;
}

export interface EpisodeCounters {
  readonly totalToolCalls: number | null;
  readonly deduplicatedToolCalls: number | null;
  readonly decodeFailures: number;
  readonly wrongToolCalls: number;
  readonly schemaMisuseCalls: number;
  readonly runtimeErrorCalls: number;
  readonly requiredGateRuns: number | null;
  readonly expectedGateRuns: number | null;
}
```

The episode body, which holds the text, is a separate type written to the blob file and never to
SQLite.

```ts
export interface InternEpisodeBody {
  readonly episodeId: string;
  readonly taskText: string;
  readonly brief: Readonly<Record<string, unknown>> | null;
  readonly scoreReasons: Readonly<Record<keyof EpisodeScores, string>> | null;
  readonly perToolVerdicts: readonly { tool: string; calls: number; verdict: string }[];
  readonly redactionVersion: number;
}
```

The payload file holds one of these per line, in call order. It is the exporter's only input.

```ts
export interface EpisodeCallPayload {
  readonly episodeId: string;
  readonly toolCallId: string;
  readonly ordinal: number;
  readonly toolName: string;
  /** Redacted. The full assembled arguments, as JSON text. */
  readonly argumentsJson: string;
  /** Redacted, then truncated. Null when no result arrived. */
  readonly resultText: string | null;
  readonly resultBytesBeforeTruncation: number | null;
  readonly resultTruncated: boolean;
  readonly resultIsError: boolean;
  /** The assistant text that followed the result, redacted. */
  readonly groundedAnswer: string | null;
  readonly redactionVersion: number;
}
```

### 2.6 Retention and deletion

Decision 5 of the decisions of record. Four classes of data have four different lifetimes, because
they carry different content. The sensitive class is the one that holds real arguments and real
results, and it gets the short limit. The counter class holds no argument, so deleting it would
destroy the metric history for no privacy gain.

| Class | Where | Default lifetime | Why |
| --- | --- | --- | --- |
| Episode row | `intern_episodes`, `intern_episode_tool_calls` | No limit | Counters, validity labels, scores and identifiers only. The evaluation history of section 8 reads them, and a deleted row makes an old comparison unreproducible. |
| Episode body file and call payload file | `~/.ptah/episodes/<episode_id>.jsonl` and the body blob | 30 days after the episode closes | They hold redacted but real arguments and truncated results (section 3.9). Thirty days covers the review window of a task and the export that follows it. |
| Pinned payload file | the same files | 90 days, a hard ceiling | A file that an approved but unexported pair still needs is kept past 30 days. The ceiling stops an unexported pair from pinning a file forever. |
| Pair row | `intern_training_pairs` | 180 days after the last dataset that used it | A pair is the training value of the loop. It holds the corrected arguments in full (section 4.4), so it is not kept without a limit. |
| Dataset files | `~/.ptah/datasets/<role_id>/<dataset_id>/` | Until the adapter that used them leaves `'candidate'` and `'promoted'`, then 90 days | A promoted adapter must stay reproducible. A rejected or rolled-back one does not. |

Five rules govern the sweeper.

1. **One sweeper, at host boot and once a day.** It runs beside the boot sweep of section 3.1 and
   the orphan-blob sweep of section 2.3, in the same component and on the same schedule, rather
   than as a second scheduler. The two sweeps answer different questions: one closes an open
   episode, the other deletes an expired file.
2. **A file is deleted before its row.** A row whose file is gone records
   `payload_state = 'expired'`, so a later export refuses the episode instead of reading a missing
   file. A missing file is never treated as an empty file.
3. **A deletion is counted, never silent.** The sweeper records how many files and rows it removed
   per class. A capture gap and a retention deletion must not look alike in the metrics.
4. **Every lifetime is a setting.** The defaults above are the shipped values. The keys live beside
   the other role settings, and a value of `0` means "no limit" for the row classes only. A body
   file and a payload file cannot be set to "no limit", because the document states that they are
   the sensitive class.
5. **A pinned holdout episode is never deleted by the sweeper.** Its files are retained while its
   `holdout_tasks` row exists, because section 8.5 replays it against a pinned commit.

---

## 3. Capture points in the lane runtime and the review flow

Every hook below calls `C1 EpisodeCapturePort`. The port is declared at
`libs/backend/platform-core/src/interfaces/episode-capture.interface.ts` with its token in
`PLATFORM_TOKENS` (`libs/backend/platform-core/src/di/tokens.ts:11-12`). The lane runtime resolves
it optionally. When no implementation is bound, every call is a no-op and the lane behaves as it
does today.

```ts
export interface IEpisodeCapture {
  openEpisode(input: EpisodeOpenInput): string | null;
  noteSessionId(episodeId: string, cliSessionId: string): void;
  noteSegment(episodeId: string, segment: CliOutputSegment): void;
  noteRawToolArguments(agentId: string, raw: RawToolArgumentFragment): void;
  noteTurnBoundary(episodeId: string): string | null;
  /** Idempotent. A second call with the same reason writes nothing. */
  closeEpisode(episodeId: string, exit: EpisodeExitInput): void;
}
```

`noteSegment` takes the whole segment rather than a pre-parsed call, because the normalization that
decides what counts as a tool call already exists and must not be reimplemented (section 3.6).
`noteTurnBoundary` closes the current episode and returns the id of the next one, so a multi-turn
lane produces one episode per turn.

### 3.1 Open — the brief and the task text

Hook: `executeSpawn` at
`libs/backend/cli-agent-runtime/src/lib/cli-agents/agent-process-manager.service.ts:830`, which
`spawn()` calls at `:783`.

Captured live: `task`, `cli`, `model`, `role`, `timeout`, `taskFolder`, `deliverables`,
`permission`, `modelTier`, `taskKind`, `resumeSessionId` and the `route` and `phase` identity.
Every one of these fields exists on `SpawnAgentRequest`
(`libs/shared/src/lib/types/agent-process.types.ts:587`, fields at `:597-698`) and on
`AgentProcessInfo` (`:303`, fields at `:312-417`).

The task text is taken from `AgentProcessInfo.originalTask` (`agent-process.types.ts:417`), not
from `task` (`:313`), because the host appends contract text to the task that the lane receives
(`libs/backend/cli-agent-runtime/src/lib/cli-agents/lane-reporting-contract.ts:23`, `:32`, `:42`,
`:49`). Training on the appended contract text would teach the model to reproduce Ptah's own
instructions.

The structured brief is a separate capture. It is assembled in
`libs/backend/lane-routing/src/lib/brief/assemble-brief.ts` and `brief/do-args.ts:29`, it is typed
at `contracts/decision-brief.schema.ts:138` and `:349`, and it is handed to the caller as
`do.args`. It is not stored on the lane record. The recorder therefore captures the brief where it
is assembled and keys it by the route identity, which `lane_outcome_records` already stores
through `migrations/0085_lane_outcome_route_identity.ts` and which `LaneOutcomeRowSchema` exposes
as `routeId` and `phaseId` (`libs/backend/lane-outcomes/src/lib/lane-outcome.schema.ts:112-113`).
A lane that was spawned without a route has no structured brief. Its episode records
`brief_digest` as null and keeps the task text only. This is honest and it loses nothing, because
a lane without a route received no assembled brief.

Reason for live capture: `executeSpawn` is the only point that holds the full request before the
process starts, and a spawn that fails never reaches lane exit.

**A failed spawn must be closed explicitly.** `failSpawn` at
`agent-process-manager.service.ts:856` has two branches, and the first one is a silent exit for the
episode. When the spawn has not replied yet, it sets the status to `failed`, calls
`this.agents.delete(ticket.agentId)` and returns at `:864-871` without any `agent:exited` event, so
the exit hook of section 3.5 never runs. The design therefore hooks `failSpawn` itself and closes
the episode with `close_reason = 'spawn-failed'`. Without this hook the claim that a failed start
is still an episode would be false, and the episode would stay open forever.

**Two more paths leave an episode open.** A host restart restores a lane through
`agent:output-recovered` (`wiring/agent-events.ts:466-475`), which persists the recovered output and
has no exit path. A killed host loses the recorder's in-memory state entirely. The design adds a
boot sweeper in `EpisodeRecorder` that runs once at host start, selects every row where
`closed_at IS NULL`, and closes each one with `close_reason = 'sweeper'` and
`capture_integrity = 'unknown'`. A swept episode never enters a dataset, which is the same
exclusion rule as a count mismatch.

**One lane can be several episodes.** A queued message continues the conversation, and the output
buffer stamps a turn boundary so two turns never merge
(`agent-output-buffer.service.ts:123-147`). Each turn is one attempt in ledger terms, so each turn
is one episode. `noteTurnBoundary` closes the open episode with `close_reason = 'exit'` and opens
the next one with the same `agent_id`, the same `cli_session_id` and `turn_ordinal + 1`. The task
text of a later turn is the queued message, not the original task.

### 3.2 The CLI session id — two paths

Hooks: the `updateCliSessionId` closure at `agent-process-manager.service.ts:2128` and
`sdkHandle.onSessionResolved(...)` at `:2315`. The closure is called from `trackSdkHandle` at
`:2269` and from the resolved callback at `:2317`.

Both paths append through `noteSessionId`. The recorder never overwrites, because a resumed lane
may receive a new CLI session id, and the manual ledger records exactly that case: a resume
produced a new id rather than reusing the resumed one (`episode-data-notes.md:15`,
`:103-105`). `cli_session_ids` keeps the ordered list and `cli_session_id` keeps the latest.

Reason for live capture: the id is the only key that locates the lane transcript at
`~/.claude/projects/<encoded-worktree-path>/<cliSessionId>.jsonl`
(`episode-data-notes.md:98-99`). The transcript is a diagnostic path for a senior, not a data
source for the loop, and its content is never copied into the repository.

### 3.3 Tool calls

Hooks: `AgentOutputBuffer.appendSegment` at
`libs/backend/cli-agent-runtime/src/lib/cli-agents/agent-output-buffer.service.ts:93` and
`appendStreamEvent` at `:154`.

`appendSegment` already updates the metadata summary at `:111`, so the capture call sits next to
an existing per-segment hook. A `tool-call` segment carries `toolName` (`agent-process.types.ts:876`),
`toolArgs` (`:878`), the raw `toolInput` object (`:880`) and `toolCallId`, which links a call to
its result (`:886`).

Reason for live capture rather than derivation at exit: `appendSegment` stops accumulating at
`MAX_ACCUMULATED_SEGMENTS`, which is `500`
(`libs/backend/cli-agent-runtime/src/lib/cli-agents/agent-process-manager-helpers.ts:122`), and
sets `segmentsTruncated` instead (`agent-output-buffer.service.ts:112-118`). The persisted record
documents the same cap ("Full structured segments (already capped upstream at 500)",
`libs/backend/agent-sdk/src/lib/session-metadata-store.ts:821`). A 50-call episode fits, but a
long episode with many text segments does not, and the lost segments are exactly the late tool
calls that a correction round produces. Live capture of the tool calls is therefore mandatory, and
the counters that the existing summary maintains past the cap stay the cross-check.

### 3.4 Failures

Hook: a segment whose type is `'tool-result-error'` (`agent-process.types.ts:817`). The adapters
project it at `cli-adapters/pi-cli.adapter.ts:1086`, `cli-adapters/codex/codex-lane-events.ts:189`,
`cli-adapters/cursor-cli.adapter.ts:784`,
`ptah-cli/helpers/ptah-cli-stream-loop.service.ts:662` and
`libs/backend/provider-session-contracts/src/lib/cli-segment-projector.ts:57`. Today the
projection increments counters and renders in the transcript, and nothing retries or rewrites it.

Captured live: `segment.content` as the verbatim error text, the matching `toolCallId`, and the
byte length of the result. The recorder sets `result_is_error` and classifies `validity`.

**A decoding failure is not visible at the segment hook.** This is a correction to an earlier draft
of this design. The custom OpenAI translation proxy emits `content_block_start` with
`input: {}` (`libs/backend/auth-providers/src/lib/translation/response-translator.ts:283-290`) and
then forwards each raw argument fragment verbatim as `input_json_delta.partial_json`
(`:292-303`). The client assembles the fragments. By the time a `tool-call` segment reaches
`appendSegment`, a payload that never parsed has already become an empty object or a client-side
validation error, and a classifier at that hook would file it as `schema-misuse`. The headline
separation between a decoding failure and a schema misuse would collapse into one bucket, which is
the opposite of what the ledger requires.

The capture of a decoding failure therefore sits at the proxy, not at the segment. The recorder
exposes `noteRawToolArguments(agentId, fragment)`, and the proxy calls it beside the relay at
`response-translator.ts:292-303`. The recorder concatenates the fragments per tool call, tries
`JSON.parse` once at the end of the block, and records the parse outcome, the byte count and the
head. This is the seam the anchor set already named as a candidate, and it is the only place where
the raw bytes the model produced are visible.

Classification rules, in order:

1. The concatenated raw fragments for the call did not parse as JSON, or they carry a corruption
   marker such as `‹‹` for `<<`. Then `validity` is `decode-failure`. This is decided at the proxy
   seam, never from the segment.
2. The error text matches the Zod issue list that the MCP boundary produces. Every agent tool
   runs `safeParse` and returns an `isError` tool result with a readable issue list through
   `describeZodIssues` (`protocol-dispatcher.ts:1400`, `:1797`, `:1838`, `:1878`, `:1917`,
   `:1954`, `:1985`, `:2076`, `:2137`, `:2188`, `:3491`, and the import at `:232`). The rendered
   shape is visible at `mcp-core/nav/grep.ts:546`, which builds
   `Error: invalid <tool> arguments — <issues>`. Then `validity` is `schema-misuse`.
3. The result is not an error, the tool is `Bash`, and a Ptah tool covers the same operation.
   Then `validity` is `wrong-tool` and `better_tool` names the Ptah tool. The substitutable
   categories already exist as counters in `ToolCallSummarySubstitutableNative`
   (`agent-process.types.ts:1124-1129`): `textSearch`, `fileRead`, `pathListing` and `gitRead`.
   The classifier reuses that same mapping so the two measures cannot disagree.
4. The result is an error and none of the above holds. Then `validity` is `runtime-error`.
5. No result arrived before the episode closed. Then `validity` is `unknown`.

Rule 1 covers only a lane that runs through the custom translation proxy, which is the path the
`unsloth-local` provider uses (`custom-openai-translation-proxy.ts:18`, `:101`). A lane on a vendor
CLI that talks to its own endpoint never passes through the proxy, so its decoding failures stay
invisible and its rows are classified by rules 2 to 5 only. The episode records
`decode_capture = 'proxy' | 'unavailable'` so a metric never mixes the two populations.

**Assumption to resolve before PR 2 lands.** The exact fragment shape that a quantized Qwen4 model
emits for a malformed call has not been observed in this repository. The check is one recorded
episode with a known malformed call, captured at the proxy seam, whose raw fragments are kept for
inspection. Until that recording exists, rule 1 is a design intent and not a verified behavior.

Rules 1 and 2 are the reason that `decode-failure` and `schema-misuse` must stay separate. A
decoding failure is a quantization and decoding problem that training can fix. A schema misuse is a
prompt and skill problem that a lesson can fix in one round.

### 3.5 Close

Hook: `readOutputForPersistence` at `agent-process-manager.service.ts:3202`, which
`libs/backend/cli-agent-runtime/src/lib/wiring/agent-events.ts:649` calls once the lane is
terminal. The same site already warns when the output was reaped first (`:654-659`).

Derived at exit, not captured live:

| Derived value | Source |
| --- | --- |
| `total_tool_calls` | `PersistedAgentOutput.toolCallSummary.totalCalls` (`session-metadata-store.ts:819`, type at `agent-process.types.ts:1140`). |
| `segments_truncated` | `PersistedAgentOutput.segmentsTruncated` (`session-metadata-store.ts:817`). |
| `deduplicated_tool_calls` | A COUNT over `intern_episode_tool_calls` for the episode. |
| The four validity counters | A GROUP BY over `intern_episode_tool_calls`. |
| `required_gate_runs` | A COUNT of calls that match the role's declared gate command. |
| `ended_at`, exit status | `AgentProcessInfo.status` at the same site (`agent-events.ts:640`). |

Reason for derivation: each of these is a fold over data that already exists. Writing a counter
live would create two sources for one number.

**Close is idempotent and gated.** `persistCliSessionReference` runs on spawn, on every checkpoint
and at exit (`wiring/agent-events.ts:455-457`, `:466-475`), so the exit site can be reached more
than once for one lane. `closeEpisode` therefore writes only when `closed_at IS NULL`, and it
refuses to close while `AgentProcessInfo.status` is `'running'` or `'starting'`, which is the same
terminal test the persistence site already applies at `agent-events.ts:640`. A timed-out lane and a
stopped lane are terminal statuses, so both close through this path with `close_reason = 'exit'`.

**When the output was already reaped** the derived counters are unavailable, because
`readOutputForPersistence` returns nothing and the site logs
"output unavailable for persistence (already cleaned up?)" (`agent-events.ts:654-659`). The episode
then keeps the counters it accumulated live, sets `total_tool_calls` to null and sets
`capture_integrity = 'unknown'`. It is not treated as a complete episode.

### 3.6 De-duplication and the integrity check

The de-duplication rule comes from the manual ledger. Transcript entries are replayed after a
context compaction, so an un-de-duplicated count double-reports. The senior de-duplicated
`tool_use` by `tool_use_id`, and the de-duplicated count then matched the lane completion signal
exactly (`episode-data-notes.md:103-106`).

Inside Ptah the equivalent key is `CliOutputSegment.toolCallId`
(`agent-process.types.ts:886`). The design makes the rule structural rather than procedural:

- The primary key of `intern_episode_tool_calls` is `(episode_id, tool_call_id)`, and the
  recorder writes with `INSERT OR IGNORE`. A replayed segment is a no-op by construction. No
  caller has to remember to de-duplicate.
- When a segment carries no `toolCallId`, the recorder synthesizes the key from
  `(ordinal, tool_name, args_digest)` and sets `tool_call_id_source` to `'synthetic'`.
- At close, the recorder compares `deduplicated_tool_calls` with
  `toolCallSummary.totalCalls`. Equal counts set `capture_integrity` to `'ok'`. Unequal counts set
  `'mismatch'`.
- Only an episode whose `capture_integrity` is `'ok'` may enter a dataset. This makes the manual
  rule "the de-duplicated count must match the lane completion signal" an enforced gate rather
  than a note, and it reproduces the ledger's own arithmetic check, where 15 plus 20 equalled 35
  for one session and 36 for another (`episode-data-notes.md:105-106`).

**The recorder must count what the summary counts.** `recordToolSegment` does more than count
`tool-call` segments. A standalone `command` segment is normalized into a synthetic `bash` tool call
plus its outcome from the exit code
(`libs/shared/src/lib/tool-guidance/tool-call-summary.ts:391-413`), a `file-change` segment settles
a pending call (`:368-373`), and a `command` segment with a known call id settles that call instead
(`:376-386`). A hook that looked at `tool-call` segments only would under-count every Copilot shell
completion and every OpenCode `Bash` call, and the integrity check would report a mismatch on a
healthy episode. The recorder therefore feeds whole segments to the same normalization through
`noteSegment` and reuses `recordToolSegment`'s rules rather than restating them.

**What the check proves, and what it does not.** Both counts derive from the same `appendSegment`
stream, so the check proves that the recorder wrote a row for every segment the summary counted. It
does not prove that the stream itself was complete. It cannot detect a segment that no adapter
emitted, and it never reads the transcript files whose replay behavior motivated the rule, because
this design never reads those files. The protection against the replay case is structural instead:
the primary key makes a repeated call id a no-op whatever the source. Three further limits are
stated rather than hidden. `toolCallSummary` counts segments past the 500-segment cap
(`agent-process.types.ts:1131-1133`), so a cap overflow and a capture gap both appear as a mismatch,
and the recorder stores `segments_truncated` next to `capture_integrity` so a senior can tell them
apart. A synthetic call id weakens the de-duplication for adapters that emit none. And an episode
whose output was reaped has no comparison at all.

### 3.7 Verdict

Hooks: `LaneOutcomeRecorder.attachReview` at
`libs/backend/lane-outcomes/src/lib/lane-outcome-recorder.service.ts:348` and `captureReview` at
`:375`. `captureReview` calls `attachReview` at `:391`, and `recordSubagentEnded` calls
`captureReview` at `:295`.

**The verdict is read, never copied.** An earlier draft said the recorder subscribes to the outcome
write pipeline. There is no subscription seam in
`libs/backend/lane-outcomes/src/lib/write/outcome-write-pipeline.ts`, and adding one would
contradict section 10.3, which keeps `lane-outcomes` unchanged. The verdict therefore stays where it
already is. Section 8.3 reads `verdict`, `final_review`, `failure_class` and `budget_stopped`
through the `run_id` join of section 2.1, and no episode column duplicates them. A duplicate would
also go stale, because a review can arrive up to 24 hours after the run
(`0054_lane_outcome_records.ts:16-21`).

The parser stays the authority on what a verdict is. It returns identifiers and a verdict only, and
callers must not log or persist the text
(`libs/backend/lane-outcomes/src/lib/review-verdict.parser.ts:26-28`). Its verdict set is
`'approved' | 'revise' | 'rejected'` (`:31`) and its refusal set is
`'no-target' | 'no-verdict' | 'ambiguous' | 'self-review' | 'too-large'` (`:33-34`). A review
deliverable needs one or more agreeing verdict lines and exactly one reviewed run (`:60`,
`:67-85`).

The consequence for section 4 is direct. A reviewer's prose is never a correction source.

### 3.8 Close-out

Hook: the learning step of task close-out. `HarvestStep` is at
`libs/backend/task-end-hook/src/lib/steps/harvest.step.ts:76`, it maps its result at `:56` and
calls `harvestTask` at `:103`, and `TaskCloseOutService.learn()` drives it at
`libs/backend/task-end-hook/src/lib/close-out/task-close-out.service.ts:198`.

The design adds a sibling step, `EpisodeLearningStep`, with its own port
`libs/backend/task-end-hook/src/lib/ports/episode-learning.port.ts`. It does not extend
`HarvestPort`, because that port returns "a count, never text"
(`libs/backend/task-end-hook/src/lib/ports/harvest.port.ts:11-31`) and because its outcome set is
fixed at `harvested | already-harvested | no-carrier | harvest-failed | not-completed`. Widening
it would change a contract that `mapHarvestResult` and the close-out store already depend on.

The new step does three things at close-out: it computes the artifact diff of section 4.3, it
promotes approved lessons through section 5, and it marks the episodes of the task as complete.
It returns counts only, in the same spirit as the port beside it.

### 3.9 The call payload file

The exporter needs the full arguments, the tool results and the grounded answers. SQLite holds none
of them, and nothing in the repository holds them in a usable form. `PersistedAgentOutput.segments`
is capped at 500 (`session-metadata-store.ts:821`), it drops images, and it is per lane rather than
per turn. The vendor transcript files hold everything and are out of bounds, because transcript
content is never copied into Ptah's own stores (`episode-data-notes.md:100-101`). Without a named
source the export of section 6 could not be built at all.

`EpisodePayloadWriter` is that source. It appends one `EpisodeCallPayload` line per tool call to
`~/.ptah/episodes/<episode_id>.jsonl`, live, in call order, from the same `noteSegment` and
`noteRawToolArguments` hooks. Four rules govern it.

1. **Redact first, truncate second.** Section 6.3 defines the chain and section 6.4 the cap.
   Truncating first can cut a secret in half and defeat a literal-value redactor, because
   `redactSecrets` replaces exact occurrences only
   (`cli-adapters/sdk-error-summary.ts:34-46`).
2. **Truncate at write, not at export.** A 671,386-character result (`context.md:71`) must never
   reach the disk in full. The write cap is generous (32,000 characters) so that one capture can
   serve several export budgets, and the export cap of section 6.4 narrows it further.
3. **Mode `0600`, directory `0700`.** The file holds redacted but real arguments.
4. **Deleted with its row, and deleted on expiry.** The same rule as the body blob. The file also
   expires 30 days after the episode closes, or 90 days when an unexported pair still needs it, and
   the row then carries `payload_state = 'expired'` (section 2.6).

The file is also the baseline that two other features need. The artifact diff of section 4.3 reads
the `Write` and `Edit` payloads of the episode to reconstruct what the intern produced, and the
de-duplication hash of section 6.5 reads the result head. Neither had a baseline before.

---

## 4. Correction pairs into a training-pairs store

### 4.1 The logical record

The logical record stays the `training-pairs.jsonl` shape of `episode-data-notes.md:84-91`.

```
{kind: "tool-call", variant, attempt, timestamp,
 bad: {tool, args_head, args_bytes, error, note?},
 good: {tool, args, then?, note?},
 lesson}

{kind: "artifact", variant, intern_file, final_file, summary_of_changes, caveat?}
```

The physical store is the table below. The senior never edits the rows, exactly as the senior
never edited the `.jsonl` and edited `make-training-pairs.mjs` instead
(`episode-data-notes.md:82`).

### 4.2 Table 3 — `intern_training_pairs`

```sql
CREATE TABLE IF NOT EXISTS intern_training_pairs (
  pair_id TEXT NOT NULL PRIMARY KEY,
  episode_id TEXT NOT NULL,
  run_id TEXT,
  tool_call_id TEXT,
  kind TEXT NOT NULL,
  source TEXT NOT NULL,
  variant TEXT,
  attempt INTEGER,
  bad_tool TEXT,
  bad_args_head TEXT,
  bad_args_bytes INTEGER,
  bad_error TEXT,
  bad_note TEXT,
  good_tool TEXT,
  good_args TEXT,
  good_then TEXT,
  good_note TEXT,
  intern_file TEXT,
  final_file TEXT,
  summary_of_changes TEXT,
  caveat TEXT,
  lesson TEXT NOT NULL,
  approved INTEGER NOT NULL DEFAULT 0,
  approved_by TEXT,
  approved_at INTEGER,
  redaction_version INTEGER NOT NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_intern_pairs_episode
  ON intern_training_pairs (episode_id);
CREATE INDEX IF NOT EXISTS idx_intern_pairs_approved
  ON intern_training_pairs (approved, created_at DESC);
```

`source` holds `'outcome-report'`, `'artifact-diff'` or `'senior-ui'`. `kind` holds `'tool-call'`
or `'artifact'`.

### 4.3 Where a pair comes from in practice

Three sources, and one explicit refusal.

**Refused: a reviewer deliverable or a prose report.** `review-verdict.parser.ts:26-28` states
that free-form praise or the mere existence of a file is never a verdict, and that callers must
not persist the text. A reviewer deliverable therefore yields the verdict of section 3.7 and
nothing else. A prose report delivered through `ptah_agent_report`
(`protocol-dispatcher.ts:1984`) is never persisted as a verdict either. Treating prose as a
correction source would force the loop to parse free text, and the repository has already decided
against that.

**Source 1: an explicit structured report from the senior.** `ptah_outcome_report` cannot carry a
correction today. `OutcomeReportArgsSchema` is a strict discriminated union of exactly two kinds
(`libs/backend/lane-outcomes/src/lib/lane-outcome.schema.ts:21-45`), both objects are `.strict()`
(`:36`, `:44`), and the `review` kind carries a verdict enum and an optional reviewer run id and
no text (`:39-43`). The write pipeline behind it patches one row per `run_id`
(`migrations/0054_lane_outcome_records.ts:3-9`), while a correction is one of many per run.

The design therefore adds a new MCP tool, `ptah_episode_correction`, at
`libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-core/tools/episode-correction.tool.ts`,
built in the same shape as `outcome-report.tool.ts` (name at `:21`, input schema at `:48`, builder
at `:69`, runner at `:83`, refusal when the store is absent at `:88`). Its dispatch case joins the
others in `protocol-dispatcher.ts`, and its name is added to `AGENT_CONTROL_TOOLS`
(`mcp-caller-policy.ts:89-116`) so a read-only caller cannot call it. An unlisted name already
defaults to class `agent-control` (`mcp-caller-policy.ts:4-6`), so the tool is denied to
read-only callers even before the list is edited. Listing it is still required, because an
unlisted host tool is a silent default rather than a stated decision.

Its arguments are the `tool-call` record above: the target run, the failing `tool_call_id`, the
corrected tool and arguments, an optional follow-up step, and the lesson. The host fills `bad_tool`,
`bad_args_head`, `bad_args_bytes` and `bad_error` from the already-captured
`intern_episode_tool_calls` row rather than from the caller. The caller cannot overwrite the
observed failure with its own account of it.

**The intern must not be able to call it.** Classing the tool as `agent-control` is not a gate.
`isToolPermitted` returns `true` for a `privileged` caller before it even computes the class
(`mcp-caller-policy.ts:203-213`, class resolution at `:170-184`), and a lane token is issued with
`capability: 'privileged'` by default
(`cli-agents/cli-adapters/lane-mcp-credentials.ts:65-101`, the default at `:70`). An intern lane
would therefore be able to write its own training data, which is the one input that must come from
outside the model being trained. Three controls apply together.

1. **The handler refuses an agent caller.** `runEpisodeCorrection` reads the caller binding through
   `getCallerAgentId` and `getCallerSessionId`, which `outcome-report.tool.ts:17` already imports
   from `../mcp-request-context`. It accepts a `session` caller and refuses every binding whose
   `kind` is `'agent'`, with the reason `caller-not-permitted`. A correction is a senior judgment,
   and a session is the senior.
2. **The name is denied in lane credentials.** `McpCallerBinding` carries `disallowedTools`, and the
   dispatcher hides those names from `tools/list` and rejects them in `tools/call`
   (`mcp-caller-credentials.interface.ts:30-50`). `issueLaneMcpToken` already fills that list from
   the phase (`lane-mcp-credentials.ts:91-96`). The tool name joins that list for every lane,
   whatever its phase, so the intern never sees it offered.
3. **Self-targeting is refused.** Even a session caller may not write a pair whose target episode is
   its own run, which mirrors the existing `self-review` refusal
   (`review-verdict.parser.ts:33-34`, enforced at `write/report-effect.ts:48-67`).

The renderer path of source 3 carries the same rule. The RPC handler that writes a pair refuses a
target episode whose `role_id` is the caller's own role, so an automated surface cannot be driven
into writing a pair for the model that produced it.

**Source 2: a diff between the intern output and the senior final file.** The close-out step of
section 3.8 compares what the intern wrote against the file as it stands at close-out.
`deliverables` sits on `SpawnAgentRequest` (`agent-process.types.ts:639`) and on
`AgentProcessInfo` (`:390`), and the host already checks deliverables through
`libs/backend/lane-outcomes/src/lib/deliverable-check.ts`.

The baseline is the part that needs stating, because a file on disk at close-out is the senior
version and nothing holds the intern version. The baseline is the payload file of section 3.9: the
`Write` and `Edit` payloads of the episode, in order, reconstruct the content the intern produced
for each path. `summary_of_changes` is generated by a unified-diff summarizer in
`libs/backend/intern-episodes/src/lib/artifact-diff.ts` that reports changed hunk counts, added and
removed line counts and the changed symbol names. It is deterministic and calls no model.

A changed file produces one `artifact` row with `intern_file`, `final_file` and that summary. The
row stores the two paths and the summary, never the two file contents. An `artifact` row is a
review signal for the senior and a scoring input. It is not rendered into the Stage A dataset of
section 6.1, because a whole-file rewrite does not fit a 1,024-token sequence and because the
dataset teaches tool use rather than file authorship. Section 6.1 renders `tool-call` pairs only.

**Source 3: the senior scoring surface in the renderer.** The Electron renderer writes a pair
directly when the senior scores an episode and names a correction. This is the path that replaces
the hand-edited script.

### 4.4 What is stored and what is deliberately not stored

Stored: the failing call head capped at 512 characters, the verbatim error text capped at 2,048
characters, the corrected tool name, the corrected arguments in full, an optional follow-up step,
and the lesson wording.

Not stored, deliberately:

- **No transcript content in the repository.** Lane transcripts live outside the repository, per
  CLI session (`episode-data-notes.md:98-99`), and only the failing call head, its error text and
  the corrected call cross into Ptah's own store (`:100-101`). No episode table and no export file
  is ever written under a workspace path.
- **No arguments in the telemetry summary.** `ToolCallSummary` stores no arguments, results,
  commands or paths (`agent-process.types.ts:1131-1137`), and this design does not change that.
  The pair table is the only place that holds real arguments, it holds them because a `(bad, good)`
  pair cannot exist without them, and nothing in the telemetry path reads it.
- **No whole payload.** `args_head` is a truncated head, exactly as in the manual format
  (`episode-data-notes.md:93-94`). A decoding failure is reproduced from its head and its byte
  count, which is enough, because one `Edit` failed at 556 bytes and a size theory alone does not
  explain the failure (`episode-data-notes.md:55-56`).
- **No tool result body.** The result contributes `result_bytes` and its error text only.

Every stored text field passes the redaction chain of section 6.3 before the write, and
`redaction_version` records which chain ran. An unapproved pair never reaches a dataset.

A pair row is not kept without a limit. It lives 180 days after the last dataset that used it, and
an unused pair lives 180 days after its creation (section 2.6). The row holds the corrected
arguments in full, which is the reason for the limit.

---

## 5. Lesson to skill

### 5.1 Table 4 — `intern_lessons`

```sql
CREATE TABLE IF NOT EXISTS intern_lessons (
  lesson_id TEXT NOT NULL PRIMARY KEY,
  episode_id TEXT,
  pair_id TEXT,
  group_name TEXT NOT NULL,
  rule_text TEXT NOT NULL,
  shape TEXT NOT NULL,
  expected_call_count INTEGER,
  source_attempt TEXT,
  evidence_ref TEXT,
  skill_slug TEXT,
  state TEXT NOT NULL,
  applied_at INTEGER,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_intern_lessons_state
  ON intern_lessons (state, group_name);
```

`group_name` carries the five groups of the ledger: tool choice, writing a `Bash` command, writing
and editing files, finishing a task, and the senior-only group
(`episode-data-notes.md:111-113`). `state` holds `'proposed'`, `'approved'`, `'applied'` or
`'rejected'`. `source_attempt` carries the bracketed attempt label that every ledger rule already
names, for example `[V2 fix]`. `evidence_ref` points at the episode and the tool call that produced
the rule.

### 5.2 What is reused

| Step | Existing component |
| --- | --- |
| Build the candidate `SKILL.md` and judge it | `SkillEnhancerService`, prompt construction at `libs/backend/skill-synthesis/src/lib/skill-enhancer.service.ts:1043`, `:1053`, candidate cleaning at `:1101`, target read at `:928-939`, apply at `:530`, staleness check at `:579`. |
| Validate the frontmatter before any write | The gate at `skill-enhancer.service.ts:485`, which logs "[skill-enhancer] candidate missing valid frontmatter; skip write" and returns `skipReason: 'invalid-candidate'` (`:493`). |
| Hold the authoring rules the candidate must satisfy | `bestPracticeGuidance` at `skill-enhancer.service.ts:1152-1157`, which states that all trigger information belongs in the frontmatter description and that the body is imperative procedural guidance only, generalized, with no workspace-specific paths. |
| Write the file | `SkillFileWriterPort` at `libs/backend/skill-synthesis/src/lib/skill-file-writer.port.ts:52`, with `writeEnhancedSkillFile` at `:54` and `revertSkillFile` at `:56`, bound at `libs/backend/cli-engine/src/lib/thoth/register-thoth-libraries.ts:143`. |
| Resolve the skills root | `resolveSkillsRoot` at `libs/backend/skill-synthesis/src/lib/skills-root.ts:16`, which returns `~/.ptah/skills` unless `skillSynthesis.skillsRoot` overrides it (`:6-7`, `:19`). |
| Mirror the file as `SKILL.md` | `libs/backend/user-layer-composition/src/lib/user-layer/user-layer-mirror.service.ts:1364`, which picks `'SKILL.md'` for a skill kind. |

### 5.3 What must be new

1. **`LessonCollector`** in `libs/backend/intern-episodes`. It groups approved lessons by
   `group_name`, orders them, and hands `SkillEnhancerService` a structured observation set for
   one skill slug. It never writes a file itself.
2. **The rule-shape check.** This is the finding the design must honor. A prohibition-shaped rule
   suppressed a required gate run, and restating it as a positive obligation with an expected call
   count fixed it in one round (`episode-data-notes.md:117-123`). The collector therefore refuses
   to emit a lesson whose `shape` is `'prohibition'` when the lesson covers a mandatory step. It
   requires `shape = 'positive-obligation'` and a non-null `expected_call_count` for any rule about
   a required action, and it renders the rule as an obligation with the count, for example "Run the
   verification command at least one time." The measured effect of a rules block supports the
   investment: adding the rules block moved avoidable `Bash` from 6 of 6 to 0 of 1 and corruption
   from 1 to 0 in one round (`episode-data-notes.md:68-73`).
3. **The provenance split, with a deterministic scrub.** The lesson row keeps the wording, the
   source attempt and the evidence. Only the generalized rule text reaches `SKILL.md`, because the
   authoring rules require a generalized body with no workspace-specific paths or one-off details
   (`skill-enhancer.service.ts:1155`). The evidence stays in SQLite, where a senior can follow it
   back to the exact failing call. That authoring rule is prompt guidance only
   (`skill-enhancer.service.ts:1152-1157`), so a model is free to ignore it and a judge score does
   not check it. The collector therefore runs the same deterministic identity scrubber as the
   export (section 6.3, step 1) over the rule text before it hands it to the enhancer, and it
   refuses a rule that still contains an absolute path, a home directory, a user name, a worktree
   name or a task id. A refused rule is reported to the senior rather than silently rewritten,
   because a rule that only makes sense with a path in it is a rule that was not generalized.
4. **The approval gate.** A lesson reaches `state = 'approved'` only through the senior surface.
   An automatically proposed lesson never writes a skill file.

---

## 6. Dataset export

### 6.1 The Stage A format

One conversation per line, in JSONL. Each line is one JSON object with a `messages` array and a
`tools` array, in the OpenAI and Qwen tool-calling shape that the Studio server already serves,
since the server is OpenAI-compatible and `llama-server` runs with `--jinja` (`context.md:20-22`).

```json
{
  "messages": [
    { "role": "user", "content": "<task text, redacted and trimmed>" },
    { "role": "assistant", "tool_calls": [
      { "id": "call_1", "type": "function",
        "function": { "name": "ptah_read_symbol",
                      "arguments": "{\"file\":\"...\",\"name\":\"...\"}" } }
    ] },
    { "role": "tool", "tool_call_id": "call_1",
      "content": "<truncated, redacted tool result>" },
    { "role": "assistant", "content": "<grounded answer that cites the result>" }
  ],
  "tools": [
    { "type": "function",
      "function": { "name": "ptah_read_symbol", "description": "...",
                    "parameters": { "type": "object", "properties": { } } } }
  ]
}
```

**Every field above has one named source.** This is the part an earlier draft left unstated.

| Field in the line | Source | Reference |
| --- | --- | --- |
| `messages[0].content`, the user request | `intern_episodes.body_blob`, the `taskText` field, which came from `AgentProcessInfo.originalTask` | section 3.1, `agent-process.types.ts:417` |
| `tool_calls[].function.name` | `intern_episode_tool_calls.tool_name` | section 2.4 |
| `tool_calls[].function.arguments` | `EpisodeCallPayload.argumentsJson` in the payload file | section 3.9 |
| `tool_calls[].id` | `intern_episode_tool_calls.tool_call_id` | section 2.4 |
| the `tool` message content | `EpisodeCallPayload.resultText`, already redacted and capped at write | section 3.9 |
| the final assistant answer | `EpisodeCallPayload.groundedAnswer` | section 3.9 |
| `tools[]` | the published MCP tool schemas | below |

The exporter reads nothing else. It never reads a vendor transcript, it never reads
`PersistedAgentOutput`, and it never reads a file from a workspace. An episode whose payload file is
missing is skipped and counted, which is the honest outcome for an episode captured before the
payload writer existed.

The `tools` array is generated from the published MCP tool schemas rather than hand-written, so
the dataset teaches the real argument shapes. Those schemas are built at
`libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-core/tool-description.builder.ts:815`,
`:976`, `:1003`, `:1059` and `:1218`. A dataset row records the schema digest it was built
against, so a later schema change is visible as a stale dataset rather than as a silent drift.

A correction pair renders as two rows at most. The `good` side renders as the conversation above.
The `bad` side is never rendered as an assistant message, because training on a malformed payload
teaches the malformed payload. The `bad` side contributes its lesson text to the system prompt
pool and its failure class to the sampling strategy, and nothing else.

### 6.2 Tables 5 to 7 — the dataset, its membership and the pinned holdout

```sql
CREATE TABLE IF NOT EXISTS training_datasets (
  dataset_id TEXT NOT NULL PRIMARY KEY,
  role_id TEXT NOT NULL,
  export_root TEXT NOT NULL,
  staged_root TEXT,
  train_path TEXT NOT NULL,
  eval_path TEXT NOT NULL,
  manifest_path TEXT NOT NULL,
  train_rows INTEGER NOT NULL,
  eval_rows INTEGER NOT NULL,
  dropped_rows INTEGER NOT NULL DEFAULT 0,
  drop_reasons TEXT NOT NULL DEFAULT '{}',
  max_result_chars INTEGER NOT NULL,
  sequence_budget_tokens INTEGER NOT NULL,
  bash_share_before REAL,
  bash_share_after REAL,
  split_policy TEXT NOT NULL,
  source_filter TEXT NOT NULL DEFAULT '{}',
  redaction_version INTEGER NOT NULL,
  scrubber_version INTEGER NOT NULL,
  tool_schema_digest TEXT,
  digest TEXT NOT NULL,
  digest_covers TEXT NOT NULL,
  created_at INTEGER NOT NULL
);

-- Which episode is in which dataset, and on which side of the split.
-- Replaces a single column on the episode, which could record one dataset only
-- and therefore lost the first membership when a second export ran.
CREATE TABLE IF NOT EXISTS dataset_episodes (
  dataset_id TEXT NOT NULL,
  episode_id TEXT NOT NULL,
  split TEXT NOT NULL,
  rows_emitted INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (dataset_id, episode_id)
);
CREATE INDEX IF NOT EXISTS idx_dataset_episodes_episode
  ON dataset_episodes (episode_id);

-- The pinned holdout. Written once per role, read by every export.
CREATE TABLE IF NOT EXISTS holdout_tasks (
  role_id TEXT NOT NULL,
  task_id TEXT NOT NULL,
  pinned_at INTEGER NOT NULL,
  pinned_by TEXT,
  reason TEXT,
  PRIMARY KEY (role_id, task_id)
);
```

`digest_covers` records what the digest hashed, which is `train.jsonl`, `eval.jsonl` and
`manifest.json` together, in that order, as one rolling hash. A digest over the training file alone
would let a changed manifest or a changed evaluation file pass unnoticed.

`dataset_episodes` answers two questions that the design previously could not. Which episodes
trained a given adapter, which is `SELECT episode_id ... WHERE dataset_id = ? AND split = 'train'`.
And which tasks trained it, which is the same query joined to `intern_episodes.task_id`. The
condition in section 8.4 needs the second one.

### 6.3 Redaction and identity scrubbing

The existing helpers are necessary and not sufficient. `redactLaneStderr` matches a quoted key whose
name looks secret (`QUOTED_PAIR` at `lane-stderr-redaction.ts:35-36` with `SECRET_KEY_WORD` at
`:39`), an inline `Bearer` credential or a `key=value` secret field (`INLINE_SECRET` at `:52-53`),
and the lane's own MCP token when one is passed (`:80-87`). `redactSecrets` replaces exact literal
occurrences of a supplied list and nothing else (`sdk-error-summary.ts:27-47`). Neither one knows a
secret by its shape. A bare `sk-unsloth-…` on its own line, a `ghp_…` token, a PEM block or a
`postgres://user:password@host` URL passes both untouched, and no helper touches a file path, a
home directory or a user name. A dataset is not a log line, so the chain needs two more stages.

Every text field passes the four stages in this order, and both versions are recorded on the
dataset row.

1. **Identity scrub, deterministic.** A new pure function in `training-export` replaces, in this
   order: the home directory with `~`, every absolute path under the workspace roots with a
   workspace-relative path, every remaining absolute path with `<path>`, the OS user name with
   `<user>`, each worktree directory name with `<worktree>`, each task id with `<task>`, and each
   host name and local IP address with `<host>`. The replacements are a table, not a model call,
   and the function is the same one section 5.3 runs over a lesson. Its version is
   `scrubber_version`.
2. **Literal secret replacement.** `redactSecrets(text, secrets)`
   (`sdk-error-summary.ts:34`) with every literal value the host can enumerate: the Studio
   full-access key, every provider key currently in secret storage, the lane MCP token of the
   episode, and the gateway tokens. This is the stage that catches a key whose shape is unknown,
   and it is exact, so punctuation inside a key cannot evade it (`:30-32`).
3. **Shape-based secret removal.** A new matcher for known prefixes and shapes:
   `sk-`, `sk-ant-`, `sk-unsloth-`, `ghp_`, `gho_`, `github_pat_`, `xoxb-`, `xoxp-`, `AKIA`,
   `AIza`, a PEM `-----BEGIN ... PRIVATE KEY-----` block, a JSON Web Token, and a URL with inline
   credentials. Plus a high-entropy check: a token of 32 characters or more, from the base64 or hex
   alphabet, whose Shannon entropy per character is above 3.5 bits, is replaced.
4. **Existing field redactors.** `redactLaneStderr`
   (`lane-stderr-redaction.ts:80`) and `redactProviderEnvAssignments`
   (`libs/shared/src/lib/providers/redact-resolved-env.ts:171`, with `redactResolvedEnv` at `:106`,
   `redactProviderEnvEntry` at `:140` and `redactEnvValues` at `:202`). These stay last because
   they are the narrowest.

**Two ordering rules are load bearing.**

- Redaction runs before truncation, at write time in section 3.9 and again at export. A cut that
  splits `sk-unsloth-abc…` into `sk-unsloth-ab` defeats stage 2, because a literal replacer cannot
  find half a value.
- Stage 1 runs before stage 3. A path can contain a high-entropy segment, and replacing the path
  first avoids a misleading `[REDACTED]` inside what was only a directory name.

**The verification gate is independent of the chain.** A gate that re-ran the same patterns would
only prove that the patterns are idempotent. The export test instead runs a separate scanner, with
its own pattern list and its own corpus of planted values, over the produced files, and it fails the
build on any hit. The planted corpus includes one value of each shape in stage 3, one absolute path,
one home directory and one user name. A row that the chain cannot clean at export time increments
`dropped_rows` and its reason joins `drop_reasons`, counted by class and never by content.

### 6.4 Truncation

The measured sizes decide the cap. Tool results are 563 characters at p50, 5,765 at p90, 199,658
at p99 and 671,386 at the maximum (`context.md:70-72`). Redaction and truncation are mandatory.

`max_result_chars` is a parameter of the export, because the cap must fit the training sequence
budget and not the other way round. A 1,024-token GGUF LoRA pilot is feasible on this hardware,
and a 4,096-token run is a poor bet while Ptah stays busy (`context.md:53-55`).

| Sequence budget | `max_result_chars` | Effect |
| --- | --- | --- |
| 1,024 tokens (the first run) | 2,000 | Keeps p50 whole and truncates above roughly p70. |
| 2,048 tokens (second rung) | 4,000 | Keeps roughly p85 whole. |
| 4,096 tokens (third rung) | 8,000 | Keeps p90 whole. |

**The ladder, decision 3 of the decisions of record.** Every first real run uses 1,024 tokens. A
step to 2,048 and then to 4,096 is allowed only after a stable measured run at the previous rung.
"Stable" is three recorded facts on that run, not an impression: peak host memory, peak swap use
and the mean optimizer step time, each written into `local_training_runs.params` beside the
sequence length. A run that swapped, that was stopped by the wall-clock ceiling, or that failed
does not unlock the next rung. A skipped rung is refused, so a 1,024 run never unlocks 4,096.

A truncated result keeps a head and a tail with an explicit marker between them, because the tail
of a command result often holds the exit status that the grounded answer must cite. A conversation
whose rendered length still exceeds the budget after truncation is dropped and counted. No
conversation is silently shortened to fit.

Truncation always runs after the redaction chain of section 6.3, both at capture time and at export
time. The capture cap of 32,000 characters bounds the file on disk, and the export cap narrows the
same text for one sequence budget. Two caps are needed because a capture serves several exports and
because a result must never reach the disk in full.

### 6.5 De-duplication

Two levels.

1. Episode level. An episode enters a dataset only when `capture_integrity` is `'ok'`
   (section 3.6), `purpose` is `'production'` and `payload_blob` names a file that exists. The
   `purpose` test is what keeps an evaluation replay out of the next training set.
2. Conversation level. The exporter hashes `(tool_name, normalized arguments, normalized result
   head)` and keeps at most three conversations per identical hash. The arguments and the result
   head both come from the payload file of section 3.9, and normalization is the identity scrubber
   of section 6.3 stage 1 plus whitespace collapsing, so the hash is computed over text that is
   already path-free. The limit of three is a parameter, not a constant, and it exists because the
   transcript audit found 3,419 unique matched pairs from 5,062 `tool_use` blocks
   (`context.md:69-70`), which is a repetition rate near 33 percent.

### 6.6 Down-sampling `Bash`

`Bash` is 61.3 percent of calls (`context.md:70`). An unsampled dataset would teach the model to
reach for `Bash` first, which is the exact behavior the ledger scored as avoidable
(`episode-data-notes.md:58-59`, and 6 of 6 avoidable calls in attempt V1 at `:70`).

The target share is at most 30 percent of exported conversations. The sampler is stratified and
seeded, so an export is reproducible:

- Keep every `Bash` conversation whose call has `validity = 'decode-failure'` or
  `'schema-misuse'`. These are the teaching rows.
- Keep every `Bash` conversation that has a `(bad, good)` pair whose `good_tool` is a Ptah tool.
  These teach the substitution directly.
- Stratify the remaining `Bash` conversations by command head, keep at most two per stratum, and
  sample the remainder with a fixed seed until the share reaches the target.
- Record `bash_share_before` and `bash_share_after` on the dataset row, so the effect is auditable.

### 6.7 Splits

The split is by task and by session, never by row. Whole `task_id` values and whole
`cli_session_id` values go to one side only. A resumed session can span several episodes of the
same task (`episode-data-notes.md:74-77`), so a row-level split would leak a near-identical
conversation across the boundary and would make the eval loss meaningless.

**The holdout is pinned once per role, not chosen per export.** An export that re-splits would put a
task on the held-out side today and on the training side next month, and every earlier evaluation
would quietly become invalid. `holdout_tasks` is therefore written once, by a senior action, and
every export reads it:

- A task id in `holdout_tasks` for the role is always on the held-out side.
- Every other task is on the training side.
- The target is 20 percent of episodes held out. When the pinned set drifts below that share, the
  export reports the shortfall and the senior pins more tasks. The export does not pin them itself.
- A task may never be unpinned while any `adapter_evaluations` row refers to a suite that contains
  it.

`dataset_episodes` records the resulting membership per episode, so the overlap check in section 8.4
compares two stored sets rather than a stored set against a recomputed one.

### 6.8 Where the file is written

`~/.ptah/datasets/<role_id>/<dataset_id>/train.jsonl` and `eval.jsonl`, with a `manifest.json`
beside them. The root follows the same user-state convention that `resolveSkillsRoot` uses for
skills (`libs/backend/skill-synthesis/src/lib/skills-root.ts:16-19`), and it is overridable by one
setting in the same way.

The export root is created with mode `0700` and each file with mode `0600`. This is not a defense
against the intern, which runs as the same operating-system user and can therefore read any file
that user can read. It is a defense against another account on the machine, and it makes a
permissions change visible. Section 7.6 explains why a training job never reads this directory
directly.

It is not in the repository, for three reasons. Transcript-derived content is never copied into
the repository (`episode-data-notes.md:100-101`). A single export reaches hundreds of megabytes,
since the local transcript corpus alone is 108.39 MB (`context.md:68-69`). And a dataset is
machine state for one machine, like the SQLite database and the skills root, not a reviewable
artifact.

---

## 7. Studio integration through the MCP control plane

This is the security core of the document.

### 7.1 The decision in one line

Unsloth Studio is never installed as a gateway MCP server. A dedicated senior-only broker service
holds the full-access key, exposes a closed allowlist of nine Studio management tools to the host
session only, and requires a bound single-use approval for a training start, a model export and a
model load or unload. Ptah never hands the key to the intern. Section 7.9 states the one exposure
that remains, which is operating-system access rather than protocol access, and it needs a decision
from the user.

### 7.2 Why not the gateway

The gateway looks like the natural home and it is the wrong one. `McpGateway.permittedRoot(scope)`
at `libs/backend/cli-agent-runtime/src/lib/mcp-directory/gateway/mcp-gateway.service.ts:419` is the
single choke point, called first by `listTools` at `:245` and by `callTool` at `:267` and `:344`,
and it returns null for a scope without a workspace root (`:420-422`). It delegates the caller
question to `isGatewayCallerPermitted`
(`libs/backend/platform-core/src/interfaces/mcp-gateway-caller-policy.ts:52`), whose matrix at
`:9-16` grants gateway tools to an `agent` caller, which is a CLI lane, whenever that caller is
`privileged` (`:52-58`).

A lane spawned in `yolo` is privileged. Installing Studio as a gateway server would therefore
expose `start_training`, `load_model` and `unload_model` to any privileged lane on this machine,
including the intern lane. The gate is correct for the user's own MCP servers. It is not a
senior-only gate.

The two existing layers still carry their part of the work.

- `libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-core/mcp-caller-policy.ts` classifies
  every tool name. Classes are at `:25-36`, and any name that is not a host tool name is class
  `gateway` (`:8-11`). An unlisted host name defaults to class `agent-control`, so a new tool stays
  denied to read-only callers until it is listed (`:4-6`).
- `McpCallerCapability = 'read-only' | 'lane-report' | 'privileged'` at
  `libs/backend/platform-core/src/interfaces/mcp-caller-credentials.interface.ts:15`, and
  `McpCallerBinding` at `:42`, bind identity and capability to one token with no raw secret
  (`:30-31`).

The broker adds a third layer above both. It is not an MCP tool at all.

### 7.3 Shape of the broker

`libs/backend/studio-broker` exposes RPC methods on the host, not MCP tools. A CLI lane has no RPC
channel. It reaches the host only through the MCP HTTP dispatcher
(`protocol-dispatcher.ts:1378` and the tool cases that follow, with the lane-tool name allowlist at
`:728-730`). A lane therefore cannot call a broker method by construction, and no policy table has
to be trusted to keep it out.

The broker opens its own upstream MCP client to `http://127.0.0.1:8888/mcp/`. It does not reuse
the installed-server inventory of
`libs/backend/cli-agent-runtime/src/lib/mcp-directory/mcp-install.service.ts:191`, because an entry
there is reachable through the gateway, which is the exposure this design refuses. Studio appears
in no `.mcp.json`, in no `.vscode/mcp.json` and in no harness config row.

New RPC methods live in
`libs/backend/rpc-handlers/src/lib/handlers/studio-broker-rpc.handlers.ts`. Registering them is not
one edit, and naming the whole path matters because the headless hosts call the same registration
function. The mechanism is a capability plus a manifest entry, and both are derived rather than
hand-maintained (`libs/backend/rpc-handlers/src/lib/host-profile/capabilities.ts:1-13`).

| Step | File | What is added |
| --- | --- | --- |
| 1 | `host-profile/capabilities.ts`, the `RPC_CAPABILITIES` array at `:18` | One capability, `studioBroker`. `false` is the default for every profile that omits the key (`:10-12`). |
| 2 | `host-profile/manifest.ts`, the `RPC_HANDLER_MANIFEST` array | One entry that claims every `studio:` method and declares `requires: ['studioBroker']`. The manifest is the single source of "who owns which RPC methods" (`:1-3`). |
| 3 | `libs/shared/src/lib/types/rpc.types.ts` | The typed contract and the method names. |
| 4 | `ALLOWED_METHOD_PREFIXES` in `vscode-core` | The `studio:` prefix. `rpc-allowlist.spec.ts:96-114` fails any method whose prefix is missing and prints "Missing prefixes detected" (`:7-14`). |
| 5 | `libs/backend/cli-engine/src/lib/rpc/expected-absent.ts` | The `studio:` methods, because the CLI profile does not have the capability. |
| 6 | `apps/ptah-electron/src/di/phase-4-handlers.ts` and `expected-resolvable.ts` | The broker services, so `container.smoke.spec.ts` keeps passing. |

Steps 1, 2 and 5 together are what keeps the headless hosts working. `registerSharedRpcHandlers` is
called by the benchmark container at `libs/backend/cli-engine/src/lib/container.ts:1069`, and the
broker services resolve tokens that only the Electron composition root binds. Without the capability
and the `expected-absent.ts` entry, the CLI would either fail to boot or report a method it cannot
serve. `manifest.spec.ts` asserts that the manifest stays disjoint and total against
`RPC_METHOD_NAMES` (`manifest.ts:14-21`), so a missing entry fails a test rather than a user.

The same six steps apply to the episode and local-role RPC methods of the other phases. Each one
gets its own capability, `internEpisodes` and `localModelRoles`, for the same reason.

### 7.4 Where the full-access key lives

The key is stored through `IAuthSecretsService.setProviderKey`
(`libs/backend/vscode-core/src/services/auth-secrets.service.ts:96`, read at `:82`,
implementations at `:269` and `:285`) with the connector slot id `studio.unsloth-local`.

The dot is mandatory and it is not cosmetic. `libs/backend/platform-core/src/provider-key-slots.ts:17-18`
states that a connector data slot must use a dotted `<family>.<id>` slot id, and `isSdkAuthSecretKey`
at `:56-59` classifies a dot-free, provider-shaped slot id as SDK authentication. A write to such a
slot ends live chat sessions, which `auth-secrets.service.ts:88-92` spells out. A training key
write must never end the user's chat sessions. The new prefix `studio.` is added to
`NON_AUTH_PROVIDER_KEY_SLOT_PREFIXES` (`provider-key-slots.ts:33-38`), beside `mcp.oauth.` and
`ptahCli.`, so the convention keeps one source.

The key is never in `provider.custom.entries`. That settings key holds the custom provider array
(`libs/backend/settings-core/src/repositories/custom-provider-store.ts:52`) and
`libs/shared/src/lib/providers/provider-registry.ts:375-381` states plainly that the file is
non-secret metadata only and that the API key lives exclusively in
`AuthSecretsService.setProviderKey`.

**At rest the protection is conditional, and on this machine it may be absent.** The Electron host
binds `ElectronSecretStorage` (`libs/backend/platform-electron/src/registration.ts:179-184`), which
writes `secrets.json` under the Electron user-data path
(`libs/backend/platform-electron/src/implementations/electron-secret-storage.ts:93`). When
`safeStorage` reports no encryption, a value is stored behind the marker `plain:` (`:30`) and read
back verbatim (`:104-106`). `getStorageBackend()` names the real situation (`:46-70`): `protected`
for macOS and Windows, `protected` for Linux with `gnome_libsecret` or KWallet, and `basic_text`
when Linux offers only the basic text backend, which is not encryption at all.
`getValueProtection(key)` reports the same thing per value (`:72-81`).

This machine is Linux (`context.md:18`), so `basic_text` is a real possibility and the design must
not assume otherwise. **The user chose option A of section 7.9: a system keyring is required.** The
broker therefore has a start gate with one passing state:

- At startup the broker calls `getStorageBackend()`. It starts only when the answer is `protected`.
  Every other answer refuses the start, refuses to store a key, and reports
  `secret-storage-unprotected` to the renderer with the backend name.
- `basic_text` and `unavailable` are refused because the value would be stored in clear text behind
  the `plain:` marker.
- **`unknown` is refused as well.** An earlier draft started read-only on `unknown`. Decision 1
  removes that allowance, because `unknown` is what the implementation returns when the probe
  throws (`:66-69`), which is a state the host cannot distinguish from an unprotected one. A state
  that cannot be distinguished from an unsafe state is treated as unsafe.
- A stored key whose `getValueProtection` is `plaintext` is treated as compromised. The broker
  refuses it and asks for a new one.
- Training stays disabled while the gate refuses. The renderer shows the Studio controls in a
  disabled state with the refusal message, rather than hiding them, so the user can see that a
  feature exists and what unlocks it.

**The setup step, as the user reads it.** The renderer shows this text, and the same text is the
refusal message of every gated action:

> Local training is off. Ptah will not store the Unsloth Studio management key on this machine,
> because secret storage reports the backend `basic_text`, which is not encryption.
>
> To turn it on:
>
> 1. Install a system keyring. On this machine that is `gnome-keyring` or KWallet.
> 2. Unlock it in your desktop session. A locked keyring reads as unprotected.
> 3. Restart Ptah, then open Settings, Background models, Intern, Studio access.
> 4. Enter the management key. Episode capture, export and the intern itself keep working the
>    whole time. Only training, model loading and model export wait for this step.

The message names the observed backend, the fix and the scope of what is blocked. It never prints
the key, a path inside the user-data directory, or upstream text.

Section 7.9 states the residual risk that remains even with a keyring.

### 7.5 The Studio tool allowlist

The control plane publishes 23 management tools (`context.md:34-37`). The broker exposes nine and
refuses the rest. An unlisted tool is refused, which mirrors the deny-by-default stance of
`mcp-caller-policy.ts:4-6`.

| Studio tool | Broker | Approval | Reason |
| --- | --- | --- | --- |
| `studio_status` | expose | none | Read-only health. The renderer needs it to show whether the server runs. |
| `list_models` | expose | none | Read-only. Needed to resolve a role model reference. |
| `list_training_runs` | expose | none | Read-only job list. |
| `datasets` | expose, read paths only | none | Read-only listing. A write through this tool is refused. |
| `start_training` | expose | explicit user approval, one job at a time | The only way to spend hours of GPU time. |
| `cancel` | expose | none | Stopping is always allowed. A refusal to stop is a worse failure. |
| `export_model` | expose | explicit user approval | Writes a GGUF adapter to disk. |
| `load_model` | expose | explicit user approval and a GPU lease | Takes the device. |
| `unload_model` | expose | explicit user approval and a GPU lease | Releases the device and ends inference for every local role. |
| `chat` | refuse | — | Inference must go through the role provider path and its budgets. A second path would bypass every budget and every episode capture. |
| `embed` | refuse | — | Same reason as `chat`. No consumer in this design. |
| `run_recipe` | refuse | — | Builds a synthetic dataset outside the export pipeline, with no redaction record and no split policy. |
| `plan_load` | refuse | — | No consumer. The GPU lease owns load planning. |
| `system_one` | refuse | — | An unbounded host operation behind a management key. |
| every other tool | refuse | — | Deny by default. |

**An exposed name is not an open parameter set.** Exposing `start_training` with free parameters
would let one call set a base model the design never evaluated, an output directory anywhere on the
disk, a hub-push flag that sends the adapter off the machine, or `trust_remote_code`. The phrase
"read paths only" for `datasets` is likewise not a mechanism. The broker therefore holds one Zod
schema per exposed tool, each one `.strict()` so an unknown key is refused rather than forwarded,
and it builds the upstream payload from the parsed value only. The caller never hands through a
raw object. Each schema is a closed set:

| Tool | Accepted parameters | Fixed by the broker |
| --- | --- | --- |
| `studio_status`, `list_models`, `list_training_runs` | none | — |
| `datasets` | `action: 'list'` only | every write action is refused before any call |
| `start_training` | `dataset_id`, `sequence_length` in `{1024, 2048, 4096}` and only the rung the ladder of section 6.4 has unlocked, `epochs` at most 3, `approval_id` | base model from the role descriptor, output directory inside the broker-owned adapter root, `push_to_hub: false`, `trust_remote_code: false`, `report_to: 'none'` |
| `cancel` | `studio_job_id` that exists in `local_training_runs` | — |
| `export_model` | `training_run_id` that exists, `approval_id` | the output path, which is always the broker-owned adapter root, and a refusal for any path argument the caller supplies |
| `load_model`, `unload_model` | `adapter_id` or none, `approval_id` | the model reference from the role descriptor |

An unknown tool name, an unknown key, a value outside its set or a missing `approval_id` is refused
before the upstream client opens a connection. The refusal names the field, in the same style as the
MCP boundary refusals (`protocol-dispatcher.ts:1400`, `:1406`).

### 7.6 Approval, budgets and allowed datasets

**Approval is a bound, single-use token, not a flag.** A host RPC method cannot tell a human click
from any other renderer-originated call, so "an explicit approval action in the renderer" is not by
itself a control. Recording `approved_by` and `approved_at` after the fact proves nothing either. The
mechanism is an approval ticket:

1. The renderer asks the host to prepare an action. The host computes
   `payload_hash = sha256(tool_name + canonical_json(resolved_parameters) + dataset_digest)` over
   the parameters it resolved itself, not over the parameters the caller sent.
2. The host shows a confirmation dialog from the main process, through the existing
   `IUserInteraction` port that the Electron host already binds
   (`libs/backend/platform-electron/src/registration.ts:195-200`). A main-process dialog is used
   rather than a renderer one so that a compromised renderer cannot draw its own confirmation.
3. On confirmation the host mints `approval_id`, a random identifier bound to `payload_hash`, with a
   time to live of 5 minutes and a single-use flag, held in memory only.
4. `studio:startTraining`, `studio:exportModel`, `studio:loadModel` and `studio:unloadModel` each
   recompute `payload_hash` from their own resolved parameters and refuse unless it equals the hash
   the ticket carries. The ticket is consumed on first use, whatever the outcome.
5. A replayed `approval_id`, an expired one, or one whose hash does not match is refused with
   `approval-invalid`, and the refusal is recorded.

This closes three gaps at once. A start cannot be replayed, the parameters cannot change between
approval and execution, and an approval for one dataset cannot authorize another.

- One training job at a time per machine. A second `start_training` is refused with
  `training-already-running`.
- A wall-clock ceiling per job, default six hours, set by the user. The estimate for a 4,096-token
  run is 375 optimizer steps per epoch at 40 to 160 seconds per update, which is roughly 4 to 17
  hours (`context.md:53-55`), so a ceiling below the upper estimate is a deliberate stop and the
  refusal text says so.
- A sequence length the ladder has unlocked. The broker refuses a rung whose previous rung has no
  stable recorded run, with `sequence-rung-locked`, and the refusal names the rung that must run
  first (decision 3 and section 6.4).
- A dataset allowlist with a staged copy. `start_training` accepts a `dataset_id` that exists in
  `training_datasets`. It never accepts a free-form path. Checking the digest and then handing
  Studio the original path is a time-of-check to time-of-use gap: Studio reads the file minutes or
  hours later, and the export root is in the user's home directory, where any process of the same
  operating-system user can rewrite it. The broker therefore copies the dataset into a
  broker-owned staging directory that only the broker writes, computes the digest after the copy,
  records the staging path as `staged_root`, and passes that path to Studio. The digest covers
  `train.jsonl`, `eval.jsonl` and `manifest.json` together (`digest_covers`). A staged copy is
  deleted when its training run reaches a terminal state.
- An explicit timeout on every upstream call, and a retry only for the read-only tools, with
  backoff. `start_training`, `load_model`, `unload_model` and `export_model` are never retried
  automatically, because none of them is idempotent.
- Every broker call and its outcome is recorded in `local_training_runs` with the consumed
  `approval_id`, so a job can always be traced to the dialog that authorized it. The recorded
  outcome is a fixed code, never upstream text. Raw upstream error text can contain the key or a
  path, and it would travel from the row to the renderer. The broker maps every failure to one of
  `upstream-refused`, `upstream-unreachable`, `upstream-timeout`, `dataset-missing`,
  `budget-exceeded`, `approval-invalid` or `internal-error`, and it passes any text it must keep
  through `redactSecrets(text, [the key, every provider key])`
  (`sdk-error-summary.ts:34`) before storing a bounded 200-character excerpt.

### 7.7 The grace-period flag

`MCP_LEGACY_UNTOKENED_READ_ONLY = true` at `mcp-caller-policy.ts:23` accepts a POST with no token
as read-only for one release, and the header states that the next release sets it to false and that
missing tokens then fail closed (`:13-14`).

The flag does not reach the broker. The broker publishes no MCP tool, and a read-only caller is
denied both the `gateway` and the `agent-control` classes (`isToolPermitted` at `:203-213`). This
design also adds no MCP-reachable read tool and no episode read RPC that an untokened caller could
reach, so the earlier claim that the flag exposes episode metadata was wrong and is withdrawn.

The flag still matters for one reason: it is the difference between "a token identifies every
caller" and "an untokened POST is accepted". Every control in section 7.8 that depends on the caller
binding, including the correction-tool refusal of section 4.3, assumes the first. State plainly: the
flag must be `false` before the broker is trusted. The broker phase in section 11 declares that as
its entry condition, and it is the only phase with a precondition outside its own scope.

### 7.8 Threat model

The asset is the full-access key `sk-unsloth-...`. A holder of that key can load and unload models,
start training jobs and export models on this machine.

| Threat | Control | Evidence |
| --- | --- | --- |
| The intern lane calls a training tool. | Broker operations are host RPC methods. A lane has no RPC channel and reaches the host only through the MCP dispatcher. | `protocol-dispatcher.ts:1378`, lane-tool allowlist `:728-730` |
| The intern lane reaches Studio through the gateway. | Studio is in no server inventory, so `permittedRoot` has nothing to return for it. | `mcp-gateway.service.ts:419-423`, `mcp-install.service.ts:482-489` |
| A privileged lane lists the broker as a tool. | The broker publishes no tool name. An unlisted host name is class `agent-control`, and a non-host name is class `gateway`, so neither path reaches a method that does not exist as a tool. | `mcp-caller-policy.ts:4-11` |
| The intern lane writes its own correction pair. | The handler refuses an `agent` caller, the tool name is in the lane credential `disallowedTools`, and a self-target is refused. | section 4.3, `mcp-caller-policy.ts:203-213`, `lane-mcp-credentials.ts:70`, `:91-96` |
| The key leaks into a lane environment. | A lane receives the inference-only key and the proxy placeholder, never the management key. | `CUSTOM_PROXY_TOKEN_PLACEHOLDER` at `libs/backend/auth-providers/src/lib/providers/custom/custom-provider.types.ts:25`, proxy isolation rules at `libs/backend/auth-providers/src/lib/auth/strategies/api-key.strategy.ts:72`, `:272`, `:301` |
| The key leaks into a lane transcript. | Every captured lane line passes `redactLaneStderr`, which scrubs the lane MCP token and keyed secret fields. | `lane-stderr-redaction.ts:80`, `:35-53` |
| The key leaks through a broker error. | `redactLaneStderr` is the wrong tool here: it takes one literal MCP token and matches keyed fields only. The broker stores a fixed failure code and passes any kept excerpt through `redactSecrets(text, [the key, every provider key])`. | section 7.6, `sdk-error-summary.ts:27-47` |
| An approved training start is replayed with other parameters. | A single-use approval ticket bound to a hash of the tool, the resolved parameters and the dataset digest, with a 5 minute time to live. | section 7.6 |
| The dataset is swapped between the digest check and the training read. | The broker stages an immutable copy it owns and hashes after the copy. | section 7.6 |
| An exposed tool is driven outside its intended use. | One `.strict()` Zod schema per tool, with the base model, the output directory and the hub-push and remote-code flags fixed by the broker. | section 7.5 |
| The key leaks through the settings file. | The key is in secret storage with a dotted connector slot id. The settings file holds non-secret metadata only. | `provider-registry.ts:375-381`, `provider-key-slots.ts:17-18` |
| A key write ends the user's chat sessions. | The dotted slot id keeps `isSdkAuthSecretKey` false. | `provider-key-slots.ts:56-59`, `auth-secrets.service.ts:88-92` |
| A training job starts without a human. | `start_training` requires an explicit approval action in the renderer, recorded with the job. | this design |
| A training job runs on an unknown dataset. | The dataset allowlist and digest check. | this design |
| An untokened local caller is treated as a caller at all. | The grace-period flag must be false before the broker ships, because every caller-binding control assumes a token. | `mcp-caller-policy.ts:13-14`, `:23` |
| The intern reads the key from the secret file. | **Not controlled at the protocol layer.** See section 7.9. | `electron-secret-storage.ts:46-70`, `:93`, `:104-106` |

The intern itself is treated as untrusted code. It runs as a lane with its own tool gate
(`agent-process-manager.service.ts:749 laneToolGateFor(agentId)`), under a lane spawn policy
(`cli-agents/lane-spawn-policy.ts`), and with a plan-mode allowlist when it runs in plan mode
(`libs/backend/agent-sdk/src/lib/permission/plan-lane-tool-policy.ts:16-61`). Nothing in this
design widens that gate.

### 7.9 Residual risk: the intern runs as the same operating-system user

Every control in section 7.8 is a protocol-layer control. The intern lane is a process with a shell,
started by the host, running as the same operating-system user. It can read any file that user can
read. That includes the secret file at `<userDataPath>/secrets.json`
(`electron-secret-storage.ts:93`), Studio's own configuration, the staged dataset copy and the
export root. Permissions of `0600` do not help, because the owner is the same user.

The honest statement is therefore narrower than "the intern never sees the key":

- The intern cannot obtain the key **through Ptah**. No tool returns it, no lane environment
  carries it, and no RPC is reachable from a lane.
- The intern **can** obtain the key by reading the file, if the file holds it in a readable form and
  if the lane is allowed to read that path.

Two conditions decide whether that second line is real.

1. **Is the value encrypted at rest.** With a keyring backend the stored value is a `safeStorage`
   ciphertext and reading the file yields nothing useful. With `basic_text` the value sits behind
   the marker `plain:` and reading the file yields the key. The start gate of section 7.4 refuses to
   run in that state, which removes the exposure by removing the feature.
2. **Can the lane read the path.** Today nothing stops it. A lane's working directory is its
   worktree, but its shell is not confined to it.

**The decision: option A.** The user chose option A on 15 December 2026. It is the only option that
removes the exposure rather than reducing it, and the cost is a one-time setup step on a machine
that already runs a desktop session. Section 7.4 holds the start gate and the setup text. Options B
and C stay in the table below as the record of the choice, and neither is designed further.

| Option | What it means | Cost | Residual risk |
| --- | --- | --- | --- |
| **A. Require a keyring (CHOSEN)** | The broker starts only when `getStorageBackend()` returns `protected`. On this Linux machine that means installing and unlocking `gnome-keyring` or KWallet. | One setup step. No training at all until it is done. | The key is readable only while the host process holds it in memory. A lane cannot read a `safeStorage` ciphertext. |
| **B. Per-session key entry** | The key is never stored. The senior pastes it when a training action is approved, and the host holds it in memory for that action only. | The senior pastes a key for every training start and every model load. | The key is in host memory for the length of one action. A lane cannot read another process's memory without a debugger. |
| **C. Store it anyway and confine the lane** | Keep the current storage and add a filesystem restriction to the intern lane, so the secret path is unreadable to it. | A new confinement mechanism that does not exist in this repository today. | High. A confinement built for this purpose is new security-relevant code, and any gap re-opens the exposure. |

Option C was not recommended and is not designed here. It is listed so the record of the choice is
complete.

One rule holds under option A as well: the document must not claim that the intern cannot reach the
key. It claims only that Ptah does not hand it over, and that a `safeStorage` ciphertext in the
secret file is of no use to a reader of that file.

---

## 8. Evaluation and promotion

Studio evaluation is eval loss only. There is no BFCL, no lm-eval and no task grader
(`context.md:43-45`, citing `core/training/eval_dataset.py:11-36`). Ptah owns evaluation.

### 8.1 Tables 8 to 12

```sql
CREATE TABLE IF NOT EXISTS local_training_runs (
  training_run_id TEXT NOT NULL PRIMARY KEY,
  studio_job_id TEXT,
  role_id TEXT NOT NULL,
  dataset_id TEXT NOT NULL,
  params TEXT NOT NULL DEFAULT '{}',
  sequence_length INTEGER,
  state TEXT NOT NULL,
  eval_loss REAL,
  approval_id TEXT,
  approved_by TEXT,
  approved_at INTEGER,
  budget TEXT NOT NULL DEFAULT '{}',
  started_at INTEGER,
  ended_at INTEGER,
  failure_code TEXT,
  failure_excerpt TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS local_adapters (
  adapter_id TEXT NOT NULL PRIMARY KEY,
  role_id TEXT NOT NULL,
  training_run_id TEXT,
  dataset_id TEXT,
  base_model TEXT NOT NULL,
  base_quantization TEXT,
  adapter_path TEXT NOT NULL,
  adapter_version TEXT NOT NULL,
  state TEXT NOT NULL,
  promoted_at INTEGER,
  rolled_back_at INTEGER,
  notes TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

-- A pinned suite. Without it `suite_id` would be a free-text label and two
-- evaluations of two adapters would not be comparable.
CREATE TABLE IF NOT EXISTS eval_suites (
  suite_id TEXT NOT NULL PRIMARY KEY,
  role_id TEXT NOT NULL,
  task_ids TEXT NOT NULL,
  base_commit TEXT NOT NULL,
  runs_per_arm INTEGER NOT NULL DEFAULT 3,
  pinned_at INTEGER NOT NULL,
  pinned_by TEXT,
  retired_at INTEGER
);

CREATE TABLE IF NOT EXISTS adapter_evaluations (
  evaluation_id TEXT NOT NULL PRIMARY KEY,
  adapter_id TEXT,
  suite_id TEXT NOT NULL,
  arm TEXT NOT NULL,
  episodes INTEGER NOT NULL,
  metrics TEXT NOT NULL,
  auto_heal_tool_calls INTEGER NOT NULL,
  auto_heal_source TEXT NOT NULL,
  -- Score sampling, decision 2. The seed is per evaluation and is written
  -- before the senior scores anything, so the selected set cannot be chosen
  -- after the counted metrics are known.
  score_sample_seed TEXT NOT NULL,
  score_sample_rate REAL NOT NULL DEFAULT 0.25,
  score_sample_size INTEGER NOT NULL,
  scored_episode_count INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_adapter_eval_adapter
  ON adapter_evaluations (adapter_id, suite_id, arm);

-- Which episodes produced which evaluation. Without it an evaluation row is a
-- number with no traceable evidence.
CREATE TABLE IF NOT EXISTS adapter_evaluation_episodes (
  evaluation_id TEXT NOT NULL,
  episode_id TEXT NOT NULL,
  -- 1 when the seeded draw of section 8.3 selected this episode for the four
  -- senior axes. The row is written at draw time, before any score exists.
  in_score_sample INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (evaluation_id, episode_id)
);
CREATE INDEX IF NOT EXISTS idx_adapter_eval_episodes_episode
  ON adapter_evaluation_episodes (episode_id);
```

`local_adapters.state` holds `'candidate'`, `'promoted'`, `'rejected'` or `'rolled-back'`.
`adapter_evaluations.arm` holds `'adapter-on'` or `'adapter-off'`, and `adapter_id` is null for an
off-arm row. The off-arm is still identifiable, because its episodes carry
`purpose = 'eval'`, `suite_id` and `arm = 'adapter-off'` (section 2.3), so it is never confused with
a production episode that happened to run on the base model.

`auto_heal_source` holds `'reported'` or `'assumed'`. The broker reads the flag from `studio_status`
when the server reports it, and records `'assumed'` otherwise. Section 8.2 explains why a promotion
may only read a row where the flag is off and the source is `'reported'`.

### 8.2 The controlled comparison

The shape comes from the ledger. The V1 fix round was the same model, the same file and a resumed
CLI session, with only the rules added (`episode-data-notes.md:74-77`). The adapter A/B reuses that
shape with the adapter as the one changed variable.

- Same base model and same quantization, `unsloth/Qwen4-35B-A3B-GGUF` at `UD-IQ1_S`
  (`context.md:19`).
- Same task text, same brief, same shared inputs, same starting file state. `shared_inputs` on the
  episode row records which shared inputs an episode received, because the shared inputs are part
  of the experiment (`episode-data-notes.md:125-131`). "Same starting file state" is a stored fact
  and not a claim: `eval_suites.base_commit` pins the commit, every replay starts from a worktree
  created at that commit, and `intern_episodes.base_commit` records what the episode actually saw.
  Without this a held-out task that the senior has since finished cannot be replayed at all, because
  the files already contain the answer.
- Same sampling parameters. Qwen4 defaults are `temp=1.0, top_p=0.95, top_k=20, min_p=0.0,
  presence_penalty=0.0`, coding guidance lowers `temp` to `0.6`, and `temp=0` is never used in
  thinking mode (`context.md:49-50`). The arms share one sampling block, recorded on both
  episodes.
- One changed variable. Arm A serves with `--lora` and arm B serves without it
  (`context.md:42-43`).
- At least three runs per arm per task, because a single run of a sampled model is not a
  measurement.

One measurement hazard must be controlled, and the control is weaker than it looks. Studio auto-heals
tool calls by default (`auto_heal_tool_calls=True`, with opt-in `nudge_tool_calls=True`,
`context.md:46-47`). Auto-healing repairs exactly the decoding failures that the adapter is being
trained to avoid, so an evaluation run with healing on cannot measure schema validity.

Three facts bound what this design can promise. The flag is a server-side setting, so it applies to
the whole server and not to one request. The broker refuses `chat`, so the broker cannot set a
per-request value even if one existed. And the inference the lane performs goes through the
inference-only provider key, whose server-side tools Studio forces off
(`context.md:29-30`), which is a different setting from healing. The design therefore does not claim
to turn healing off per run. It does three honest things instead:

1. It reads the flag from `studio_status` before an evaluation arm and records it with
   `auto_heal_source = 'reported'`.
2. It refuses to promote on any evaluation whose flag is on, or whose source is `'assumed'`.
3. It asks the senior to set the server setting to off before an evaluation suite and to restore it
   afterwards, and it records the observed value on both arms so a mismatch between the arms
   invalidates the comparison.

**Decision 6 of the decisions of record: assume no per-session override exists.** The answer lies
with the Studio server and not in this repository, so the design takes the behavior that already
works. Two rules follow.

1. The broker reads the capability once, at the same startup call that reads `studio_status`, and
   caches it with the server version. When a Studio release reports a per-request or per-session
   healing field, the broker sets it for an evaluation arm and step 3 above becomes automatic. The
   check is a read of a reported capability, never a guess from a version number.
2. Until then the manual step stays, and the recorded flag is the control. A promotion still
   refuses any arm whose flag is on, whose source is `'assumed'`, or whose two arms disagree. No
   promotion ever reads an assumed value, so a missing override delays the loop and never corrupts
   a measurement.

### 8.3 Metrics

All seven metrics are computed from `intern_episodes` and `intern_episode_tool_calls`. No metric
needs a new source.

| Metric | Definition | Source |
| --- | --- | --- |
| Schema validity | 1 minus (`decode_failures` divided by `deduplicated_tool_calls`) | `intern_episodes` |
| Correct-tool rate | 1 minus (`wrong_tool_calls` divided by `deduplicated_tool_calls`) | `intern_episodes` |
| Avoidable `Bash` rate | Count of `validity = 'wrong-tool'` rows whose `tool_name` is `Bash`, divided by all `Bash` rows | `intern_episode_tool_calls` |
| Tool-schema misuse rate | `schema_misuse_calls` divided by `deduplicated_tool_calls` | `intern_episodes` |
| Gate-run compliance | `required_gate_runs` at least `expected_gate_runs` | `intern_episodes` |
| Completion rate | Episodes whose joined `lane_outcome_records.verdict` is a completion and whose `budget_stopped` is 0 | the LEFT JOIN of section 2.1 |
| The four ledger axes | Mean of `score_fidelity`, `score_code_quality`, `score_judgment` and `score_tool_use`, over the sampled episodes of the arm only | `intern_episodes` joined to `adapter_evaluation_episodes` where `in_score_sample = 1` |

Each arm selects its episodes through `adapter_evaluation_episodes`, so every number has a traceable
set of episodes behind it. An episode whose `run_id` is still unresolved contributes to the first
five metrics and is excluded from completion rate, which is why that metric records its own
denominator alongside its value.

Gate-run compliance is listed as a metric because the ledger measured it: one required gate run was
expected and one was observed after the rule was restated as a positive obligation
(`episode-data-notes.md:47`, `:117-119`).

#### Score sampling, decision 2 of the decisions of record

The first six metrics are counted from the captured rows, so they cost the senior nothing and they
run on **every** replay episode. The seventh costs human judgment, and exhaustive scoring of a
suite was the condition most likely to stop the loop. The senior therefore scores a drawn subset.

| Rule | Value | Why |
| --- | --- | --- |
| Sample rate | 0.25 of the episodes of each arm | The user's answer. It cuts the judgment count by about three quarters. |
| Minimum sample size | `max(6, ceil(0.25 x episodes_in_arm))` per arm, and never more than the arm holds | A 25 percent draw of a 20-episode arm is 5 episodes, which is too few to carry a floor condition. Six is the smallest draw that can cover the 5 distinct task ids of condition 1 and still hold a spare. |
| Stratification | Each distinct task id of the suite contributes at least one drawn episode before any task id contributes a second | An unstratified draw can land entirely on one task and measure that task instead of the adapter. |
| Pairing | The same task ids are drawn in both arms | A difference between arms must come from the adapter, not from a different set of tasks. |
| Seed | One `score_sample_seed` per evaluation, written with the row before any score exists | A seed chosen after the counted metrics are known would let a sample be re-drawn until it agrees. |
| Draw function | Order the arm by `sha256(score_sample_seed + ':' + episode_id)` and take the first `score_sample_size` within each stratum | Deterministic, re-computable from stored values, and it needs no random-number state. |

The cost falls from 160 judgments to 48 for the standard suite: 6 episodes per arm, two arms, four
axes. A suite larger than 24 episodes per arm scales at the rate instead of the minimum.

Two honesty rules come with the sampling.

1. **The axis result records its own denominator.** The evaluation row reports the axis mean, the
   `score_sample_size` and the `scored_episode_count`. An axis mean over fewer than the drawn
   episodes is incomplete, not a result.
2. **An incomplete sample blocks promotion.** When `scored_episode_count` is below
   `score_sample_size` in either arm, condition 6 of section 8.4 cannot be evaluated, and the gate
   refuses rather than reading the scores that happen to exist.

### 8.4 The promotion rule

An adapter is promoted only when every condition below holds on the held-out suite, with healing
off, compared against the `adapter-off` arm of the same suite.

1. The suite has at least 20 episodes per arm across at least 5 distinct task ids, and no task id of
   the suite appears in the training side of the adapter's dataset. That second test is a set
   comparison between `eval_suites.task_ids` and
   `SELECT task_id FROM dataset_episodes JOIN intern_episodes USING (episode_id) WHERE dataset_id = ?
   AND split = 'train'`. Both sides are stored, so the test needs no recomputation.
2. Schema validity does not fall by more than the noise band of condition 8.
3. Tool-schema misuse rate falls by at least 50 percent in relative terms. When the off-arm baseline
   is zero, a relative drop is undefined, and the condition is replaced by "the on-arm rate is also
   zero". A zero baseline is a pass, never a divide-by-zero failure and never an automatic pass of
   the whole gate.
4. Avoidable `Bash` rate falls.
5. Completion rate does not fall by more than the noise band.
6. **No ledger axis falls by more than 0.5 points on the sampled subset.** Scores come from the
   senior scoring surface, on the drawn episodes of section 8.3 and not on every episode. The
   tolerance exists because a 6-episode sample of an integer scale from 1 to 5
   (`episode-data-notes.md:30-34`) carries real sampling noise, and a strict "no fall at all" test
   on such a sample would refuse a good adapter for one judgment. Three sub-rules keep the
   tolerance honest.
   1. A fall larger than 0.5 on any axis does not refuse the adapter outright. It **escalates**:
      the gate asks for the remaining episodes of that arm to be scored, and the condition is then
      evaluated on the full arm with no tolerance. A borderline result is resolved by more
      evidence, not by a coin toss.
   2. The gate refuses when either arm has an incomplete sample (section 8.3, honesty rule 2).
   3. The axes stay a floor and never a target. The counted metrics carry the promotion, exactly as
      risk 5 states.
7. A senior records an explicit approval, with the evaluation id.
8. **The movement is larger than noise.** Each rate metric is a proportion over a counted
   denominator, so the gate computes a two-proportion comparison with a 95 percent confidence
   interval on the difference, and it requires the interval to exclude zero in the required
   direction for conditions 3 and 4. For conditions 2 and 5 the gate requires the lower bound of the
   interval to sit above a tolerance of 2 percentage points, so "does not fall" cannot pass on a
   drift of one episode. With 20 episodes per arm the detectable effect is coarse, which is itself a
   finding: a suite of 20 can detect a halving of a 20 percent misuse rate and cannot detect a 3
   percent change in completion rate. The gate reports the detectable effect beside the result.

A candidate that fails any condition stays `'candidate'`. The gate writes the failing condition
into `local_adapters.notes`, so a second attempt starts from the reason rather than from a rerun.

### 8.5 The held-out suite

The suite is a row in `eval_suites`, drawn from the pinned `holdout_tasks` of section 6.7 and
replayed as real lanes rather than as offline scoring. A replay is an episode, so it lands in the
same tables and the same metrics, and the evaluator needs no second measurement path.

Three properties make the replay safe:

- The suite is pinned. `suite_id`, `task_ids`, `base_commit` and `runs_per_arm` are written once, so
  two evaluations of two adapters compare the same work at the same starting state.
- A replay episode carries `purpose = 'eval'`, so the exporter of section 6.5 excludes it. Without
  this the held-out suite would train the next adapter and the holdout would stop being a holdout
  after one cycle.
- A replay never writes to a real worktree of record. It runs in a throwaway worktree created at
  `base_commit` and removed afterwards, so a suite run cannot change the repository state the
  pinned commit describes.

### 8.6 Rollback

Rollback selects the base model without `--lora`. This is one change to the role descriptor
adapter reference and one `load_model` call through the broker. It needs no retraining and no file
deletion, and the adapter row moves to `'rolled-back'`.

Never merge the adapter into the base model. A GGUF LoRA trains directly on `UD-IQ1_S` and saves a
Q8_0 GGUF adapter that is served with `--lora`, with no merge and no requantization
(`context.md:42-43`). A low-bit merge can erase the small corrections that the adapter exists to
carry, and a merged model also removes the on and off comparison that section 8.2 depends on.

---

## 9. The local model roles registry

A background model role registry already exists. This section extends it. It does not define a
second one.

### 9.1 What exists today

| Element | Location | What it carries |
| --- | --- | --- |
| The role union | `libs/shared/src/lib/providers/background-role-matrix.ts:11` | `BackgroundRole = 'setup' \| 'memory-curator' \| 'enhancement'` |
| The role to cell map | `background-role-matrix.ts:19-23` | `BACKGROUND_ROLE_CELLS`, one or more cells per role |
| The cell union | `background-role-matrix.ts:13-17` | `'setup-tools' \| 'setup-tools-off' \| 'memory-curator' \| 'enhancement'` |
| The support matrix | `background-role-matrix.ts:34-50` | `MatrixCell` with status, evidence, observation and disclosures, and `BackgroundRoleMatrix` keyed by cell and provider |
| Admission | `libs/shared/src/lib/providers/background-admission.ts:120-155` | `decideRoleAdmission(role, providerId, cells, facts, host, isSavedPin)` folds every cell of the role into `selectable`, `saveable` and `dispatchable` |
| The renderer registry | `libs/frontend/chat/src/lib/settings/providers/provider-consumer-rows.ts:49-53` | `PROVIDER_CONSUMER_IDS`, the provider-assigned roles in display order |
| The settings rows | `provider-consumer-rows.ts:56-59` | `BACKGROUND_ROLE_IDS`, every Background Model Roles row |
| The live surface | `libs/frontend/chat/src/lib/settings/providers/agents-routing-settings.component.ts:25-26`, `:186`, `:193` | Imports both lists, counts the rows and resolves a target row |
| The one-shot runner | `libs/backend/agent-sdk/src/lib/background-run/background-run.types.ts:106-111` | `IBackgroundModelRunner` with `run`, `runResolved` and `runWithResolution` |
| The one-shot request | `background-run.types.ts:21-52` | `role`, `providerId`, `model`, `prompt`, `systemPrompt`, `outputSchema`, `maxTurns`, `timeoutMs`, `maxToolEvents`, `toolPolicy` |
| The one-shot result | `background-run.types.ts:85-102` | `text`, `json`, resolved `target`, `toolCalls`, `modelConfirmation` |
| The slot gate | `libs/backend/agent-sdk/src/lib/internal-query/internal-query.service.ts:101-115` | "Run a one-shot query, waiting for a concurrency slot first", with the slot held for the lifetime of the query |
| A role budget in practice | `libs/backend/agent-sdk/src/lib/curator-llm-adapter/sdk-internal-query.curator-llm.ts:47`, `:48`, `:88` | `CURATOR_BACKGROUND_TIMEOUT_MS = 120_000`, `CURATOR_MAX_TOOL_EVENTS = 48`, `CURATOR_MAX_TURNS = 6` |
| A real local provider probe | `libs/backend/rpc-handlers/src/lib/utils/custom-provider-probe.ts:156-165`, `:286` | Posts to `v1/chat/completions` through an injectable `fetchImpl` |

### 9.2 What the existing registry does not carry

Three gaps, and they are the whole reason this section exists.

1. **No adapter reference.** `BackgroundRunInput` carries `providerId` and `model`
   (`background-run.types.ts:24-26`) and `BackgroundRunTarget` resolves them
   (`:55-68`). Nothing names a LoRA adapter, an adapter version or the serving flag that loads it.
2. **No GPU exclusivity.** `decideRoleAdmission` folds cell admission per provider
   (`background-admission.ts:120-155`). It has no concept of a device that only one role may hold.
   The curator shares a process-wide concurrency gate
   (`internal-query.service.ts:101-115`), which bounds how many queries run, not which of them owns
   a device.
3. **No training-job interlock.** Nothing in admission knows that a training job can take the
   device away from every inference role.

The hardware makes the gaps concrete. The loaded intern model uses 10,272 to 10,378 MiB of the
12,288 MiB on the device, and measured free VRAM during the audit was 164 MiB
(`context.md:16-17`). Two local roles cannot both hold the device. Training needs exclusive use,
with inference unloaded first (`context.md:56-57`).

A fourth gap is a silent default rather than a missing field, and it is the most dangerous of the
four. `WorkspaceLlmResolver.readInheritedRoleModel` branches on the role name and has no default
case: `'setup'` returns an empty string, `'enhancement'` reads the skills-enhancement keys, and
**every other value reads `memory.curatorProvider` and `memory.curatorModel`**
(`libs/backend/auth-providers/src/lib/auth/workspace-llm-resolver.ts:300-308`). A new role added to
the union without touching this function therefore inherits the memory curator's provider and model
and reports success. Nothing fails, nothing warns, and the wrong model answers. Section 9.4 fixes
the shape so the compiler catches the omission.

### 9.3 The role descriptor

The descriptor is a superset of what `background-role-matrix.ts` and `background-admission.ts`
already encode. The core five fields are the ones a sibling document may rely on. The rest are the
extension.

**`intern` is a lane role, not a one-shot role.** This distinction must be in the type, not in a
comment. An intern episode is a CLI lane resolved through `PtahCliRegistry`, it holds the GPU for
minutes, and it must never be dispatched as a one-shot background query. A `voice-refiner` call is
the opposite on every count. Adding both to one flat union would make
`IBackgroundModelRunner.run` and `BackgroundEligibilityService.decideRole` treat `intern` as
dispatchable with no lease at all. The union therefore carries a dispatch kind beside it, and the
one-shot entry points accept only the one-shot subset.

```ts
/** Extends the shipped union. */
export type BackgroundRole =
  | 'setup'
  | 'memory-curator'
  | 'enhancement'
  | 'intern'
  | 'voice-refiner';

/** Roles a one-shot runner may dispatch. `intern` is deliberately absent. */
export type OneShotBackgroundRole = Exclude<BackgroundRole, 'intern'>;

/** Roles that run as a CLI lane and take a device lease. */
export type LaneBackgroundRole = Extract<BackgroundRole, 'intern'>;

export interface LocalModelRoleBudget {
  readonly timeoutMs: number;
  readonly maxTurns: number;
  readonly maxToolEvents: number;
  readonly maxOutputTokens?: number;
}

export interface LocalModelAdapterRef {
  readonly adapterId: string;
  readonly adapterVersion: string;
  readonly adapterPath: string;
}

export interface LocalModelRoleDescriptor {
  /** Core. The role id, one of BackgroundRole. */
  readonly roleId: BackgroundRole;
  /** Core. A custom provider id, validated by CUSTOM_PROVIDER_ID_PATTERN. */
  readonly providerId: string;
  /** Core. A served model id, or a tier sentinel the resolver understands. */
  readonly model: string;
  /** Core. */
  readonly enabled: boolean;
  /** Core. */
  readonly budget: LocalModelRoleBudget;
  /** Extension. Null selects the base model, served without --lora. */
  readonly adapter: LocalModelAdapterRef | null;
  /** Extension. Which device the role needs. */
  readonly device: 'gpu' | 'cpu' | 'remote';
  /** Extension. True when the loaded model fills the device. */
  readonly exclusive: boolean;
  /** Extension. Concurrent requests this role may hold. 1 for an exclusive role. */
  readonly concurrency: number;
  /** Extension. Advisory, for the load planner and the renderer. */
  readonly vramBudgetMiB?: number;
  /** Extension. Sampling the role submits, recorded on every episode. */
  readonly sampling?: Readonly<Record<string, number>>;
  /** Extension. What the role does when a training job holds the device. */
  readonly trainingInterlock: 'yield' | 'block';
}
```

The descriptors live in `~/.ptah/settings.json` under a new key
`provider.localModelRoles`, written through a store that mirrors `CustomProviderStore`
(`libs/backend/settings-core/src/repositories/custom-provider-store.ts:52`, class at `:85`, read at
`:102`, write at `:247`). They are non-secret metadata only, for the same reason that
`provider-registry.ts:375-381` gives. The adapter path is a file path, not a secret.

### 9.4 Every consumer of `BackgroundRole`

Widening the union is a wide change, and one of its consumers fails silently rather than loudly.
Each row below must be edited in the same pull request as the union.

| Consumer | Location | Required change |
| --- | --- | --- |
| The cell map | `background-role-matrix.ts:19-23`, `BACKGROUND_ROLE_CELLS … satisfies Readonly<Record<BackgroundRole, readonly BackgroundRoleCell[]>>` | Add a cell list per new role. The `satisfies` clause makes an omission a compile error. |
| The cell union | `background-role-matrix.ts:13-17 BackgroundRoleCell` | Add `'intern'` and `'voice-refiner'` cells, plus their matrix entries. |
| Inherited model read | `libs/backend/auth-providers/src/lib/auth/workspace-llm-resolver.ts:300-308` | **Replace the two-branch conditional with a `Record` keyed by `BackgroundRole`, whose value is the provider key and model key pair or `null`.** A `Record` keyed by the union fails to compile when a role is missing, which is exactly what the current else branch hides. A role with `null` returns an empty string. A `switch` with a `never`-typed default is the equivalent and is acceptable. |
| Target resolution | `libs/backend/auth-providers/src/lib/auth/background-target-resolver.ts:92`, `:221`, `:233`, `:242`, and the port at `libs/backend/agent-sdk/src/lib/auth/background-target-resolver.port.ts:6`, `:62`, `:69` | Resolve the new roles, or refuse them explicitly for `intern`. |
| Eligibility | `libs/backend/agent-sdk/src/lib/background-run/background-eligibility.service.ts:120`, `:216` | Decide the new roles. `intern` is refused as a one-shot. |
| The model router | `libs/backend/agent-sdk/src/lib/background-run/background-model-router.ts:91` | The cell choice currently special-cases `'setup'`. Extend it to the new cells. |
| One-shot request type | `libs/backend/agent-sdk/src/lib/background-run/background-run.types.ts:22` | Narrow `role` from `BackgroundRole` to `OneShotBackgroundRole`, which makes an `intern` one-shot a compile error. |
| Pin keys | `libs/backend/rpc-handlers/src/lib/handlers/settings-rpc.handlers.ts:71-74 BACKGROUND_PIN_ROLES` | Add the settings keys of the new roles so a pin is routed to the right role. |
| Pin guard | `libs/backend/rpc-handlers/src/lib/handlers/background-pin-save-guard.ts:38` | Accept the new roles. |
| RPC types | `libs/shared/src/lib/types/rpc/rpc-background-roles.types.ts` | Add the new role names to the wire contract. |
| Refusal plumbing | `libs/backend/vscode-core/src/messaging/rpc-handler.ts:279`, `rpc-types.ts:59` | No change when the new cells parse, but `parseBackgroundRoleCell` must accept them. |
| Renderer rows | `libs/frontend/chat/src/lib/settings/providers/provider-consumer-rows.ts:49-53`, `:56-59` | Add the rows, in display order. |
| Renderer surface | `libs/frontend/chat/src/lib/settings/providers/agents-routing-settings.component.ts:25-26`, `:186`, `:193` | Row count and target resolution follow the lists, so the change is the three new controls of section 9.7. |

The rule for this table is the one the matrix file already applies with `satisfies`: a new role must
break the build in every place that has to decide something about it. The only reason the inherited
model read is listed first is that it is the one place today where a new role compiles and is wrong.

### 9.5 How a role resolves a provider

The existing custom-provider machinery is complete, and `unsloth-local` is a configuration row to
create rather than code to find. No `unsloth` identifier appears anywhere under `libs/`
(`code-anchors.md:267-269`).

```
LocalModelRoleDescriptor.providerId
   -> CustomProviderStore row in provider.custom.entries
      (custom-provider-store.ts:52, read :102)
   -> CustomProviderEntrySchema validation
      (provider-registry.ts:392-410, full schema :412)
   -> runtime registration, accept or reject
      (provider-registry.ts:486-546, reject at :544)
   -> tier mapping { sonnet, opus, haiku }
      (CustomProviderTiersSchema, provider-registry.ts:369-373)
   -> key from AuthSecretsService.getProviderKey
      (auth-secrets.service.ts:82)
   |
   +-- lane path:  PtahCliRegistry proxy, whose fingerprint is
   |               (provider id, resolved API key, resolved tier mapping)
   |               (ptah-cli-registry.ts:143-147)
   |               -> CustomOpenAiTranslationProxy, which posts to
   |                  <base URL>/chat/completions
   |                  (custom-openai-translation-proxy.ts:18, :101)
   |
   +-- one-shot path: IBackgroundModelRunner.run with providerId and model
                      from the descriptor
                      (background-run.types.ts:106-111, input :21-26)
```

The same served model id fills all three tier slots for this provider (`context.md:26-27`), which
the tier schema allows because each slot is only a non-empty string
(`provider-registry.ts:369-373`).

### 9.6 GPU arbitration

This is the genuinely new part. The lease is a new port, because three libraries need it and none
of them may depend on the others.

```ts
// libs/backend/platform-core/src/interfaces/local-gpu-lease.interface.ts
export type GpuLeaseMode = 'shared-inference' | 'exclusive-training';

export interface GpuLeaseRequest {
  readonly holder: string;          // role id, or 'training:<training_run_id>'
  /** The lane or job whose life the lease follows. Released when it ends. */
  readonly ownerKind: 'lane' | 'job' | 'one-shot';
  readonly ownerId: string;
  readonly mode: GpuLeaseMode;
  readonly waitMs: number;
  /** The lease expires without a heartbeat inside this window. */
  readonly ttlMs: number;
}

export type GpuLeaseResult =
  | { readonly granted: true; readonly leaseId: string }
  | {
      readonly granted: false;
      readonly reason:
        | 'device-busy'
        | 'exclusive-intent-queued'
        | 'timeout'
        | 'disabled';
    };

export interface GpuLeaseState {
  readonly holder: string;
  readonly ownerKind: 'lane' | 'job' | 'one-shot';
  readonly ownerId: string;
  readonly mode: GpuLeaseMode;
  readonly expiresAt: number;
}

export interface ILocalGpuLease {
  acquire(request: GpuLeaseRequest): Promise<GpuLeaseResult>;
  /** Renew the TTL. A lease whose owner stops heartbeating is reclaimed. */
  heartbeat(leaseId: string): Promise<boolean>;
  release(leaseId: string): Promise<void>;
  /** Block new shared leases, then wait for the current ones to drain. */
  requestExclusiveIntent(holder: string, waitMs: number): Promise<GpuLeaseResult>;
  current(): Promise<readonly GpuLeaseState[]>;
  /** Drop every lease and re-derive the device state from the server. */
  reconcile(observed: { modelLoaded: boolean; trainingActive: boolean }): Promise<void>;
}
```

The interface is declared in `platform-core` because that library is `["scope:shared","type:util"]`
(`libs/backend/platform-core/project.json:6`) and an interface adds no dependency to it. The token
joins `PLATFORM_TOKENS`, which uses the `Symbol.for` convention
(`libs/backend/platform-core/src/di/tokens.ts:11-12`). The implementation lives in
`libs/backend/local-model-roles` and is bound in the Electron composition root. A consumer resolves
it optionally, exactly as `agent-events.ts:642-648` resolves the process manager.

Arbitration rules:

1. At most one `exclusive-training` lease exists at a time, and it excludes every
   `shared-inference` lease.
2. At most one role with `exclusive: true` and `device: 'gpu'` holds a `shared-inference` lease at
   a time. The intern model fills the device, so a second GPU role waits.
3. **A training start is one approved action with four ordered steps, and the intent comes first.**
   An earlier draft had the steps in an order that cannot work: it drained, unloaded and then took
   the exclusive lease, while the table in section 7.5 required a lease for `unload_model`. Unload
   would have needed a lease that did not exist yet. Draining without first blocking new acquires
   also leaves a gap, and a long intern lane that keeps re-acquiring starves training until
   `waitMs` expires. The corrected order is:
   1. `requestExclusiveIntent(holder, waitMs)` marks the intent. From this moment every new
      `shared-inference` acquire is refused with `'exclusive-intent-queued'`, so the set of holders
      can only shrink.
   2. Wait for the existing shared leases to drain, up to `waitMs`. A timeout clears the intent and
      returns `{ granted: false, reason: 'timeout' }`, so a refused training start never leaves
      inference blocked.
   3. Call `unload_model` under the intent. The approval that authorized the training start covers
      this unload, so no second dialog appears and no second lease is needed. Section 7.5 marks
      `unload_model` as approval-gated for a direct call from the renderer, and the training path
      satisfies that gate through its own ticket. The table and this rule now agree.
   4. Take the `exclusive-training` lease and start the job.
4. An inference request while training holds the lease is refused with `'device-busy'`. The role
   then follows its `trainingInterlock`. `'yield'` falls back to the remote tier or to the
   deterministic path. `'block'` refuses the request and reports the reason to the caller.
5. **Every lease has an owner and a TTL.** `ownerKind` and `ownerId` tie a lease to a lane or a job,
   `ttlMs` bounds it, and `heartbeat` renews it. A killed lane stops heartbeating and its lease is
   reclaimed when the TTL passes. Without this a crashed intern lane would hold the device forever,
   because the process that was supposed to release it is gone. Release is idempotent and also runs
   on host shutdown and on lane exit through the same terminal hook as section 3.5.
6. **A terminal job releases its lease and restores inference.** When a training run reaches
   `completed`, `failed` or `cancelled`, the broker releases the exclusive lease and, when the role
   descriptor says the role is enabled, calls `load_model` to restore the previous serving state.
   Nothing else would, and a finished job that kept the device would look exactly like a hung one.
7. **The lease is reconciled at boot.** The lease lives in host memory, and Studio does not. A host
   restart loses every lease while the server keeps whatever model was loaded and whatever job was
   running. At startup the broker reads `studio_status` and `list_training_runs`, then calls
   `reconcile`. An active training job re-takes an exclusive lease owned by that job. A loaded model
   with no job takes a shared lease owned by the role the descriptor names. Neither state is
   silently assumed.
8. The `intern` role sets `trainingInterlock: 'block'`, because an intern episode that silently
   ran on a remote model would corrupt the measurement. The `voice-refiner` role sets
   `'yield'`, because it is on a latency-sensitive hot path and a refused rewrite must fall back to
   the raw transcript rather than block a send.
9. **No role preempts another. Decision 4 of the decisions of record.** The voice refiner runs on a
   CPU-pinned model (Doc 1 section 7.2), so it does not ask for the device at all and the question
   of taking it from the intern does not arise in normal operation. Three consequences are stated
   so a later phase does not reopen them.
   - `ILocalGpuLease` has no `preempt` method and no priority field. A lease is released by its
     owner, by its TTL or by the host, and by nothing else.
   - This design adds **no cancel path for an intern lane**. A preemption would need one, because
     taking the device from a running lane without cancelling it would leave the lane to fail on
     its next token rather than stop cleanly.
   - A GPU-backed refiner model remains selectable by the user as an OpenAI-lane custom entry (Doc
     1 section 7.1). In that configuration the refiner holds a `shared-inference` lease like any
     other GPU role: it waits, it is refused with `'device-busy'`, and it yields to the raw
     transcript. It never preempts. The settings surface already warns about that configuration.

The shared SDK concurrency gate stays as it is. It bounds how many one-shot queries run
(`internal-query.service.ts:101-115`), and the curator's 120 second timeout and 6 turn ceiling
(`sdk-internal-query.curator-llm.ts:47`, `:88`) remain that role's budget. The lease answers a
different question, which is who owns the device, so the two controls compose rather than overlap.

### 9.7 Renderer surface

`intern` and `voice-refiner` are added to `PROVIDER_CONSUMER_IDS`
(`provider-consumer-rows.ts:49-53`), so they appear as rows in the existing Background Model Roles
surface, which counts its rows from `BACKGROUND_ROLE_IDS`
(`agents-routing-settings.component.ts:25-26`, `:186`). The new descriptor fields need three new
controls in that surface: the adapter selector, the device and exclusivity display, and the
training-interlock choice. A matrix cell is added per new role cell in
`BACKGROUND_ROLE_CELLS` (`background-role-matrix.ts:19-23`) with its status and evidence, so
`decideRoleAdmission` (`background-admission.ts:120-155`) keeps working without a change to its
logic.

**Renderer scope in the first release, decision 7 of the decisions of record.** Each phase ships
the smallest surface that makes its own step operable, and nothing more.

| Phase | Ships | Deferred |
| --- | --- | --- |
| PR 1 | The two role rows and the three new controls in the existing Background models surface | — |
| PR 3 | One list of the recent episodes of the `intern` role, and one scoring panel with the four axes, the reason fields and the correction form | A filter, a search, a chart, an episode detail view |
| PR 5 | One export button with its dataset parameters, and the manifest summary of the last export | A dataset browser and a per-episode membership view |
| PR 6 | The Studio state, the lease holder, the key entry and the approval dialogs | A training progress view beyond state and eval loss |
| PR 7 | One read-only comparison table of the two arms with the metrics and the detectable effect, plus the promote and rollback actions | A trend view across adapters |
| PR 8, optional | The complete ledger view | — |

The reason is scope, not taste. The loop runs end to end without a ledger view, and a view built
before the tables carry real episodes would be rebuilt against the real shapes. PR 8 exists so the
deferral is a recorded plan rather than an omission. The lease holder in PR 6 is not optional: risk
11 states that a user who loses the refinement during training has no warning unless the renderer
shows the holder.

---

## 10. What exists today versus what is new

### 10.1 Exists and is reused unchanged

| Capability | Location |
| --- | --- |
| Lane spawn, admission and execution | `agent-process-manager.service.ts:781`, `:786`, `:830`, `:856` |
| Session id capture, two paths | `agent-process-manager.service.ts:2128`, `:2315` |
| Segment and stream event accumulation | `agent-output-buffer.service.ts:93`, `:154` |
| The 500-segment persistence cap | `agent-process-manager-helpers.ts:122`, applied at `agent-output-buffer.service.ts:112-118` |
| Metadata-only tool call summary | `agent-process.types.ts:1117-1160`, with the no-arguments rule at `:1131-1137` |
| Substitutable native counters | `agent-process.types.ts:1124-1129` |
| Lane exit snapshot | `agent-process-manager.service.ts:3202`, called at `wiring/agent-events.ts:649` |
| Durable lane output record | `session-metadata-store.ts:805-824`, blob name at `:999`, file layout at `file-session-blob-store.ts:19` |
| Crash-safe checkpoint every 15 seconds | `agent-output-journal.service.ts:26`, `:28`, `:29`, `:30`, `:37` |
| Lane outcome row and its patch contract | `migrations/0054_lane_outcome_records.ts:3-70`, `lane-outcome.schema.ts:56` |
| Review verdict capture | `lane-outcome-recorder.service.ts:348`, `:375`, parser at `review-verdict.parser.ts:31-34`, `:60` |
| Skill candidate build, judge and frontmatter gate | `skill-enhancer.service.ts:485`, `:1101`, `:1152-1157` |
| Skill file write and skills root | `skill-file-writer.port.ts:52`, `skills-root.ts:16` |
| Close-out learning step | `task-end-hook/src/lib/steps/harvest.step.ts:76`, driven by `task-close-out.service.ts:198` |
| Custom provider storage, validation and registration | `custom-provider-store.ts:52`, `provider-registry.ts:392-410`, `:412`, `:486-546` |
| Tier mapping and the secret split | `provider-registry.ts:369-373`, `:375-381` |
| Secret storage and connector slot naming | `auth-secrets.service.ts:82`, `:96`, `provider-key-slots.ts:17-18`, `:33-38`, `:56-59` |
| Redaction helpers | `lane-stderr-redaction.ts:80`, `redact-resolved-env.ts:106`, `:171`, `sdk-error-summary.ts:34` |
| MCP caller policy and capability | `mcp-caller-policy.ts:4-11`, `:23`, `:25-36`, `mcp-caller-credentials.interface.ts:15`, `:42` |
| Gateway choke point and caller matrix | `mcp-gateway.service.ts:419-423`, `mcp-gateway-caller-policy.ts:9-16`, `:52-58` |
| Background role registry, admission and settings rows | `background-role-matrix.ts:11`, `:19-23`, `background-admission.ts:120-155`, `provider-consumer-rows.ts:49-59` |
| One-shot model call | `background-run.types.ts:106-111`, `internal-query.service.ts:101-115` |

### 10.2 New

| New element | Where | Why it cannot be an extension |
| --- | --- | --- |
| 12 SQLite tables | `libs/backend/persistence-sqlite/src/lib/migrations/` | `lane_outcome_records` holds no task text, no brief and no tool-call list (`lane-outcome.schema.ts:56`, `migrations/0054_lane_outcome_records.ts:39-70`), and its contract is one UPDATE-patched row per `run_id` (`:3-9`). The four link and pin tables (`dataset_episodes`, `holdout_tasks`, `eval_suites`, `adapter_evaluation_episodes`) exist because a single column cannot record a many-to-many membership or a pinned set. |
| Two per-episode files | `~/.ptah/episodes/<episode_id>.body.json` and `.jsonl` | `PersistedAgentOutput.segments` is capped at 500 (`session-metadata-store.ts:821`) and holds no grounded answer, and the vendor transcript is out of bounds (`episode-data-notes.md:100-101`). Without these files the export has no source. |
| A deterministic identity scrubber and a shape-based secret matcher | `libs/backend/training-export` | No existing helper removes a path, a home directory, a user name or a shape-based secret. `redactLaneStderr` matches keyed fields, `Bearer` and one literal token (`lane-stderr-redaction.ts:35-53`), and `redactSecrets` matches exact literals only (`sdk-error-summary.ts:27-47`). |
| A bound single-use approval ticket | `libs/backend/studio-broker` | Nothing in the repository binds a user confirmation to a parameter hash with a time to live. |
| A raw tool-argument hook at the proxy | `libs/backend/auth-providers/src/lib/translation/response-translator.ts:292-303` | The assembled input is already repaired or emptied by the time a segment exists (`:283-290`), so a decoding failure is invisible downstream. |
| An RPC capability per subsystem | `host-profile/capabilities.ts`, `host-profile/manifest.ts`, `cli-engine/src/lib/rpc/expected-absent.ts` | Registration is derived from a capability and a manifest entry (`capabilities.ts:1-13`, `manifest.ts:1-21`), and the benchmark host calls the same registration function (`cli-engine/src/lib/container.ts:1069`). |
| `libs/backend/intern-episodes` | new library, `scope:extension`, `type:feature` | Episode capture, scoring, pairs, lessons and evaluation have no existing owner. |
| `libs/backend/training-export` | new library, same tags | No dataset writer exists. |
| `libs/backend/studio-broker` | new library, same tags | No training control plane client exists, and the gateway is the wrong gate (section 7.2). |
| `libs/backend/local-model-roles` | new library, same tags | The role descriptor store and the GPU lease implementation have no owner. |
| `IEpisodeCapture` port and token | `libs/backend/platform-core/src/interfaces/episode-capture.interface.ts`, token in `di/tokens.ts` | Keeps `cli-agent-runtime` free of a learning-loop dependency. |
| `ILocalGpuLease` port and token | `libs/backend/platform-core/src/interfaces/local-gpu-lease.interface.ts`, token in `di/tokens.ts` | Three libraries need it and none may depend on the others. |
| `EpisodeLearningPort` and step | `libs/backend/task-end-hook/src/lib/ports/episode-learning.port.ts` and `steps/episode-learning.step.ts` | `HarvestPort` returns a count and a fixed outcome set (`harvest.port.ts:11-31`). |
| `ptah_episode_correction` MCP tool | `mcp-core/tools/episode-correction.tool.ts`, dispatch in `protocol-dispatcher.ts`, listed in `AGENT_CONTROL_TOOLS` | `OutcomeReportArgsSchema` is a strict two-kind union with no text field (`lane-outcome.schema.ts:21-45`). |
| `studio:` RPC methods | `rpc-handlers/src/lib/handlers/studio-broker-rpc.handlers.ts`, contract in `libs/shared/src/lib/types/rpc.types.ts`, prefix in `ALLOWED_METHOD_PREFIXES` | A host-only channel is what keeps a lane out (section 7.3). |
| `intern` and `voice-refiner` roles | `background-role-matrix.ts:11`, `:19-23`, `provider-consumer-rows.ts:49-53` | An extension of the shipped union, not a new registry. |
| Tool-call validity classification | `libs/backend/intern-episodes` | No backend component validates, repairs or retries a model tool-call JSON payload today. `response-translator.ts:300-312` forwards unparsed argument fragments verbatim, and the only JSON repair in the repository is file-level (`ptah_json_validate`, dispatch at `protocol-dispatcher.ts:2296-2325`). |

### 10.3 Explicitly not changed

- `ToolCallSummary` keeps no arguments (`agent-process.types.ts:1131-1137`). The payload file of
  section 3.9 holds them instead, and nothing in the telemetry path reads it.
- `lane_outcome_records` gains no column, and `lane-outcomes` gains no subscription seam. The
  verdict is read through the `run_id` join (section 3.7), never copied and never pushed.
- `HarvestPort` keeps its outcome set (`harvest.port.ts:11-31`). The episode learning step is a
  sibling port.
- `review-verdict.parser.ts` still returns identifiers and a verdict only (`:26-28`).
- The lane tool gate is not widened (`agent-process-manager.service.ts:749`). It is narrowed by one
  name through `disallowedTools` (section 4.3).
- No `vscode-core` import is added to a host-neutral library. `studio-broker` declares
  `StudioKeyPort` and the Electron composition root binds the `IAuthSecretsService` adapter
  (section 1.1).
- The benchmark and headless hosts bind no recorder and no broker. They keep working because an
  unbound capture port is a no-op and because each new RPC family has its own capability that is
  `false` on those profiles (`capabilities.ts:10-12`). **Decision 8 of the decisions of record makes
  this permanent for the life of this design.** A benchmark lane and a CLI lane produce no episode,
  on purpose. Binding the recorder in `libs/backend/cli-engine/src/lib/container.ts` would make the
  benchmark write to the shared `~/.ptah/state/ptah.sqlite`, which changes the isolation the
  benchmark depends on, and it would mix synthetic benchmark runs into a dataset that is meant to
  carry real work. A future task that needs benchmark capture adds its own store, never the shared
  one, and it states why the measurement needs it.
- No lane gains a cancel path. Decision 4 removes the only reason this design had to ask for one
  (section 9.6, rule 9).

---

## 11. Phased delivery

Each phase is one pull request against `main`, from its own worktree. Capture lands before export,
and export lands before any training integration. Verification follows the project rules: the
inner loop is `npm run verify -- --related -p <projects>`, lint and typecheck are a separate
command, and the full gate is pull-request CI. A CLI lane runs focused checks only.

Migration version numbers are not reserved in advance. Phase 2 takes `98`, which is the next free
integer today (`migrations/index.ts:623-627`). Phases 3 to 7 each take the next free integer at the
time they land, which is six migration-bearing phases in total, and a concurrent task may claim an
integer between two of them.

### PR 1 — Local model role registry extension

- **Scope.** Add `'intern'` and `'voice-refiner'` to `BackgroundRole`, with
  `OneShotBackgroundRole` and `LaneBackgroundRole`. Edit every consumer in the table of section
  9.4, including the `Record`-shaped rewrite of `readInheritedRoleModel`. Add
  `LocalModelRoleDescriptor`, its Zod schema and its settings store. Add the two renderer rows and
  the three new controls. No GPU lease yet, and no adapter is selectable yet.
- **Files.** Modify `libs/shared/src/lib/providers/background-role-matrix.ts`,
  `libs/shared/src/lib/providers/background-admission.ts`,
  `libs/shared/src/lib/types/rpc/rpc-background-roles.types.ts`,
  `libs/backend/auth-providers/src/lib/auth/workspace-llm-resolver.ts`,
  `libs/backend/auth-providers/src/lib/auth/background-target-resolver.ts`,
  `libs/backend/agent-sdk/src/lib/auth/background-target-resolver.port.ts`,
  `libs/backend/agent-sdk/src/lib/background-run/background-eligibility.service.ts`,
  `libs/backend/agent-sdk/src/lib/background-run/background-model-router.ts`,
  `libs/backend/agent-sdk/src/lib/background-run/background-run.types.ts`,
  `libs/backend/rpc-handlers/src/lib/handlers/settings-rpc.handlers.ts`,
  `libs/backend/rpc-handlers/src/lib/handlers/background-pin-save-guard.ts`,
  `libs/backend/vscode-core/src/messaging/rpc-handler.ts`,
  `libs/frontend/chat/src/lib/settings/providers/provider-consumer-rows.ts`,
  `libs/frontend/chat/src/lib/settings/providers/agents-routing-settings.component.ts` and its
  template. Create `libs/backend/local-model-roles` with `project.json`, `src/index.ts` and the
  descriptor store.
- **Acceptance.** The two new rows render in the Background Model Roles surface in both themes.
  `decideRoleAdmission` returns a decision for each new role with no change to its logic. A test
  asserts that `readInheritedRoleModel('intern', path)` returns an empty string and never the
  memory curator keys. A type test asserts that passing `'intern'` to a one-shot request fails to
  compile. Focused tests for the new schema and store pass. A renderer template changed, so
  `npm run verify -- -t typecheck-templates -p ptah-extension-webview` runs, and a visual check
  captures both themes.

### PR 2 — Episode capture

- **Scope.** Migration `0098` with `intern_episodes` and `intern_episode_tool_calls`. The
  `IEpisodeCapture` port and token. `EpisodeRecorder`, `EpisodeStore` and `EpisodePayloadWriter`.
  Every hook of section 3, including `failSpawn`, the turn boundary, the proxy argument hook and
  the boot sweeper. The de-duplication primary key, the synthetic key fallback, the
  `recordToolSegment` normalization and the integrity check. The `run_id` resolution at close. The
  retention sweeper of section 2.6 for the episode body file and the call payload file, with its
  settings keys, its counted deletions and the `payload_state` column.
- **Files.** Create `migrations/0098_intern_episodes.ts` and its `.spec.ts`, modify
  `migrations/index.ts`. Create
  `libs/backend/platform-core/src/interfaces/episode-capture.interface.ts` and modify
  `libs/backend/platform-core/src/di/tokens.ts` and `src/index.ts`. Create
  `libs/backend/intern-episodes`. Modify
  `libs/backend/cli-agent-runtime/src/lib/cli-agents/agent-process-manager.service.ts`
  (`executeSpawn` at `:830`, `failSpawn` at `:856`, the session-id closure at `:2128`, the resolved
  callback at `:2315`, `readOutputForPersistence` at `:3202`),
  `cli-agents/agent-output-buffer.service.ts` (`:93`, `:141`, `:154`),
  `wiring/agent-events.ts` (`:466`, `:649`) and
  `libs/backend/auth-providers/src/lib/translation/response-translator.ts` (`:292-303`). Modify
  `apps/ptah-electron/src/di/phase-4-handlers.ts` and `apps/ptah-electron/src/di/expected-resolvable.ts`.
- **Acceptance.** A spawned and completed lane produces one `intern_episodes` row per turn and one
  `intern_episode_tool_calls` row per de-duplicated call, plus one payload line per call. A replayed
  segment writes no second row. `deduplicated_tool_calls` equals `toolCallSummary.totalCalls` on a
  lane under 500 segments that includes at least one standalone `command` segment, and
  `capture_integrity` is `'ok'`. A spawn that fails before replying closes its episode with
  `close_reason = 'spawn-failed'`. A simulated host restart leaves no row with `closed_at IS NULL`
  after the sweeper runs. `run_id` resolves to the `subagent:<agentId>` row for a non-routed lane.
  A payload line contains no absolute path and no planted secret. A lane with no bound recorder
  behaves exactly as today, and the benchmark container boots with no episode registrations.
  `container.smoke.spec.ts` passes. The sweeper deletes an episode file past its lifetime, keeps a
  file pinned by an unexported pair until the 90 day ceiling, never touches a pinned holdout
  episode, sets `payload_state = 'expired'` on the row, and reports a count per class. A lifetime
  of `0` is accepted for a row class and refused for a file class.

### PR 3 — Scoring and correction pairs

- **Scope.** Migration for `intern_training_pairs`. `CorrectionPairService`. The
  `ptah_episode_correction` MCP tool and its policy entry. The pair-row lifetime of section 2.6 in
  the sweeper. The minimal renderer scoring surface of section 9.7: one episode list and one
  scoring panel that writes the four axis scores and a correction. No filter, no search and no
  detail view.
- **Files.** Create the migration and its `.spec.ts`, modify `migrations/index.ts`. Add to
  `libs/backend/intern-episodes`. Create
  `libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-core/tools/episode-correction.tool.ts`,
  modify `mcp-core/protocol-dispatcher.ts`, `mcp-core/mcp-caller-policy.ts`,
  `mcp-core/tool-description.builder.ts` and
  `libs/backend/cli-agent-runtime/src/lib/cli-agents/cli-adapters/lane-mcp-credentials.ts` so the
  tool name joins `disallowedTools` for every lane. Add the renderer surface under `libs/frontend/`
  and wire it through a new RPC family: a handler in `libs/backend/rpc-handlers`, an
  `internEpisodes` capability in `host-profile/capabilities.ts`, a manifest entry in
  `host-profile/manifest.ts`, the contract in `libs/shared/src/lib/types/rpc.types.ts`, the prefix
  in `ALLOWED_METHOD_PREFIXES`, and the methods in
  `libs/backend/cli-engine/src/lib/rpc/expected-absent.ts`.
- **Acceptance.** A senior scores an episode and the four columns are written. A correction call
  writes one pair row whose `bad_*` fields come from the captured tool call and not from the
  caller. A caller whose binding `kind` is `'agent'` is refused with `caller-not-permitted`, and the
  tool does not appear in a lane's `tools/list`. A self-targeted correction is refused.
  `rpc-allowlist.spec.ts`, `manifest.spec.ts` and `apps/ptah-electron/src/di/rpc-surface.spec.ts`
  pass, and the benchmark container boots. Visual check in both themes.

### PR 4 — Lesson to skill

- **Scope.** Migration for `intern_lessons`. `LessonCollector`. The rule-shape check.
  `EpisodeLearningPort` and `EpisodeLearningStep` beside `HarvestStep`.
- **Files.** Create the migration and its `.spec.ts`, modify `migrations/index.ts`. Add to
  `libs/backend/intern-episodes`. Create
  `libs/backend/task-end-hook/src/lib/ports/episode-learning.port.ts` and
  `libs/backend/task-end-hook/src/lib/steps/episode-learning.step.ts`, modify
  `libs/backend/task-end-hook/src/lib/close-out/task-close-out.service.ts`. Modify the Electron
  composition that binds the close-out steps.
- **Acceptance.** An approved lesson produces a `SKILL.md` candidate that passes the frontmatter
  gate at `skill-enhancer.service.ts:485`. A prohibition-shaped lesson about a required action is
  refused with a stated reason. The written body contains the generalized rule and no workspace
  path. The close-out step returns counts only and never blocks cleanup.

### PR 5 — Dataset export

- **Scope.** Migrations for `training_datasets`, `dataset_episodes` and `holdout_tasks`.
  `libs/backend/training-export` with the JSONL writer, the identity scrubber, the shape-based
  secret matcher, the ordered redaction chain, truncation, de-duplication, `Bash` down-sampling and
  the pinned split. The dataset lifetime of section 2.6. An RPC family to pin a holdout task and to
  run an export, with the minimal renderer control of section 9.7: one export button with its
  parameters and the manifest summary of the last export. No dataset browser.
- **Files.** Create the migrations and their `.spec.ts` files, modify `migrations/index.ts`. Create
  `libs/backend/training-export`. Add the RPC family through the six steps of section 7.3, with the
  capability `internEpisodes` reused. Modify the Electron composition root and
  `expected-resolvable.ts`.
- **Acceptance.** An export of at least 10 episodes writes `train.jsonl`, `eval.jsonl` and
  `manifest.json` under the export root with mode `0600`, and nothing under any workspace path.
  Every line parses as JSON and matches the Stage A shape. `bash_share_after` is at most 0.30. No
  pinned holdout `task_id` appears in `train.jsonl`. No episode with `purpose = 'eval'` appears at
  all. **The independent scanner test plants one value of each secret shape, one absolute path, one
  home directory and one user name into a captured episode and fails the build if any of them
  appears in the output.** A second export of the same episodes writes a second
  `dataset_episodes` row set without losing the first. An episode whose `payload_state` is
  `'expired'` is refused with a stated reason and never exported from a missing file.

### PR 6 — GPU lease and the Studio broker

- **Entry conditions, both outside this phase's own scope.** `MCP_LEGACY_UNTOKENED_READ_ONLY` is
  `false` at `mcp-caller-policy.ts:23`, and a system keyring is installed and unlocked on the
  machine, so `getStorageBackend()` returns `protected` (decision 1, section 7.4). The key decision
  itself is answered, so the second condition is now an operational step and not an open question.
  This phase does not land while either condition is unmet. The phase may be **built** before the
  keyring exists, because the start gate is part of its own scope and its refusal path is
  testable with a stubbed backend. It may not be **enabled** on a machine without one.
- **Scope.** Migrations for `local_training_runs` and `local_adapters`. The `ILocalGpuLease` port
  with intent, TTL, heartbeat and reconcile, and its implementation. `libs/backend/studio-broker`
  with the upstream client, the per-tool `.strict()` schemas, the approval ticket, the budgets, the
  staged dataset copy, the secret-storage start gate and the fixed failure codes. The `studio:` RPC
  family. The key slot and its prefix.
- **Files.** Create the migrations and their `.spec.ts` files, modify `migrations/index.ts`. Create
  `libs/backend/platform-core/src/interfaces/local-gpu-lease.interface.ts`, modify
  `libs/backend/platform-core/src/di/tokens.ts`, `src/index.ts` and `src/provider-key-slots.ts`
  (the new `studio.` prefix in `NON_AUTH_PROVIDER_KEY_SLOT_PREFIXES` at `:33-38`). Add the lease
  implementation to `libs/backend/local-model-roles`. Create `libs/backend/studio-broker` with its
  `StudioKeyPort`. Create
  `libs/backend/rpc-handlers/src/lib/handlers/studio-broker-rpc.handlers.ts`, and add the family
  through the six steps of section 7.3: `host-profile/capabilities.ts`, `host-profile/manifest.ts`,
  `libs/shared/src/lib/types/rpc.types.ts`, `ALLOWED_METHOD_PREFIXES` in `vscode-core`,
  `libs/backend/cli-engine/src/lib/rpc/expected-absent.ts`, and the Electron composition root with
  `expected-resolvable.ts`.
- **Acceptance.** The broker starts only when `getStorageBackend()` returns `protected`, and
  refuses to start on `basic_text`, `unavailable` and `unknown`, each with the backend name in the
  report. The refusal text names the keyring setup step, and it contains no key, no user-data path
  and no upstream text. The Studio controls render disabled with that text rather than hidden.
  A `sequence_length` whose previous rung has no stable run is refused with
  `sequence-rung-locked`. `start_training` is refused without a valid
  approval ticket, with a replayed ticket, with an expired ticket, with a ticket whose parameter
  hash does not match, with a dataset id that is not in `training_datasets`, with a mismatched
  digest, and while another job runs. An unknown parameter key is refused before any upstream call.
  `export_model` cannot write outside the broker-owned adapter root, and `push_to_hub` is always
  false. A refused tool name makes no upstream call. The key is readable only through the
  `StudioKeyPort` with the dotted slot id, and `isSdkAuthSecretKey` returns false for it. An
  upstream failure stores a fixed code and a redacted excerpt, never raw text. Two inference leases
  on an exclusive GPU role cannot be held at once. An exclusive intent blocks new shared acquires,
  a drain timeout clears the intent, a lease without a heartbeat expires, a terminal job releases
  its lease, and a boot reconcile re-derives the state from `studio_status` and
  `list_training_runs`. `rpc-allowlist.spec.ts`, `manifest.spec.ts`, `rpc-surface.spec.ts` and
  `container.smoke.spec.ts` pass, and the benchmark container boots with no `studio:` methods.

### PR 7 — Evaluation and promotion

- **Scope.** Migrations for `eval_suites`, `adapter_evaluations` and
  `adapter_evaluation_episodes`. `AdapterEvaluator`, the A/B harness that replays a pinned suite as
  real lanes in a throwaway worktree at `base_commit`, the seven metrics, the noise band, and
  `PromotionGate`. The seeded, stratified and paired score draw of section 8.3, with
  `in_score_sample`, the sample columns and the escalation path of condition 6. The minimal
  renderer view of section 9.7: a read-only comparison table with the promote and rollback actions.
- **Files.** Create the migrations and their `.spec.ts` files, modify `migrations/index.ts`. Add to
  `libs/backend/intern-episodes`. Modify `libs/backend/local-model-roles` so a promoted adapter
  updates the role descriptor. Add the RPC methods to the existing `internEpisodes` capability and
  its manifest entry. Add the renderer view.
- **Acceptance.** A suite run produces one `adapter_evaluations` row per arm with the seven metrics
  and one `adapter_evaluation_episodes` row per contributing episode. Each replay episode carries
  `purpose = 'eval'`, its `suite_id`, its `arm` and the suite `base_commit`. A promotion is refused
  when any of the eight conditions fails, and the failing condition is written to
  `local_adapters.notes`. A promotion is refused when `auto_heal_tool_calls` is on, when
  `auto_heal_source` is `'assumed'`, when the two arms disagree about the flag, and when any suite
  task appears on the training side of the adapter's dataset. A zero misuse baseline passes
  condition 3 without a divide-by-zero. A one-episode drift does not pass conditions 2 and 5.
  Rollback selects the base model without `--lora` in one action and performs no merge. Visual
  check in both themes.
  The score draw is reproducible: two runs of the draw with the same `score_sample_seed` select the
  same episodes, the draw covers every suite task id before any task id repeats, both arms draw the
  same task ids, and the drawn count is `max(6, ceil(0.25 x episodes_in_arm))` and never more than
  the arm holds. A promotion is refused when `scored_episode_count` is below `score_sample_size` in
  either arm. An axis fall above 0.5 points escalates to full scoring of that arm rather than
  refusing at once, and the escalated evaluation applies no tolerance.

### PR 8 — The complete ledger view (optional, deferred)

- **Scope.** The full episode ledger: filters, search, an episode detail view with its tool calls,
  the pair list and a trend view across adapters. Nothing in the backend changes.
- **Entry condition.** PR 3 to PR 7 are merged and the tables carry real episodes from real work.
- **Why it is last.** Decision 7. The loop runs without it, and a view built against empty tables
  would be rebuilt. Any view that prints a pair or a payload renders it through the redaction chain
  of section 6.3, as risk 4 requires.

---

## 12. Risks

1. **The device holds one model.** Free VRAM measured 164 MiB with the intern model loaded
   (`context.md:16-17`). Any design error in the lease strands the device. Mitigation: the lease is
   one port with one implementation, release is idempotent, and host shutdown releases.
2. **Auto-healing hides the defect that training must fix.** Studio auto-heals tool calls by
   default (`context.md:46-47`), so an episode captured through Studio-served inference can show a
   valid call where the model emitted a malformed one. Mitigation: `auto_heal_tool_calls` is
   recorded on every evaluation row and a promotion may only read rows where it is off. Residual
   risk: episodes captured during normal work still carry healed calls, so the schema-validity
   metric is only trustworthy on the evaluation suite.
3. **The 500-segment cap already drops segments.** `segmentsTruncated` marks it
   (`agent-output-buffer.service.ts:112-118`). Live capture avoids the loss for tool calls, but a
   host crash between the 15 second checkpoints (`agent-output-journal.service.ts:28`) loses the
   tail of an episode. Mitigation: `capture_integrity` marks the episode and excludes it from the
   dataset.
4. **The pair table and the payload file hold real arguments and real results.** They are the only
   places that do, and they exist because a pair and a dataset cannot be built without them.
   Mitigation: the ordered redaction chain at write, a recorded `redaction_version` and
   `scrubber_version`, no telemetry read path, and no repository write. Residual risk: a future
   renderer view that prints a pair verbatim would put arguments on screen. The design requires any
   such view to render through the same chain.
5. **Single-rater and now sampled scores.** Every score comes from one senior. The four axes will
   drift over months, and a drift looks like a model improvement. Decision 2 adds a second source
   of error: a 6-episode sample of an integer scale from 1 to 5 is noisy, so a small real fall and a
   sampling artifact look alike. Mitigation: the promotion rule leans on the counted metrics,
   treats the four axes as a floor rather than as a target, pairs the drawn task ids across the
   arms so the noise is shared, and escalates a fall above 0.5 points to full scoring of that arm
   instead of deciding on the sample. Residual risk: a fall smaller than 0.5 points passes
   unexamined. That is the accepted cost of the decision, and it is bounded because the counted
   metrics still carry conditions 2 to 5.
6. **Dataset leakage through resumed sessions.** A resumed session can span several episodes of one
   task. Mitigation: the split holds out whole tasks and whole sessions and records the list. A
   row-level split is explicitly refused.
7. **The grace-period flag.** While `MCP_LEGACY_UNTOKENED_READ_ONLY` is `true`
   (`mcp-caller-policy.ts:23`), an untokened local process reads Ptah's read surface. Mitigation:
   the broker phase does not land until the flag is false.
8. **Training cost and the second Python environment.** Studio installs a separate Transformers
   5.18.0 environment on the first GGUF training run (`context.md:58`), and a 4,096-token run is
   estimated at 4 to 17 hours (`context.md:53-55`). Mitigation: decision 3 fixes the first run at
   1,024 tokens and makes 2,048 and then 4,096 reachable only through the ladder of section 6.4,
   each rung gated on a stable measured run of the rung below. The job budget keeps its wall-clock
   ceiling, and the ceiling refusal states the estimate. Residual risk: the loop may never reach
   4,096 on this machine. That is the intended outcome if the measurements say so.
9. **Migration version collisions.** Six phases each need the next free integer, and other tasks
   take integers in parallel. Mitigation: no phase reserves a number. Each reads the tail of
   `migrations/index.ts` when it lands.
10. **Export file growth.** The transcript corpus alone is 108.39 MB (`context.md:68-69`), and a
    dataset grows with every episode. Mitigation: decision 5 sets the retention policy of section
    2.6. The export root is user state, a dataset follows the adapter that used it, episode files
    expire after 30 days, and the manifest records row counts so an old dataset can be deleted by
    id. The sweeper counts every deletion, so growth and deletion are both visible.
11. **A training job that takes the device from the voice refiner.** The refiner is on a
    latency-sensitive path. Mitigation: decision 4 keeps the refiner on a CPU-pinned model, so the
    default configuration never competes for the device at all. For the GPU-backed configuration
    the user may select, `trainingInterlock: 'yield'` and a fallback to the raw transcript apply.
    Residual risk: in that configuration the user loses the refinement while training runs, with no
    warning unless the renderer shows the lease holder, which is why PR 6 ships the holder display.
12. **The intern can read the secret file as the same operating-system user.** This is the
    highest-severity residual risk in the document, and no protocol control addresses it.
    Mitigation: decision 1. A keyring is required, the broker starts only on a `protected` backend,
    and every other backend state including `unknown` refuses the start (section 7.4). A
    `safeStorage` ciphertext in the secret file is of no use to a reader of that file. Residual
    risk: the key is in host process memory while an approved action runs, and a locked keyring
    makes the feature unavailable rather than unsafe. Both are the intended trade.
13. **A capture gap is invisible to the integrity check.** Both counts come from the same segment
    stream (section 3.6). Mitigation: reuse the existing normalization rather than a second
    implementation, and treat every unexplained state as `'unknown'` rather than as `'ok'`.
14. **A decoding failure may not be observable on some lanes.** The proxy seam exists only for a
    provider that routes through the custom translation proxy (section 3.4), and the exact fragment
    shape of a malformed Qwen4 call is still an assumption. Mitigation: `decode_capture` records
    which population an episode belongs to, so a metric never mixes them, and PR 2 carries the
    reachability check as an acceptance item.
15. **An approval ticket lives in host memory only.** A host restart between approval and execution
    invalidates the ticket, so the senior approves again. This is the safe direction, and it is
    listed so the behavior is expected rather than reported as a defect.

---

## 13. Answers of record

Revision 1 asked eight questions. All eight are answered. **No question of this document waits on
the user.** The table keeps the original order, so a reader of revision 1 can follow each question
to its answer.

| Revision 1 question | Answer | Where it lives now |
| --- | --- | --- |
| 1. How the Studio full-access key is protected | **Option A. A system keyring is required.** The broker starts only on a `protected` backend, and training stays off until then. | 7.4 (gate, setup text, refusal message), 7.9 (the record of the choice), 11 PR 6, 12 risk 12 |
| 2. Scoring authority and scoring cost | **Sample the senior scores.** Counted metrics on every replay episode. The four axes on a seeded, stratified and paired draw of about 25 percent per arm, at least 6 episodes per arm. 48 judgments replace 160. Promotion reads the counted metrics plus the sampled axes, with a 0.5 point tolerance and an escalation to full scoring. The first half of the question keeps the answer the design already gave: a production episode needs no score to contribute its tool calls, and a pair needs senior approval and `capture_integrity = 'ok'`. | 8.1 (columns), 8.3 (the draw), 8.4 condition 6, 11 PR 7, 12 risk 5 |
| 3. Retention | **Short for bodies, long for counters.** 30 days for episode and payload files, a 90 day ceiling for a pinned file, 180 days for a pair row, no limit for an episode row, and a dataset that follows its adapter. | 2.6, 3.9, 4.4, 6.8, 11 PR 2, PR 3, PR 5, 12 risk 10 |
| 4. Sequence length for the first real run | **Start at 1,024 and climb a ladder.** 2,048 and then 4,096 unlock only after a stable measured run at the rung below, with memory, swap and step time recorded. | 6.4 (the ladder), 7.5, 7.6, 11 PR 6, 12 risk 8 |
| 5. GPU default between the two local roles | **No preemption.** The refiner stays on the CPU. No `preempt` method, no priority field, and no intern cancel path. | 9.6 rule 9, 10.3, 12 risk 11, Doc 1 section 1 |
| 6. A per-session healing override | **Assume none exists.** Keep the manual server setting and the recorded flag. The broker probes once and uses a reported capability only. No promotion reads an assumed value. | 8.2 |
| 7. Renderer scope in the first release | **Minimal per phase.** Each phase ships only the surface its own step needs. The complete ledger view becomes the optional PR 8. | 9.7 (the table), 11 PR 3, PR 5, PR 6, PR 7, PR 8 |
| 8. Benchmark and headless capture | **Stays off for the life of this design.** The recorder is bound in the Electron composition root only. | 1.1, 10.3, 11 PR 2 |

### What still waits, and on whom

None of the three items below is a question for the user. Each is an action or an external fact,
and each is named here so it is not mistaken for an open decision.

1. **A one-time machine setup, before PR 6 is enabled.** Install and unlock `gnome-keyring` or
   KWallet, so `getStorageBackend()` returns `protected`. Section 7.4 carries the user-facing text.
   The phase can be built and tested before this is done.
2. **A repository precondition, before PR 6 lands.** `MCP_LEGACY_UNTOKENED_READ_ONLY` must be
   `false` at `mcp-caller-policy.ts:23`. It belongs to another task, and PR 6 declares it as an
   entry condition.
3. **One external fact to re-read, not to decide.** Whether a Studio release reports a per-request
   healing field (section 8.2). The broker reads the capability at startup and adapts. Until a
   release reports one, the manual step stays and nothing is blocked.
