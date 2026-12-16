# Context — TASK_2026_2496_6e9f

Design-only task. No product code. No pull request. Two documents in this folder:

1. `voice-prompt-refiner-design.md` (first priority)
2. `intern-learning-loop-design.md`

## The user's request

> "rely on a small model workflow, maybe a new background memory model that we can set as a
> local model, which corrects the voice prompt based on the current session and some
> information we pass to it."

## Hardware and the local model

- GPU: RTX 3080 Ti, 12,288 MiB VRAM. The loaded intern model uses 10,272–10,378 MiB.
  Measured free VRAM during the audit: **164 MiB**.
- Host RAM: 32 GB (Linux reports 30 GiB usable, 9–10 GiB available after cache reclaim).
- Model: `unsloth/Qwen4-35B-A3B-GGUF`, quantization `UD-IQ1_S`, two shards, 21.27 GB on disk.
- Server: Unsloth Studio desktop backend in `--api-only` mode, `http://127.0.0.1:8888/v1`,
  OpenAI-compatible. `llama-server` runs with `--jinja`. It also exposes Anthropic
  `/v1/messages`.
- Ptah side: global custom provider **Unsloth Local** (`unsloth-local`), lane `openai`,
  base URL `http://127.0.0.1:8888`, models endpoint `http://127.0.0.1:8888/v1/models`.
  Ptah CLI instance **unsloth intern**, instance ID
  `pc-1f6b20e0-1340-4f12-82d2-70ae22b2b3cc`. The same served model ID fills all three tier
  slots (Sonnet, Opus, Haiku).
- The Ptah key is **inference-only**. Studio forces server-side tools off for that key
  (`backend/auth/authentication.py:486-494`): skills, memory writes, RAG, Python, terminal,
  MCP client, and model loads.

## Studio control plane (for Doc 2)

- MCP control plane at `http://127.0.0.1:8888/mcp/` with 23 management tools:
  `studio_status`, `list_models`, `load_model`, `unload_model`, `plan_load`, `chat`, `embed`,
  `datasets`, `run_recipe`, `start_training`, `list_training_runs`, `export_model`, `cancel`,
  `system_one` (`S/MCP.md:174-403`).
- It needs **Enable MCP** plus a **full-access key** (`sk-unsloth-...`). That key must stay
  behind a senior-only broker and must never reach the intern.
- Studio training is **SFT only** in the UI and MCP (`trainer.py:124`, `routes/training.py:502`).
  GRPO and DPO/ORPO exist in the Python library only, and do not fit 35B on 12 GB.
- GGUF LoRA trains directly on `UD-IQ1_S` and saves a Q8_0 GGUF adapter, served with `--lora`
  (`core/inference/llama_cpp.py:8583`). No merge and no requantization.
- Studio evaluation is **eval loss only** (`core/training/eval_dataset.py:11-36`). There is no
  BFCL, no lm-eval and no task grader. **Ptah must own evaluation.**
- Tool-call auto-healing is on by default (`auto_heal_tool_calls=True`), with opt-in
  `nudge_tool_calls=True` (`core/inference/passthrough_healing.py:4-6,46-66`).
- Data Recipes build synthetic datasets, exposed through MCP `run_recipe`.
- Qwen4 sampling defaults: `temp=1.0, top_p=0.95, top_k=20, min_p=0.0, presence_penalty=0.0`.
  Coding guidance lowers `temp` to `0.6`. Never use `temp=0` in thinking mode.

## Training feasibility (Doc 2 background)

- A 1,024-token GGUF LoRA pilot is feasible on this hardware. A 4,096-token run is a poor bet
  while Ptah stays busy. Estimate: 375 optimizer steps per epoch at 4k, 40–160 s per update,
  about 4–17 hours.
- Training needs exclusive GPU use: unload inference first, target 18–22 GiB available host RAM.
- Studio installs a separate Transformers 5.18.0 environment on the first GGUF training run.

## Existing episode data (the manual precedent)

`/home/abdo/projects/PtahCode/.claude-worktrees/feat-chat-stats-sidebar-compact-eaeb447d8f1a/.ptah/specs/TASK_2026_2492_b6ba/`

- `intern-ledger.md` (28 KB): hand-written by one senior session. Sections: scoring scale,
  training data, tool-use tracking, provenance, shared inputs, one block per attempt
  (what it did well, what the senior had to correct, how the run ended, feedback sent, tool
  use, scores), then a lessons block.
- `training-pairs.jsonl` (8 rows): each row is
  `{kind, variant, attempt, timestamp, bad:{tool, args_head, args_bytes, error, note},
  good:{tool, args, then?}, lesson}`.
- `make-training-pairs.mjs` builds the rows. `review.mjs` is the senior review gate.
- This is the shape Doc 2 must automate.

