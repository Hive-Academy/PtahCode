# Batches — P1 + P1b (PR 1)

Source of truth for each batch: `implementation-plan.md` § Batches. Executor: `frontend-developer` subagent (D13).

| Batch | Wave | Depends on | Status | Report |
|---|---|---|---|---|
| B1 Transcript filtering + draft model | 1 | — | COMPLETE (jest 43/43, lint ok; tsc errors only in command-voice-loop.ts:564,672 = expected B2/B4 landing errors owned by B6) | reports/B1.md |
| B2 Spoken normalization + status entries | 1 | — | COMPLETE (jest 37/37, lint ok; tsc only expected B6-owned errors) | reports/B2.md |
| B4 Coordinator + private status transport | 1 | — | COMPLETE (chat jest 8/8 + tsc ok; cc jest 39 pass / 5 expected fails: 4 capture-lock tests need B5/B6 voice API, 1 delegation narrate test needs B6 StatusNarration→text; B6 must turn all 5 green) | reports/B4.md |
| B3 Sentence playback lifecycle | 2 | B2 | COMPLETE (jest 23/23, lint ok; tsc only B6-owned errors) | reports/B3.md |
| B5 Mode persistence + renderer state | 2 | B1, B3, B4 | COMPLETE (store 27/27, app-state 164/164, core tsc ok; cc tsc only voice-loop errors) | reports/B5.md |
| B6 Voice orchestration + controller | 3 | B1–B5 | SPLIT — first agent stopped on budget after design (no edits); see reports/B6.md | reports/B6.md |
| B6a Voice loop rewrite (command-voice-loop.ts + spec) | 3 | B1–B5 | COMPLETE (jest 33/33, loop tsc clean, lint 0 errors + max-lines warning 784>700) | reports/B6a.md |
| B6b Controller + clock + integration specs voice-turn-loop / failure-and-fallback | 3 | B6a | COMPLETE (88/89; lib tsc 0 errors; accessibility-list.spec.ts:35 spies removed voice.mute → assigned to B10) | reports/B6b.md |
| B7 Header, duration, captions | 4 | B5–B6 | COMPLETE (30/30, lint ok; tsc only command-dock.component.ts:97 clearDraft = B9/B10 landing) | reports/B7.md |
| B8 Mic + output controls | 4 | B5–B6 | COMPLETE (37/37, lint ok; HUD replaced by mic + output controls, HUD tests ported; tsc only dock = B10) | reports/B8.md |
| B9 Draft composer + Work controls | 4 | B5–B6 | COMPLETE (19/19, lint ok; tsc only command-dock.component.ts = B10 landing) | reports/B9.md |
| B10 Dock + page integration (+ accessibility-list.spec.ts) | 5 | B4–B9 | COMPLETE (coordinator: verify --related 3/3 projects pass; lint+typecheck 6/6 pass; typecheck-templates pass) | reports/B10.md |
