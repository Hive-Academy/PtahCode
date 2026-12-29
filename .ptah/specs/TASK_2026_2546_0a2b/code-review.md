# Code logic review

Independent review of `52816ec6a2..8edd5e87da`. Verdict: REVISE. No blocking finding.

| ID | Severity | Finding | Result |
| --- | --- | --- | --- |
| S1 | Serious | An identical spawn within 120 s replayed the dropped pin after the user named the lane | Fixed: such a replay is no longer valid |
| S2 | Serious | Conflict and review-comment prompts of git-ui were recorded as typed text | Fixed: provenance is a required argument of the sender |
| M1 | Moderate | File names and paths (`CLAUDE.md`, `src/codex/`) counted as a mention | Fixed in the matcher |
| M2 | Moderate | The team builder and new-project messages mixed generated text into the recorded text | Fixed: only the user's own field is recorded |
| M3 | Moderate | A refusal after a dropped pin did not name the pin | Fixed |
| m1 | Minor | Repeated resolution had no limit | Fixed: one retry, then a refusal |
| m2 | Minor | A refusal event was counted when the router chose the same lane | Fixed |
| m3 | Minor | A resume record with an unknown CLI fell back with the caller's lane | Fixed: refused |

## Accepted limits, worse than the plan describes
- A trusted resume does not check which session owned the lane. A session that has the CLI
  session ID of another lane can continue that lane with a new task. Follow-up.
- `preferences.prefer` adds 12 points, so it can decide between close lanes. Follow-up.
- `cursor` and `pi` are also ordinary words, so ordinary text can name them.
- `Codex/Gemini`, written with a slash, names neither lane.

## Second review: APPROVED at 03a26c135b
- All findings above are closed. Remote access keeps `origin` and `authoredText`, and the
  Electron marker is registered before its only reader. Both answers come from reading the code.
- New minor finding, fixed after the review: an identical retry could start a second lane when
  the router had already chosen the lane that the user then named.
- A remote browser page loaded before the update sends no provenance, so its generated text
  counts as typed until the page is reloaded.

## Third review: REVISE at 7ca8b00783, fixed
- Moderate: the same-lane replay also covered a pin with a model, effort, tier, connection,
  account or stored route. The retry then kept the router's values. Now only a lane-only pin
  replays.
- CI: the degradation audit flagged two silent catches. The chat recorder now logs a warning.
  The gateway already logged one.