## Local transcript audit (Doc 2 background)

- `~/.claude/projects/-home-abdo-projects-PtahCode/`: 46 JSONL files, 108.39 MB, 14 session IDs,
  33,221 lines. 5,062 `tool_use` and 4,200 `tool_result` blocks, 74 with `is_error=true`,
  3,419 unique matched pairs. `Bash` is 61.3 percent of calls.
- `tool_result` sizes: p50 563 chars, p90 5,765, p99 199,658, max 671,386. Redaction and
  truncation are mandatory.
- Verdict store: `/home/abdo/.ptah/state/ptah.sqlite`. Table `skill_session_verdicts`
  (`session_id, workspace_root, intent, outcome, evidence_class, friction_map, routine,
  turn_count, lane, model, passes, degraded_reason, created_at, updated_at`) has **0 rows**.
  `skill_task_grades` 8, `lane_outcome_records` 851, `skill_invocation_events` 240.

## Voice findings (Doc 1 background)

Source: `/home/abdo/projects/PtahCode/.claude-worktrees/research-cc-voice-release-gap-cc2264ddb079/.ptah/tmp/cc-voice-release-gap-findings.md`,
sections 3b and 3c.

### Reported transcript defects

Filler sounds ("آآآ"), repeated false starts ("سواء هنضيفها... أو"), misheard product names
("Anaslos" and "Unsupervised" for Unsloth, "فتاح" for Ptah, "MCB" for MCP), and mixed Egyptian
Arabic with English.

### The current path, speech to submitted prompt

| Step | Location | What happens |
|---|---|---|
| 1. Microphone opens | `pcm-capture.ts:49-51` | echo cancellation, noise suppression, auto gain |
| 2. Utterance ends | `vad.ts:28` | 700 ms silence hangover closes the clip |
| 3. Clip arrives | `command-voice-loop.ts:676` | `void this.onClip(clip)` |
| 4. Hands-free auto-send | `command-voice-loop.ts:677-682` | `startFinish(true)`, no review step |
| 5. Slot reserved | `command-voice-loop.ts:688-695` | the clip keeps its capture order |
| 6. Speech-to-text call | `command-voice-loop.ts:706-713` | `rpc.call('voice:transcribe', clip, { timeout: 30_000 })` |
| 7. Backend route | `voice-rpc.handlers.ts:170`, `:209`, `:858` | routed to the active provider |
| 8a. ElevenLabs request | `elevenlabs-client.ts:189-209` | the form carries only `model_id` and the audio file |
| 8b. Local request | `voice-worker-core.ts:134-145` | Whisper gets the audio and the model, nothing else |
| 9. Local clean-up (**seam A**) | `command-voice-loop.ts:731` | `filterTranscriptNoise(transcript.trim())` |
| 10. End-phrase split | `command-voice-loop.ts:733-734` | tap mode only |
| 11. Clip settles | `command-voice-loop.ts:736-742` | text enters the draft, caption shows it |
| 12. Draft text | `narration-draft.ts:49-63`, `:96` | plain concatenation of user text and filled clips |
| 13. Edit surface | `command-center-page.component.html:191` → `command-voice-loop.ts:914-918` | `draftEdit` bound to `editDraft` |
| 14. Finish (**seam B**) | `command-voice-loop.ts:804-834`, `:849-912` | `runFinish` reads `snapshot.text.trim()` at `:875` |
| 15. Submit | `command-voice-loop.ts:888` → `command-center-voice.service.ts:403` | `submitDraft` |
| 16. Send | `command-center-voice.service.ts:480-499` → `session-coordinator.ts:489` | `sendCommand`, then the coordinator send |

### What normalization exists today

Only `libs/frontend/command-center/src/lib/voice/transcript-noise.ts`, and it is English-only.

- `filterTranscriptNoise` (`:85-90`) removes bracketed audio-event tags (`:42-51`), music notes
  (`:19`) and standalone hesitation tokens (`:63-78`).
- The filler pattern `/^(?:u+m+|u+h+m*|e+r+m*|h+m+|m{2,}|mhm)$/iu` (`:22`) is Latin script only,
  so "آآآ" passes through untouched. The audio-event word list (`:8`) is English only.
- `splitNarrationEndPhrase` (`:107-116`) knows only "that's all" and "send it" (`:97`).
- There is no glossary, no product-name correction, no false-start removal, no language hint
  and no rewrite step.
- The speech-to-text request carries no `language_code` and no term biasing
  (`elevenlabs-client.ts:189-209`). The local Whisper call passes no initial prompt
  (`voice-worker-core.ts:134-145`).
