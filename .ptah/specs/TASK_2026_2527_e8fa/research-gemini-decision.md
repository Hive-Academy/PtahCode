# Research Report - TASK_2026_2527_e8fa: Gemini Decision 2 (`gemini-decision-2`)

Date of research: 2026-12-18. All external pages were fetched on that date. Google pages carry no
publication date in the fetched text; the model announcement is dated 2026-12-15 by the task brief
and by secondary coverage.

## Question

- Decision this supports: whether and how to add a native Google Decisions adapter to the
  lane-routing decision-model layer, and which scoring enhancements to build on it.
- Question: What is the exact wire contract of Gemini Decision 2, and which documented use cases
  improve our lane scoring?
- Bounds: no live call was made (no API key used). OpenCode and LangChain pages were not
  investigated. Batch and Vertex-specific quota numbers were not found.

## Answer

Build a thin native adapter for `POST https://generativelanguage.googleapis.com/v1beta/decisions`
with the `x-goog-api-key` header. Our `/v1/systemone` client cannot reach Google directly: the
body uses `input` not `state`, `noul` not predicate, and the response has no `model` field and a
different `usage` shape. The cheapest high-value win is using the returned `confidence` and
`probabilities` (we already model both as optional) to gate model refinement. Per-N calibration
is required because choice confidence is `p_max`, which is at least 1/N.

## Evidence

