# implementation-plan.md — Gate 2 review

Verdict: APPROVED (pending user approval, required by the user for phases 4-5)
Author: codex CLI lane (software-architect). Reviewer: orchestrator, in-process (Claude family) — cross-side.

## Checked against user decisions
- D4 providers: OpenAI-compatible + native Voyage, Cohere, Jina (embed + rerank); Gemini deferred. Met (PR 5 "Native adapters").
- D5/D11 defaults: gte-modernbert-base (CLS, 768-d, q8) + gte-reranker-modernbert-base; idle 30 min. Met.
- D6 BYO covers memory and code index, one selection, separate namespaces. Met (one table per kind and space).
- D10 dedupe by (namespace, text_hash), shared across roots. Met; float32 first, int8 only as a measured experiment.
- Keys in main via AuthSecretsService with `embedding.` slot prefix (no SDK-auth restart). Met.
- Per-workspace hosted opt-in, no preselected consent; loopback exception with endpoint shown. Met.
- Fallback to local inside the existing deadline (search-deadline.ts), no deadline reset. Met.
- Re-embed migration resumable, governor-aware, with progress UI; both-theme Electron visual checks. Met.

## Notes for the user (lane-introduced, not blocking)
1. Local vectors stay current even when a workspace uses BYO, so fallback is instant. Cost: local CPU and disk keep running alongside the hosted index.
2. Rerank candidates drop from `limit*4` to `min(limit*2, 24)`, 512 chars each, for the 149M reranker CPU latency.
3. Hosted endpoints: HTTPS only, no redirects; LAN (non-loopback private) servers are rejected. An Ollama on another LAN machine would not be allowed.
4. First run downloads ~294 MB; re-embed of ~62.5k unique code texts + memory estimated 13-35 min in the background. Search keeps BM25/FTS during the rebuild.

## Open items
None blocking.