- The findings say there is no one-shot model-call surface in the application. **That claim is
  wrong, and a later verification pass corrected it.** It is true only that no *voice* RPC
  exposes a single prompt-and-response call, and that `SessionTitleService`
  (`libs/backend/agent-sdk/src/lib/helpers/session-title.service.ts:46-53`, `:70`) renames a
  session without calling a model. These surfaces do exist:
  - `IBackgroundModelRunner` takes a prompt and returns text
    (`libs/backend/agent-sdk/src/lib/background-run/background-run.types.ts:106-111`, `:30`,
    `:87`).
  - `InternalQueryService.execute`, documented as "Run a one-shot query, waiting for a
    concurrency slot first"
    (`libs/backend/agent-sdk/src/lib/internal-query/internal-query.service.ts:101-115`).
  - `probeCustomProvider` posts a real OpenAI-compatible `v1/chat/completions` request through
    an injectable `fetchImpl`
    (`libs/backend/rpc-handlers/src/lib/utils/custom-provider-probe.ts:156-165`, `:279-301`).
- **A background model role registry also already exists.** `BackgroundRole = 'setup' |
  'memory-curator' | 'enhancement'` (`libs/shared/src/lib/providers/background-role-matrix.ts:11`),
  with admission (`libs/shared/src/lib/providers/background-admission.ts:120-150`), a renderer
  registry (`libs/frontend/chat/src/lib/settings/providers/provider-consumer-rows.ts:49-59`) and
  a live settings surface (`agents-routing-settings.component.ts:133-169`). The local model roles
  registry **extends** this. It is not a second registry.
- A `haiku` tier slot exists in provider configuration (`config-scope-rpc.handlers.ts:50`,
  `provider-rpc.schema.ts:16`), so a cheap tier is addressable.
- The curator budgets 120 s and 6 turns and shares a process-wide gate
  (`sdk-internal-query.curator-llm.ts:47`, `:88`). That rules the SDK runner out of a
  latency-sensitive hot path.
- The voice RPC is **not** registered in `register-shared-rpc-handlers.ts`. It is registered in
  `libs/backend/rpc-handlers/src/lib/host-profile/manifest.ts:576-581` and
  `apps/ptah-electron/src/di/phase-4-handlers.ts:175`. `voice-rpc.handlers.spec.ts:249` pins the
  method count at 14, so a new voice method must bump it.

### The three layers from the findings

- **Layer 1 = PR J (free, no latency): bias the recognizer.** Send `language_code` and a term
  list with each speech-to-text request. Files: `elevenlabs-client.ts:191-197`,
  `voice-worker-core.ts:139`, `voice-rpc.schema.ts`.
- **Layer 2 = PR K (free, no latency): extend the local filter to Arabic.** Arabic filler
  patterns (`آآآ`, `اااا`, `ممم`), Arabic end phrases ("خلاص", "ابعت"), a deterministic
  glossary map with word boundaries, and an adjacent-repetition rule. File:
  `transcript-noise.ts:8-116`.
- **Layer 3 = PR L (own task): the cheap-model rewrite.** A narrow RPC, for example
  `voice:refineTranscript { text, glossary, language }`, that returns JSON with `text` and
  `confidence`. **This design task designs layer 3.**

### Constraints the findings fix for layer 3

- **Latency.** Speech-to-text already has a 30 s timeout (`command-voice-loop.ts:710`), and
  text-to-speech takes 2.2–3.3 s per call on this machine. Target 300 ms median, hard cap near
  1.2 s, then submit the raw transcript unchanged. Reuse `getLatencyMarks`
  (`command-voice-loop.ts:336-338`) with a new mark kind.
- **Keep the raw transcript.** The draft is editable
  (`command-center-page.component.html:191`). The clip model already keeps per-clip text
  (`narration-draft.ts:15-23`), so a `rawText` field next to `text` is a small change.
- **Confirm before send on low confidence.** Tap mode sends deliberately, so showing the
  rewrite is enough. Hands-free auto-send (`command-voice-loop.ts:677-682`) leaves no review
  window, so a low-confidence rewrite must hold the draft for one explicit send. Holding is
  the safer default, because a wrong rewrite of a delegation instruction reaches a child
  session that edits files.
- **Cost gating.** Run the rewrite only while voice is active and only on a draft that is
  about to be sent. Never on an interim clip.
- **Failure path.** A refused, timed-out or malformed rewrite submits the raw transcript and
  records a degradation audit note, in the style of `command-voice-loop.ts:714-717`.

## Project glossary for the refiner

Ptah, Unsloth, MCP, Codex, CLI lane, skills, Nx, Angular, worktree, Qwen, LoRA, GGUF,
Command Center, subagent, Electron, renderer, Jest, ESLint.

## User decisions (answered after Doc 1 was first drafted)