| Claim | Source | Date | Verified how |
| --- | --- | --- | --- |
| AI Studio endpoint is `POST https://generativelanguage.googleapis.com/v1beta/decisions`; auth header `x-goog-api-key`; `Content-Type: application/json` | https://aistudio.google.com/docs/decisions-api | undated | read the page |
| Reference page lists `POST /v1beta/decisions`, marked Beta; "Evaluates a batch of structured decision questions against a shared input" | https://aistudio.google.com/api-reference/decisions | undated | read the page |
| Vertex endpoint `POST https://aiplatform.googleapis.com/v1beta1/projects/PROJECT_ID/locations/global/decisions`; US/EU multi-region hosts `aiplatform.us.rep.googleapis.com` / `aiplatform.eu.rep.googleapis.com`; `Authorization: Bearer $(gcloud auth print-access-token)`; `v1` and `v1beta1` both served | https://docs.cloud.google.com/gemini/platform/models/capabilities/decisions/developer-guide | undated | read the page |
| Request: `model`, `input` (string, single block, or array of `text`/`image`/`audio`/`video`/`document` blocks), `questions` map | AI Studio docs page above | undated | read the page |
| Media block: `data` (base64) or `uri`, plus `mime_type`, optional `resolution`; Vertex also accepts `gs://` and http(s) URLs; `ultra_high` only on `image` | AI Studio docs; Vertex developer guide | undated | read the pages |
| Question keys `[A-Za-z0-9_-]+`, max 64 chars; 1 to 1,000 questions per request, bounded by the 262,144-token window shared by input and questions | AI Studio docs; Vertex overview https://docs.cloud.google.com/gemini/platform/models/capabilities/decisions | undated | read the pages (two sources agree) |
| `choice`: `criteria` object option-id to description, 2 to 255 options, option key max 128 chars / 512 bytes, no control chars or edge whitespace | AI Studio docs; reference page | undated | read the pages |
| `score`: `criteria` string array, 2 to 255 levels (2 to 10 recommended), index i = numeric value i | AI Studio docs; reference page | undated | read the pages |
| `noul`: `criteria` optional, object with optional `true_description` / `false_description` (reference page); AI Studio docs say criteria "not used" for noul | reference page vs AI Studio docs | undated | read; sources differ slightly |
| `instructions` required, text only: string, content block, or array of `{type:"text", text}` blocks | reference page | undated | read the page |
| Response: `answers` keyed by question key; `usage`; `prompt_feedback` | reference page | undated | read the page |
| ChoiceAnswer: `type`, `choice` (highest-probability option), `probabilities` (option to [0,1], sums to 1), `confidence`. NoulAnswer: `type`, `noul` (P(true)), `confidence`. ScoreAnswer: `type`, `score` (sum of k*p_k), `probabilities` (level index to p), `legend`, `confidence` | reference page; Vertex overview | undated | read the pages |
| Confidence: noul = max(noul, 1-noul), range [0.5,1]; choice = p_max, range [1/N,1]; score = spread-aware clustering measure in GD2 (p_max in GD1) | Vertex overview; AI Studio calibration note | undated | read the pages |
| Usage fields: `total_input_tokens`, `initial_input_tokens`, `input_tokens_by_modality`, `total_cached_tokens`, `total_output_tokens` (always 0), `total_thought_tokens`, `total_tokens`, etc. There is no `input_tokens` / `output_tokens` field | reference page; AI Studio docs | undated | read the pages |
| No `model` field is documented in the response | reference page (absence) | undated | inferred from absence |
| Safety block: Vertex returns success with empty/omitted `answers` plus `prompt_feedback.block_reason`; AI Studio docs say HTTP 400 with `error.code` in `safety`, `prohibited_content`, `blocklist`, `image_safety`, `content_blocked`; reference page says empty `answers` | Vertex guide; AI Studio docs; reference page | undated | read; the three pages disagree |
| Limit/key validation failures return HTTP 400 | AI Studio docs | undated | read the page |
| Vertex errors: 400 INVALID_ARGUMENT (e.g. `models/` prefix, over 100 media URIs), 403 PERMISSION_DENIED, 404 NOT_FOUND, 429 RESOURCE_EXHAUSTED | Vertex developer guide | undated | read the page |
| Free tier for `gemini-decision-2`: 200 RPM, 50,000 TPM, 10,000 RPD. Tier 1: 4,500 RPM / 3M TPM / 150,000 RPD. Tier 2: 15,000 RPM / 12M TPM / unlimited RPD. Tier 3: 90,000 RPM / 60M TPM / unlimited RPD | https://aistudio.google.com/docs/rate-limits | undated | read via fetch summarizer; one source, not cross-checked |
| Tiers come from billing qualifications; the page does not mention a Google AI Ultra subscription | same page | undated | read; absence only |
| Pricing $0.10/1M input, $0 output; shared input billed once per request; free tier in AI Studio | https://blog.google/innovation-and-ai/models-and-research/gemini-models/gemini-decision-2/ | 2026-12-15 | read the post |
| Not supported: Batch API, context caching, Flex/Priority inference (AI Studio); on Vertex also tools, thinking, CMEK, single-region | AI Studio docs; Vertex overview | undated | read the pages |
| Calibration notes: GD2 noul covers full [0,1] (GD1 clipped to [0.01,0.99]); recalibrate thresholds per question type; adding/removing sibling questions can shift numbers slightly; use the same batch shape in production | AI Studio docs, calibration migration | undated | read the page |
| OpenRouter: `POST https://openrouter.ai/api/v1/decisions`, `Authorization: Bearer`, body uses `state` (not `input`), model `google/gemini-decision-2`; errors 400/401/402/403/404/429/502 | https://openrouter.ai/google/gemini-decision-2 | undated | read the page |
| LiteLLM serves both `POST /v1/decisions` (OpenAI format: `input`, question array, `predicate`) and `POST /v1/systemone` (`state`, `noul`/`choice`/`score`/`box`, questions object) for `gemini/gemini-decision-2`; clients send a LiteLLM key; max 128 questions on `/v1/decisions`; PDFs not mapped | https://docs.litellm.ai/docs/decisions | undated | read the page |
| Observed latency (third party): median 140 / 150 / 205 ms for 1 / 10 / 50 questions; p90 267 ms at 2 questions; 429 under shared capacity on Vertex pay-as-you-go | https://computingforgeeks.com/gemini-decision-2-api-test/ | undated | read; third-party, not verified |
| Our client sends `authorization: Bearer`; our result schema requires `model` and a strict `usage` of `input_tokens`/`output_tokens` | system-one.client.ts:199; system-one.schema.ts:119-130 | repo | read the code |
| Our `CONFIDENCE_THRESHOLD = 0.5`, `CLOSENESS_BAND = 5` | routing-constants.ts:77, 216 | repo | read the code |

