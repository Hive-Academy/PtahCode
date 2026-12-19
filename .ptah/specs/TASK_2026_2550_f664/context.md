# Read System One confidence on its own scale

## Symptom
With `ollama-cloud:clef-2:35b-a3b-cloud`, two real `ptah_route_decide` calls
(5e002094, 00e88ccc) rejected the proposal with confidence 0 and `low-confidence`.

## Cause
Commit e966eec229 (TASK_2026_2528_9e14) rescales every reported confidence with
`(N * c - 1) / (N - 1)`. That is right for Gemini, which reports the top
probability. It is wrong for System One servers, whose value is already rescaled:
- Ollama: `1 - H(p) / ln(N)` (https://docs.ollama.com/api/systemone)
- TypeSafe Jev: `(N * p_max - 1) / (N - 1)` (https://docs.typesafe.ai/confidence)

So each value below `1 / N` became 0. The probability map was also discarded,
because the validator required `confidence` to equal the top probability.

The raw responses of the two calls were not logged. The cause follows from the
code and the published formulas, not from a captured response.

## Fix
- A valid probability map decides, with the same lift formula for each provider.
- Without a valid map, a System One confidence is compared as reported.
- Gemini and the flat structured failure answer convert their raw probability first.
- `CONFIDENCE_THRESHOLD` stays at 0.5. A missing confidence stays null.

Effect beyond the gate: Ollama and Jev maps now also reach the weighted lane pick
of TASK_2026_2528_9e14, as Gemini maps already did. That design is unchanged.

## Review
Approved with two moderate findings. A map rounded to four decimals was still
discarded: fixed. The wider effect above was undocumented: documented and tested.
Not changed: old false zeros stay in the stored mean confidence, which no routing
decision reads.

## Open
Live proof needs the fixed build, or `OLLAMA_API_KEY` for `system-one.live.spec.ts`
with `PTAH_LIVE_DECISION_MODEL=clef-2:35b-a3b-cloud`. It prints `DECISION_LIVE_GATES`.

The local PtahCode Review output held three minor findings that it did not publish
(verification ran out of budget). Two described one defect: a negative flat confidence
became 0 and could be accepted with a valid map. Fixed and tested. The third: without
a valid probability map, the reason text called the System One concentration a "model
probability". Fixed and tested: that value is now labeled "model confidence", and
"model probability" is used only when a valid map supplied the value. The gate did not change.