These answers are binding for both documents.

1. **Model size: test both.** A benchmark step runs before any default model is chosen. It
   compares a roughly 0.6B and a roughly 1.7B instruct model through Ollama on CPU, and it
   measures p50 and p95 latency together with correction quality on a fixed set of the user's
   real spoken prompts. The set includes Egyptian Arabic mixed with English and these known
   mishearings: "Anaslos", "Anoslos" and "Unsupervised" for Unsloth; "MCB" for MCP; "فتاح" and
   "Bataj" for Ptah; "Quinn" and "coin" for Qwen; and stretched fillers such as "آآآ". The keep
   rule is the model that meets p95 at or below 800 ms with the best accuracy. Candidate Ollama
   model tags named in a document are **unverified** until the user confirms them.
2. **The 1.2 s hard cap is accepted.** The 300 ms typical target is unchanged.
3. **Spoken drafts only.** The refiner never runs on a typed draft, and no setting exists for
   typed drafts.
4. **The default language hint is auto-detect**, not a fixed dialect label. The setting stays so
   the user can pin a dialect later. The glossary and the session context still carry the project
   vocabulary.
5. **One settings place.** The refiner controls live under the existing Background models
   surface, with a short link from the voice panel. The provider and model pickers are never
   duplicated. One registry means one settings surface.
6. **The first version of the refiner supports local and OpenAI-lane routes only.** Two routes:
   Ollama through its OpenAI-compatible `/v1` endpoint, pinned to CPU, with an explicit model
   (`inherit` is not allowed), `keep_alive` set, thinking turned off, and a warm-up call when
   voice starts; and custom OpenAI-lane entries. **No Anthropic-lane providers and no OAuth
   subscriptions as refiner backends.** Besides the transport mismatch, this keeps the refiner
   clear of the subscription terms-of-service concern. The cloud tier becomes a later, optional
   phase with its own client design.
7. **The role-to-settings-key mapping must be exhaustive.** A `Record<BackgroundRole, ...>` or a
   `switch` with a `never` check replaces the two-way ternary in `readInheritedRoleModel`
   (`workspace-llm-resolver.ts:300-308`). A new role must never fall through to the memory
   curator's keys silently.

## User decisions for Doc 2 (answered 15 December 2026)

Decisions 1 to 4 are the user's answers to the open questions of the intern learning loop design.
Decisions 5 to 8 are defaults the user asked the design to choose, with the instruction to take the
most conservative or the smallest-scope option where the design is unsure. The same table, with its
section references, is the "Decisions of record" section of `intern-learning-loop-design.md`.

| # | Decision | Source and reason |
| --- | --- | --- |
| 1 | **Studio key: option A.** A system keyring is required. The broker starts only when `getStorageBackend()` returns `protected`. Training stays disabled until then, with a user-facing setup step and a refusal message that names the fix. | user |
| 2 | **Scoring: sample the senior scores.** Counted metrics on every replay episode. The four axes on a random subset of about 25 percent per arm, drawn with a fixed seed per evaluation. Promotion uses the counted metrics plus the sampled axes. | user |
| 3 | **Sequence length: start at 1,024.** 2,048 and then 4,096 only after a stable measured run at the previous length, measured by memory, swap and step time. | user |
| 4 | **GPU priority: no preemption.** The voice refiner stays on the CPU, and no intern cancel path is needed. | user |
| 5 | **Retention: 30 days for episode and payload files, a 90 day ceiling for a pinned file, 180 days for a pair row, no limit for an episode row, and a dataset that follows its adapter.** | design default. The files hold real arguments and real results, the rows do not, so the short limit falls on the sensitive class only and the metric history survives. |
| 6 | **Healing override: assume none exists.** Keep the manual server setting and the recorded flag. The broker uses a per-request field only when a Studio release reports one. | design default. The answer is outside this repository, so the conservative default is the behavior that already works. |
| 7 | **Renderer scope: minimal per phase.** Each phase ships only the surface its own step needs. The complete ledger view becomes an optional later phase. | design default. Smallest scope. The loop runs without a ledger view, and a view built before the data settles would be rebuilt. |
| 8 | **Benchmark and headless capture: stays off.** The recorder is bound in the Electron composition root only, for the life of the design. | design default. Binding it in the benchmark container would make the benchmark write to the shared database, which changes its isolation for no measurement gain. |

## Rules both documents must hold

- Electron first (`apps/ptah-electron`), renderer stays `apps/ptah-extension-webview`.
- Respect the Nx library boundaries and the dependency graph. No circular dependencies.
- Each document contains: components and data flow with an ASCII diagram, what exists today
  versus what is new with `file:line` references, phased delivery as separate pull requests,
  risks, and open questions for the user.