## Part 1 - Wire contract

### Endpoint, method, auth

| Item | Gemini Developer API (AI Studio) | Vertex / Gemini platform (Preview) |
| --- | --- | --- |
| URL | `POST https://generativelanguage.googleapis.com/v1beta/decisions` | `POST https://aiplatform.googleapis.com/v1beta1/projects/{PROJECT}/locations/global/decisions` |
| Auth | `x-goog-api-key: <key>` | `Authorization: Bearer <gcloud access token>`; `X-Goog-User-Project` with user credentials |
| Key type | Standard AI Studio Gemini API key: the docs show `$GEMINI_API_KEY`; the free tier row confirms keys on the free project work | OAuth token, role `roles/aiplatform.user` |
| Priority | Not supported | Header `X-Vertex-AI-LLM-Shared-Request-Type: priority` |

- Google AI Ultra subscription: UNKNOWN. The rate-limit page ties tiers to billing history and does
  not mention subscriptions. Assume it grants nothing for the API. Smallest experiment: check the
  AI Studio billing page of an Ultra account.
- Query-param auth (`?key=`): UNKNOWN for this endpoint (not documented; Gemini REST generally
  accepts it, but that is inference, not evidence).

### Request JSON (AI Studio)

```json
{
  "model": "gemini-decision-2",
  "input": "string | block | [ {type:'text',text}, {type:'image',uri|data,mime_type,resolution?}, ... ]",
  "questions": {
    "<key [A-Za-z0-9_-]{1,64}>": {
      "type": "choice",
      "instructions": "text only (string or [{type:'text',text}])",
      "criteria": { "o1": "description", "o2": "description" }
    },
    "<key>": { "type": "noul", "instructions": "...", "criteria": { "true_description": "...", "false_description": "..." } },
    "<key>": { "type": "score", "instructions": "...", "criteria": ["level 0 text", "level 1 text", "level 2 text"] }
  }
}
```

Notes: `model` is the bare id, no `models/` prefix (Vertex rejects the prefix; AI Studio behaviour
for the prefix is UNKNOWN). Multimodal: `image`, `audio`, `video`, `document` (PDF); media needs
`mime_type`; inline limit 100 MB total (50 MB for PDFs), external URI 15 MB each; Vertex caps 100
media URIs.

### Response JSON

```json
{
  "answers": {
    "phase_a": { "type": "choice", "choice": "o2", "probabilities": { "o1": 0.18, "o2": 0.72, "o3": 0.10 }, "confidence": 0.72 },
    "is_infra": { "type": "noul", "noul": 0.91, "confidence": 0.91 },
    "quality": { "type": "score", "score": 2.3, "probabilities": { "0": 0.0, "1": 0.2, "2": 0.5, "3": 0.3 }, "legend": { "0": "..." }, "confidence": 0.8 }
  },
  "usage": { "total_input_tokens": 1234, "input_tokens_by_modality": [{ "modality": "text", "tokens": 1234 }], "total_output_tokens": 0, "total_tokens": 1234 },
  "prompt_feedback": { "block_reason": "safety", "block_reason_message": "..." }
}
```

The JSON values above are illustrative; only the field names and types are documented. The
`prompt_feedback` object appears only when blocked.

### Limits, errors, rate limits

- Questions per request: 1 to 1,000 (AI Studio, Vertex). Choice options: 2 to 255. Score levels:
  2 to 255. Context: 262,144 tokens shared by input and questions. JSON depth 100.
- Free tier (AI Studio): 200 RPM, 50,000 TPM, 10,000 RPD. Paid tiers listed in Evidence.
- Errors: AI Studio 400 for limit/key validation and safety; Vertex table above. Full AI Studio
  error body shape: UNKNOWN (only `error.code` values for safety blocks are documented).
  429 behaviour on AI Studio: UNKNOWN (reported only for Vertex shared capacity).
- Health/probe: `GET https://generativelanguage.googleapis.com/v1beta/models` exists in the Gemini
  API reference. Whether it lists `gemini-decision-2` and its `supportedGenerationMethods`: UNKNOWN.
  A key-less decision-specific probe does not exist; a one-question call costs a few input tokens.
  Our current prober POSTs `{}` and discriminates by status; on Google that would return 400 for a
  valid key and 400/403 for a bad key, which needs live verification before reuse.
