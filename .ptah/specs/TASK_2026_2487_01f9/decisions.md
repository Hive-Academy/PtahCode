# Decisions — TASK_2026_2487_01f9

| # | Decision | Source / evidence | Reversible |
|---|---|---|---|
| D1 | Type FEATURE (program), depth Full for phases 4-5, Partial for phases 1, 2, 3, 6. | Request; context.md workstreams. No `Routing:` reminder present. | yes |
| D2 | Gate 0.1: lanes `enabled`, approval mode `lane-review` for docs; user approval still required before phases 4-5 implementation (user instruction). | User: "use our cli lanes heavily" (95% weekly Claude usage). `ptah_agent_list` 2026-12-16: codex room (8% weekly), antigravity Gemini 28%, grok/claude/llama code/unsloth unknown, kimi AT LIMIT (resets 2026-12-25). | yes |
| D3 | Implementers: codex for phases 1 and 2; grok for phase 3; antigravity (Gemini) for phase 4 research. Reviews: different family (antigravity/grok reviewing codex; codex reviewing others). Claude subagents only as fallback. | Lane limits above; user wants low Claude usage. | yes |
| D4 | BYO phase 1 providers: generic OpenAI-compatible `/v1/embeddings` (Ollama, LM Studio, OpenAI, Mistral, ...) plus native Voyage, Cohere, Jina adapters (hosted rerank). Gemini later. | User answer 2026-12-16. | yes |
| D5 | Default local model budget: medium (~300-600 MB), better quality than bge-small / MiniLM-L-6. Final IDs from research-report.md. | User answer 2026-12-16. | yes |
| D6 | BYO covers memory AND code index (one provider setting drives both, separate vector namespaces; hosted opt-in warns that code text leaves the machine). | User answer 2026-12-16. | yes |
| D7 | Code index uses the same embedder (`Xenova/bge-small-en-v1.5`); no separate code model found. Research confirms. | `ptah_grep` of model IDs in libs/ (only memory-curator embedder + settings key `memory.embeddingModel`). | yes |
| D8 | Branching: user restricts work to this worktree. Phases run on file-disjoint libs in parallel; each phase is committed on its own branch from origin/main (phase 1 on `feat/memory-models-byo-embeddings`, later phases on `feat/memory-models-p<N>-<slug>` created in this worktree), one PR per phase. | User: "one PR per phase", "work only in the existing worktree". | yes |
| D9 | Phase 1 keeps mmap_size 256 MiB (lane: no measurement supports a cut); revisit with phase 2 heap/RSS diagnostic. | phase1-report.md Decisions. | yes |
| D10 | Largest DB cost is code-index vector duplication across worktrees: 469,231 `code_symbols` rows in 10 live roots, only 62,526 distinct `text_hash`; `code_symbols_vec_vector_chunks00` = 1.25 GB. Fix in phase 4: key code vectors by (model namespace, text_hash) and share across roots; the re-embed migration builds the new table. Not in phase 1 (schema change). | Read-only queries on ~/.ptah/state/ptah.sqlite 2026-12-16. | yes |
| D11 | Phase 4 defaults from research-report.md: Alibaba-NLP/gte-modernbert-base (768-d, cls pooling, q8, 143 MB) for memory + code index; Alibaba-NLP/gte-reranker-modernbert-base (q8, 151 MB); total ~294 MB; Apache-2.0; works on installed @huggingface/transformers 3.8.1. Embedder idle window 5 -> 30 min. Spot-checked memory-graph.ts:35 (384), embed-batches.ts:43 (mean pooling), embedder-worker-client.ts:55 (5 min). Final approval with the plan at Gate 2 + user. | research-report.md (antigravity lane) | yes |
| D12 | Phase 6 gets no visual check: it changes only stores and services (retention and string sharing), no template, style or component file. Rendered text is covered by unit tests asserting the full text still reaches the view model. | git diff --name-only for phase 6; CLAUDE.md visual-check rule covers templates, styles, rendering components. | yes |

## D13 - Phases 4-5 approved
The user replied "Approved" to the plan and its four lane-introduced constraints (2026-12-16).

## D14 - Phase 4 branch is stacked on phase 1
Phase 4 edits the same persistence-sqlite files as PR #1887. The branch
feat/memory-models-p4-local-models starts from the phase 1 branch. The PR targets main and
contains the phase 1 commits until #1887 merges.
