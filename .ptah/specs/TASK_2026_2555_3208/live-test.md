# Live route test

## How to run

The spec is `libs/backend/lane-routing/src/lib/route-decide.live.spec.ts`. It is skipped by
default. One run makes about 18 real calls. Never write the key in a file of the repository.

```bash
export OLLAMA_API_KEY=... # from a private file, not typed into a chat
LOG=$PWD/.ptah/tmp/live.log
PTAH_LIVE_PROBES=1 PTAH_LIVE_ROUTE_LOG=$LOG PTAH_LIVE_TIMEOUT_MS=2500 npx jest \
  --config libs/backend/lane-routing/jest.config.ts --runInBand --coverage=false \
  --runTestsByPath libs/backend/lane-routing/src/lib/route-decide.live.spec.ts
node .ptah/specs/TASK_2026_2555_3208/decision-report.mjs $LOG
```

`PTAH_LIVE_DECISION_MODEL` selects another model. The log also holds each raw request and
answer. Use a new log file for each run.

## Baseline, 2026-12-19, `clef-2:35b-a3b-cloud`, 20 routes, 58 phases, 2500 ms

| Code                               | Decided by the model | No question | Low confidence | Median / worst call |
| ---------------------------------- | -------------------- | ----------- | -------------- | ------------------- |
| This branch only                   | 0                    | 38          | 20             | 458 / 925 ms        |
| With the confidence fix (PR #1943) | 1                    | 38          | 19             | 463 / 949 ms        |

"No question" is the cause `no-question` in the report, and "Low confidence" is `low-confidence`.

## Limits of the test

- **The test sends no past results.** `pastOutcomes` is always empty here. The app sends a
  delivery percentage and a sample count for lanes that have them. So this baseline shows
  the model with less evidence than in the app.
- **The test sends no lane facts and no strength hints.** `buildDecisionPayload` can add
  them to each criterion, but the simulated lanes supply none. All 20 questions had options
  with the same total of 60 and a sample count of 0.
- So this is the result for lanes with equal scores and no evidence. It does not show what
  the model decides in the app after the confidence fix. That is not measured yet.
- The lanes, limits and roles are simulated. `live-scores.json` holds invented scores. The
  baseline used other scores, so a new run does not give exactly the same numbers.
- The test does not use the decision guard or the Electron app.

## What the model gets now

A real request from this test. Each criterion is: executor index, total, limit state,
sample count.

```json
{
  "model": "clef-2:35b-a3b-cloud",
  "state": {
    "request": "Add end-to-end tests for the login flow",
    "taskType": "FEATURE",
    "depth": "Full",
    "legend": "Criteria: executor index, total (includes outcomes), limit state, sample count. Executors: lane, family, model. Past outcomes by lane/task kind: delivery %, sample count.",
    "availableExecutors": {
      "e1": ["codex", "codex", "gpt-6.3-astra"],
      "e2": ["codex", "codex", "gpt-6.2-sol"]
    },
    "pastOutcomes": {}
  },
  "questions": {
    "tests-1": {
      "type": "choice",
      "instructions": "Choose the executor for tests.",
      "criteria": {
        "o1": "e1 60 unknown 0",
        "o2": "e2 60 unknown 0"
      }
    }
  }
}
```

## Facts that can separate two near-equal lanes

This list is a proposal. No fact in it was tested. Give each fact per lane, model and task
kind, always with its sample count, and leave it out when there is no data.

1. Review pass rate: the share of runs approved in the first review.
2. First CI result: the share of runs where the first CI run passed.
3. Rework: the average number of revise rounds.
4. Similar past tasks: the result of the nearest tasks, with one short line for each.
5. Cost and duration: the median of successful runs.
6. Remaining limit: the share that is left and the reset time, not only `unknown`.

The ranking already uses some results in the total. Show the model facts that the total
does not contain, or the options stay equal for the model.