- Batch: not supported. OpenAI-compatible `/chat/completions`: not supported (Vertex returns an
  error on `generateContent` and `chat/completions` for this model). Compatibility via gateways:
  OpenRouter `/api/v1/decisions` (`state`, Bearer) and LiteLLM `/v1/decisions` and `/v1/systemone`.

### Fit against our current contract

| Our code | Gemini native | Adapter work |
| --- | --- | --- |
| Body field `state` (object) | `input` (string or blocks) | Rename; serialise our compact state object as JSON text in one text block |
| `questions[k].type='choice'`, `criteria` map, `instructions` | Identical shape | None |
| Strict `.strict()` on the question | Fine | None |
| `Authorization: Bearer` (client.ts:199) | `x-goog-api-key` | New header strategy per target; keep the key-transport rule |
| `SystemOneResultSchema` requires `model: string` | No `model` in response | Make optional or inject from request |
| `usage` strict `input_tokens` / `output_tokens` | `total_input_tokens` ... | A separate usage schema; strict would reject every Google response |
| Outer object passthrough | Extra `prompt_feedback` is tolerated | Read `prompt_feedback.block_reason`; empty `answers` becomes `bad-output`/blocked, not retry |
| `keep_alive` Ollama-only | Not accepted | Already absent on remote calls |
| Our `/v1/systemone` path | Not served by Google | LiteLLM or an LiteLLM-style gateway serves it and accepts the same body, so a gateway needs no code, only Bearer auth |

Option summary: (A) native adapter; (B) route through a LiteLLM proxy (`/v1/systemone`, no code,
extra process, PDF not supported); (C) OpenRouter `/api/v1/decisions` (Bearer, `state`, 0%
markup claimed, EU routing unavailable). Option A is the only one that works with a bare AI
Studio key; B and C were checked from docs only.

## Part 2 - Enhancements, ranked

Cost basis: $0.10 per 1M input tokens, output free. A typical routing request is about 2,000 to
6,000 input tokens (8,000-char request cap plus roster), so one decision is about $0.0002 to
$0.0006. Free tier of 10,000 requests per day is far above one user's routing volume. Token
counts are my estimate from our caps (inferred, not measured).

### 1. Use `probabilities` and `confidence` as proposal confidence and to gate refinement (rank 1)

- Input: no change; the existing `choice` question per phase.
- Mapping: `confidence` is `p_max` (range [1/N,1]). Map to `proposalConfidence` after
  normalising: `(p_max - 1/N) / (1 - 1/N)`. Use the full `probabilities` map, not only `choice`,
  to move every in-band candidate: add `w * (p_i - 1/N)` inside the closeness band instead of only
  promoting the single `choice`. Skip refinement when the normalised value is below a calibrated
  threshold.
- Important: our `CONFIDENCE_THRESHOLD = 0.5` is applied to raw confidence. For N=2 the raw value
  is always at least 0.5, so the gate never fires; for N=8 a value of 0.5 is a strong signal.
  Calibration per N is required (Google says the same: recalibrate on labelled traffic).
