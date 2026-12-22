# Dashboard sample data (V1)

`dashboard-data.json` is one valid `ProjectState` (schema version 1) for the example
"paid community platform". It is sample data for the design check. Both dashboard looks
read this file and nothing else. Do not invent numbers. A number that Ptah estimates sits
in `scoreNow`, `scoreLater`, `deadline.weeks`, or the roadmap weeks, and the text around
it says "estimate".

Checked: parses with `ProjectStateSchema`, no `missing` rows in `listSimpleViewTerms`,
size about 41,000 characters (limit 96,000).

## Fields and what each visual reads

| Visual | Reads |
| --- | --- |
| Header: what am I building | `title`, `summary`, `facts` (`value`, `source`, `quote`), `groups` |
| Progress track | `stage.index` of `stage.total`, `stage.label`, `status` ("waiting" = needs the user) |
| Needs me now | `decisions` with `status` "open" or "deferred", `questions` with `answer` null |
| Risks to time and money | `risks` (`kind`, `level`, `why`, `decisionId` links to a decision) |
| System map (hero) | `parts`: `class` (build, adopt, outside), `color` slot, `glyph`, `grid` {col,row}, `talksTo` (edges), `included` false = optional and off |
| Part detail (Simple) | `parts[].simple` (what, meaning, why, example) |
| Part detail (Learn more) | `parts[].learn` (explain, compare, mistakes, ask) |
| Build-path overlay on the map | `parts[].pathMap.supabase / convex / custom` (`how`: covered, partly, custom, gap; `note`) |
| Decision comparison | `decisions[].options`: `scoreNow` against `scoreLater` (1 to 5, estimate), `costNow`, `costLater`, `recommended`, `simple` {label, meaning} |
| Costly marker | `expensive`, `expensiveAfter` ("first-users"), `blocksStage` |
| Decision status | `status` ("open", "deferred", "decided") and `answer` (only when decided) |
| Build-path comparison | decision `build-path` (`kind`), options `supabase`, `convex`, `custom`: `profile` {cost, limits, lockIn, leave}, `examples` |
| Timeline | `roadmap[]`: `startWeek`, `endWeek`, `label`, `weeks` (text), `items`, `paths` (item shows only on those paths; no `paths` = all) |
| Deadline marker | `deadline.weeks` (12) drawn on the week axis; items past week 12 are the optional features |
| Optional features | `features[]`: `included` (all off), `partIds`, `roadmapItemIds` |
| Journeys as step paths | `journeys[]`: `steps[].label`, `steps[].partId` (links a step to a map part) |
| Data ownership view | `entities[]`: `ownerPartId` (group by owner), `relatesTo` (links between entities), `note` |
| Terms | `terms[]`: dotted-underline words that open `plain` |

## Contents

- Stage 3 of 6, "Choosing how to build it", status `waiting`, deadline 12 weeks.
- 4 risks: tax (money, high), the 12 weeks (time, medium), platform cost (money, medium), sign-in (time, low).
- 10 parts: 5 build, 3 adopt (identity, billing, notifications) and 2 outside (files, payment provider). Events is optional and off.
- 7 decisions: build-path (open), tenancy (open), legal-seller (open), auth (deferred), payments (deferred), datastore (deferred), deployment (decided: one program).
- 3 questions, 2 answered and 1 open (the platform fee).
- 13 roadmap items on a 12-week core plus path-specific items and optional features after week 12.
- 2 journeys, 8 entities, 4 optional features, 13 terms.

## Rules for the visuals

- Show "estimate" wherever a score, a week count or a cost text is shown.
- Platform names appear only in the `build-path` decision (and as the path keys `supabase`
  and `convex`). Price and limit lines were read on 2026-12-22. Show "check current terms".
- Anything marked "not confirmed" in a profile line must stay visible as "not confirmed".
- The tax decision carries "Ptah gives no tax or legal advice". Keep that line visible.
