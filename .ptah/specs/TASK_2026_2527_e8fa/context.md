# TASK_2026_2527_e8fa — Gemini Decision as a first-class decision-model endpoint

Parent epic: TASK_2026_2517_aee2 (router second brain). Branch `feat/gemini-decision-endpoint` from `main`.

## User request (2026-12-18)

- Add Google Gemini Decision 2 (`gemini-decision-2`) as a first-class decision-model endpoint, set up like Ollama Cloud.
- Reuse the Gemini API key that the app already stores for the `gemini-api` connection.
- Investigate its capabilities and enhance our scoring with its use cases (see research report).

## Inputs

- `research-gemini-decision.md`: wire contract (AI Studio `POST /v1beta/decisions`, `x-goog-api-key`), ranked scoring ideas.
- `code-map.md`: touch points with file:line and a two-owner batch split.

## Plan (PR A — endpoint)

Fixed selection `{ kind: 'gemini-decision', model: 'gemini-decision-2' }`. Connection ID `gemini-api`; key storage slot `antigravity` (unchanged). The native key editor in the connection drawer stays the only writer.

| Batch | Owner | Write set | Acceptance |
| --- | --- | --- | --- |
| A | backend lane | `libs/shared`, `libs/backend` (+ Electron remote-response fixtures) | New kind in both selection unions and schemas; fixed Google destination; `x-goog-api-key` transport; Gemini request/response adapter normalized to the existing answer shape (choice, optional confidence/probabilities, usage); dispatched in decision-caller and in the failure classifier path; status from key presence (probe `none`); missing key blocks calls; key goes only to the Google host; unit tests |
| B | UI lane | `libs/frontend` (+ Electron design-preview fixtures) | Decision-model row option next to Ollama Cloud; fixed model; remote-data disclosure; setup opens the `gemini-api` connection drawer Credentials tab, with Connections fallback; specs |

Coordinator: inner loop, review, Electron visual check of the settings row (both themes), commit, PR.

## Deferred (needs user OK)

Scoring ideas 1 (normalized confidence + probabilities in band; fixes raw 0.5 gate that never fires at N=2), 2 (`noul` failure classification), 5 (task type and depth in the same call). Ideas 3, 4, 6 later, advisory first.