- Benefit: avoids acting on a near-uniform answer; lets the model break ties softly. Risk: mis-set
  thresholds; sibling-question numeric shifts (Google's note) so keep batch shape stable. Cost:
  none beyond the call already made.

### 2. `noul` for failure classification (rank 2)

- Input: failure text already sent to the classifier (fixed field set), as shared `input`.
- Questions: one `noul` per class, e.g. `infra` ("Did this fail because of provider or
  infrastructure, not the lane's capability?"), `rate_limit`, `auth`, `capability`. Instructions
  phrased affirmatively (Google guidance).
- Mapping: P(infra) above threshold means do not penalise the lane's outcome record and do not
  count toward capability stats; P(capability) above threshold counts as `failed`. Between
  thresholds, record as unclassified. Today we use one `choice` over five classes with a 0.5
  threshold; independent `noul` questions give calibrated per-class probabilities and allow
  multi-label cases. Replacing `choice` with 5 `noul` is optional; keep `choice` as fallback.
- Benefit: fewer false capability penalties from outages. Risk: untrusted failure text can inject;
  keep deterministic checks (HTTP status, limit state) first (Google best practice). Cost: about
  $0.0001 per classification.

### 3. `score` rubric questions as outcome evidence for deliverables (rank 3)

- Input: lane deliverable summary plus the task request (cap each; no secrets), up to 256K tokens
  allowed, but send a bounded excerpt (for example 20K tokens, about $0.002).
- Questions: `score` with 4 levels (0 wrong or empty, 1 partial, 2 acceptable, 3 meets the brief);
  optional second `score` for "followed instructions and scope" and a `noul` "does the diff
  contain unrequested changes".
- Mapping: expected `score / maxLevel` becomes a soft outcome in `[0,1]` stored beside
  delivered/failed (a new `graded` figure), not a replacement. Only accept a grade when
  `confidence` is above a calibrated bar; otherwise store nothing. Feed into `pastOutcomes` as a
  weighted delivery rate.
- Benefit: fills the gap of no review verdicts. Risk: highest. Score confidence is a spread-aware
  measure in GD2 and Google says it is model-specific and must be calibrated; an LLM grading a
  weaker model's output can be biased; judging our own deliverables requires privacy review for
  code leaving the machine. Do not gate routing directly on it at first; log and compare against
  human review for 2 to 4 weeks (Google's guidance to threshold on labelled traffic).

### 4. One-request rerank of all candidate lanes (rank 4)

- Input: request plus all roster entries as one `choice` question over all lanes (up to 255
  options), or one `noul` per lane ("Is lane X suitable?") to get independent probabilities.
- Mapping: use `probabilities` (choice) or per-lane P(true) as a feature that shifts score inside
  the closeness band, scaled like item 1. The `noul`-per-lane form avoids the sum-to-one effect
  and avoids a forced pick when none fits.
- Benefit: our per-phase questions are capped (`OPTIONS_PER_PHASE_CAP`, `PROVIDER_OPTION_LIMIT`);
  Google allows 255 options and 1,000 questions, so the shrink-to-fit logic could be relaxed.
  Risk: position bias in long option lists; sibling-question shifts (Google calibration note) when
  the roster changes size. Cost: the shared input is billed once, so adding questions is nearly
  free; about $0.0005 per decision.

### 5. Task-type and depth classification (rank 5)

- Input: the request text (already sent to pre-flight).
- Questions: `choice` for `task_type` and `depth` (what we do now via fixed criteria), batched into
  the same request as the lane phases so there is one round trip. `score` for depth (0 trivial to
  3 multi-day) gives a numeric `score` that can be thresholded rather than a label.
- Mapping: `task_type` choice sets `taskKind` for outcome lookup; low confidence falls back to the
  skill table (already supported: `PREFLIGHT_ANSWER_SOURCES`).
- Benefit: one call instead of two; 120 to 170 ms claimed. Risk: low. Cost: negligible.

### 6. Escalate-vs-fast-model and effort selection (rank 6)

- Input: request plus compact lane facts.
- Questions: `noul` "Does this task need deep multi-step reasoning or large-scale edits?"; or
  `score` with levels none/low/medium/high for effort.
- Mapping: P(deep) selects effort bucket (`ModelEffort`) and nudges toward higher-capability
  models; ties into `tier-effort-policy.ts`. This matches Google's "escalate to deeper reasoning"
  use case.
- Benefit: cost control on easy tasks. Risk: no outcome ground truth yet to validate; effort is
  confounded with lane choice in our outcome figures. Ship behind a flag in advisory mode only.

### 7. Skill ranking (existing) via `score` or `noul`-per-skill (rank 7)

- Today a `choice`. Switch to a `noul` per candidate skill ("Is this skill relevant?") to allow zero
  or many relevant skills, with one shared request text. Mapping: keep skills above a calibrated
  probability. Benefit: handles "none apply". Risk: more questions, small. Cost: negligible.

### 8. Long-context transcript review (not recommended now)

Google lists agent-transcript evaluation at 256K. For us this overlaps with item 3 and carries the
largest data-egress and cost exposure (one 200K-token call is about $0.02). Defer.

## Disagreements

- Safety-block behaviour: Vertex guide says HTTP success with empty `answers`; AI Studio docs say
  HTTP 400 with `error.code`; the reference page says empty `answers`. Adapter must handle both.
- `noul` criteria: reference page documents `true_description` / `false_description`; AI Studio
  docs say not used; OpenRouter says `true`/`false` keys. Send none, and put the polarity in
  `instructions`.
- Latency: vendor claim 120 to 170 ms; third-party median 140 to 224 ms, first cold call 779 ms.
  Use a 1.5 s budget (as our prober does) not a 200 ms one.
- Questions limit: Google 1,000; LiteLLM `/v1/decisions` 128. Applies only if proxied.

## Local consequences

- `decision-model/system-one.schema.ts`: add a Google wire schema (`input`, `noul`, `score`,
  `usage` with `total_*` fields, optional `prompt_feedback`); keep the existing schema for
  Ollama/Jev/LiteLLM. `choice` answer schema already tolerates `probabilities` and `confidence`.
- `decision-model/system-one.client.ts`: header strategy (`x-goog-api-key` vs Bearer), path
  `/v1beta/decisions`, treat `block_reason` as non-retryable.
- `decision-model.prober.ts` / `decision-model.probe.ts`: the `POST {}` probe discriminator needs
  re-checking against Google's 400/403 bodies. A cheaper alternative is `GET /v1beta/models`;
  its content is unverified.
- `reasons/confidence.ts`, `routing-constants.ts`: normalise confidence by option count before
  comparing with `CONFIDENCE_THRESHOLD`; this is a precondition for item 1.
- `failure-class/decision-model-failure-classifier.ts`: candidate for item 2.
- `pipeline/model-refine.ts` and `ranking/closeness-band.ts`: consume `probabilities` for item 1
  and item 4.
- Existing comment in `system-one.schema.ts` says routing must not gate on a `score` answer; items
  3 and 6 relax that, so the invariant must be changed explicitly if adopted.
- Privacy: payload allowlist (NFR Security) must be extended for items 3 and 8 because deliverables
  would leave the machine.

## Unknowns

- AI Ultra subscription effect on API access: UNKNOWN. Experiment: check billing page of an
  Ultra account.
- `GET /v1beta/models` listing of `gemini-decision-2`: UNKNOWN. Experiment: one curl with a key.
- AI Studio error body shape and 429 details: UNKNOWN. Experiment: send a malformed request and an
  over-limit burst against the free tier.
- Whether `model` is echoed in the response: not documented. Experiment: one live call.
- Calibration of `confidence` for our lane questions: UNKNOWN; needs labelled traffic.
- Free-tier numbers come from a single fetched page via a summarizer; verify on the page before
  relying on them.
- OpenCode, LangChain, Vercel AI SDK integration pages: not examined.

## Sources

- https://blog.google/innovation-and-ai/models-and-research/gemini-models/gemini-decision-2/
- https://aistudio.google.com/docs/decisions-api
- https://aistudio.google.com/api-reference/decisions
- https://aistudio.google.com/api-reference
- https://aistudio.google.com/docs/rate-limits
- https://docs.cloud.google.com/gemini/platform/models/capabilities/decisions
- https://docs.cloud.google.com/gemini/platform/models/capabilities/decisions/developer-guide
- https://openrouter.ai/google/gemini-decision-2
- https://docs.litellm.ai/docs/decisions
- https://computingforgeeks.com/gemini-decision-2-api-test/ (third party)
- Repo: libs/backend/lane-routing/src/lib/decision-model/system-one.schema.ts,
  decision-payload.ts, system-one.client.ts, decision-model.prober.ts; routing-constants.ts;
  reasons/confidence.ts; failure-class/decision-model-failure-classifier.ts. Note: the brief names
  `pipeline/model-call.ts` under decision-model; that path does not exist, and the pipeline
  modules are `pipeline/model-refine.ts` and `pipeline/phase-score.ts`.
