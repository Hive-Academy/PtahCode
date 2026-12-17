# Stage A tool-call pilot dataset — summary

Goal: a first small "Stage A — tool calls" pilot dataset for LoRA-training the local
intern model (`unsloth/Qwen4-35B-A3B`), built from Claude Agent SDK transcripts,
reproducibly, with no product code touched and no GPU use.

Output (outside the repository, private data): `~/.ptah/intern-datasets/stage-a-pilot/`
(`train.jsonl`, `eval.jsonl`, `rejected.jsonl`, `manifest.json`, `samples_rendered.txt`,
plus a `work/` folder of intermediate files). None of that is committed; only the
scripts and this summary are.

## Pipeline (`scripts/`, run in order via `run_all.sh`)

1. `01_extract_segments.py` — walks every `*.jsonl` transcript under
   `~/.claude/projects/-home-abdo-projects-PtahCode*` (main project + all worktrees,
   including nested `subagents/agent-*.jsonl` files), reconstructs conversations, dedups
   `tool_use`/`tool_result` by id (keeping the last occurrence), and attaches the tool
   schemas seen in `api-request-shape` records. Only tool calls made by a `claude-*`
   model are kept (the project directory also holds intern-model and other-provider
   turns from multi-provider routing). **Simplification**: segments are reconstructed by
   file order rather than by walking the full `uuid`/`parentUuid` graph, since each
   transcript file already is one linear thread; documented here rather than hidden.
   Also writes a global tool-name → schema catalog used as a fallback in step 4.
2. `02_select_filter.py` — keeps only segments with a genuine user request (drops
   harness-injected wrappers like `<agent-report>`/`<task-notification>`), 1-6 tool
   calls, a non-empty final answer, and every call's schema available. Drops any
   segment with a Bash call doing `cat`/`grep`/`find` or a heredoc. Tags
   error-recovery and dedicated-tool (`Read`/`Edit`/`Write`/`Glob`/`Grep`/`ptah_grep`/
   `ptah_read_symbol`) segments and keeps them all; downsamples plain-Bash segments to
   at most 25% of the pool, seeded for reproducibility.
3. `03_intern_pairs.py` — converts the intern correction ledger's "good" calls into
   10 small Stage A examples (short hand-written instruction + the real good call +
   a short synthetic result/answer, since the ledger has no real preceding user turn),
   and the "bad" calls into `rejected.jsonl` (chosen-vs-rejected preference pairs for
   later preference-tuning work). **Discrepancy from the task brief**: the brief said
   the ledger has "21 lessons"; it actually has 10 tool-call rows + 2 artifact rows. All
   10 usable tool-call rows were used.
4. `04_redact_cap.py` — converts to OpenAI/Qwen chat format (`messages` with assistant
   `tool_calls` whose `arguments` is a JSON string, and `role: "tool"` results; `tools`
   as `{type:"function", function:{name, description, parameters}}`, limited to the
   tools actually called in that conversation). Redacts emails, Bearer/JWT tokens, API
   keys, and high-entropy strings at the string-leaf level (so JSON structure survives),
   normalizes the repo root to `/workspace`, and caps each tool result at ~3,000 chars
   (head + tail + a `[truncated N chars]` marker). Tool-call *arguments* are never
   truncated — an example whose arguments serialize over 4,000 chars is dropped instead.
5. `05_validate.py` — drops any example whose arguments don't parse as JSON, don't
   satisfy the tool's schema `required` keys, or whose tool_call_ids don't exactly pair
   with a tool result.
6. `06_split_render.py` — splits by session into train/eval using a deterministic
   nearest-fit bin-packing (plain per-key hashing drifted far from 85/15 because one
   session alone had 16 of 155 examples); the 10 intern-correction rows are split by
   their own id since they don't share one real session. Writes `manifest.json`
   (counts, tool distribution before/after downsampling, source session ids, redaction
   counts, per-stage stats, known discrepancies), renders 3 train samples, and runs a
   final secret scan over every output file.

## Results (this run)

- 328 transcript files scanned, 90 sessions produced usable segments, 1,524 raw
  segments reconstructed.
- After selection/filtering: 162 transcript-mined segments + 10 intern-correction
  examples = 172 candidates; 17 dropped for over-long arguments; 155 valid examples.
- Final split: **132 train / 23 eval / 10 rejected** (155 conversations total, inside
  the requested 100-200 range).
- Tool distribution: Bash calls went from 2,224 (dominant) down to 90 after
  downsampling; `Read`, `Edit`, `Write`, `Glob`, `ptah_grep`, `ptah_read_symbol` and a
  range of MCP control-plane tools are represented. Full before/after counts are in
  `manifest.json`.
- Final secret scan (JWT / API key / Bearer token / email patterns) over `train.jsonl`,
  `eval.jsonl`, `rejected.jsonl`, and `manifest.json`: **0 hits** in all four files.
  24 emails were redacted during the pipeline itself (all the user's own, from git log
  output in Bash results); 0 JWTs, 0 API keys, 0 real Bearer tokens were found anywhere
  (one "bearer credential" English phrase was correctly *not* redacted — it has no digit
  and is not a token).
- Qwen chat-template rendering: **not attempted**. No `tokenizer_config.json` for a Qwen
  model exists offline in `~/.cache/huggingface/hub` (only the GGUF weights for
  `unsloth/Qwen4-35B-A3B-GGUF` are cached, no tokenizer files), and the task said not to
  download one. The 3 samples in `samples_rendered.txt` are rendered as raw
  `messages`/`tools` JSON instead, which still shows the tool and tool_call shapes.

## Design choices worth flagging

- Each tool call becomes its own assistant turn (assistant tool_call → tool result),
  even where the original transcript had several tool calls batched into one assistant
  message (parallel calls). This is simpler and still valid for the chat format, but it
  does not preserve "these calls were parallel" as a signal.
- A conversation's `tools` list is limited to the tools it actually calls, not the full
  ~34-tool list the live session had available — chosen to keep examples short, per the
  brief's "SHORT" requirement.
- `is_subagent` segments (from `subagents/agent-*.jsonl`) are treated the same as main
  sessions; a subagent's own first turn (its brief) is its "user" turn.
