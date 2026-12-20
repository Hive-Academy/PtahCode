# Context: usage and cost for API-key providers

State: backlog. Recorded only. Do not start without the user's request.

## User report

Usage of a provider through an API key does not show well on the Analytics page or in the chat stats sidebar.
The user expected Ptah to read and show it. The report does not name the provider. Ask for it first.

## First look (2026-12-19, code read only; nothing was run)

An API key has no plan window. It needs spend, tokens and an optional budget, never a percent of a limit.

Two stores receive usage from one sink (`register-lane-spend.ts`): the session store in SQLite, and the spend
ledger (`lane-spend-ledger.service.ts`, key `ptah.laneSpend.v1`). Analytics "Usage" is a separate path
(`analytics:spendSummary`). The plan-limit cards and the sidebar read only the ledger, through
`PlanLimitOwnerSnapshot.apiKeyUsage`.

| Provider | Spend path in plan limits |
| --- | --- |
| `anthropic` (direct key) | Yes, for the selected provider (TASK_2026_2426_e973) |
| `codex-api` | Yes, as one Codex home total, not per key |
| `gemini-api` | Yes, for a launch owner with a credential |
| `ollama-cloud`, `opencode-go`, `opencode-zen` | An owner is made, but `needsSpend` does not select it |
| Other key providers (`openrouter`, `z-ai`, `requesty`, `sakana` and more) | No. Discovery returns `provider-unsupported` |

Where the data is lost:

- Not stored in the ledger: `recordUsage` drops an event when `billingMode` is not `api-key`, when `ownerKey` is
  absent (one warning in the log), when `billable` is false, or when the source is `estimated`.
- Not attributed: `provider-session-usage-capture.ts:82` adds `ownerKey` only for `gemini-api`.
- Not read: `plan-limit-owner-discovery.service.ts` reads spend only in `apiKeyEntry`, `codexApiEntry` and the
  Gemini path (`needsSpend`, line 1093).
- Not shown, sidebar: `spendTiles` (`plan-limit-tiles.ts`) returns nothing when there is no recorded spend, so
  "no spend yet" and "not readable" look the same. The tile value is today's cost only. Tokens are not in the tile.
- Not shown, Analytics: the API card in `provider-limit-card.view-model.ts` is built for `gemini-api` and
  `codex-api`. Other owners use the older usage-only body.
- Unknown price: the event stays unpriced and must not show as $0.
- Budget: `ApiLaneSpend.budget` exists, but the ledger always returns `null`.

Not confirmed: which providers the SQLite store already records with tokens and cost, whether the Claude SDK route
sets `ownerKey` for a third-party key, and whether the user's case is one of the rows marked "Yes".

## Link to the Pi harness (TASK_2026_2549_3549)

Pi also needs cost per chat and a spend limit. Both tasks must use one source: the existing usage sink, with one
owner key per credential. Pi must not add a second cost store. Agree the budget field and its units
(micro-USD) before either task writes it.

## Acceptance criteria

Both surfaces:

1. Each provider that runs on an API key shows spend and tokens for today, 7 days and 30 days.
2. No percent and no limit ring shows for an API key. With a budget, the surface shows spend against the budget.
3. "No spend yet", "price unknown" and "not readable" are three different states. An unknown price is never $0.
4. Subscription sessions write no spend rows, and their plan limits do not change.
5. Two keys of one provider do not mix, or the surface says that the total covers all keys.

Analytics page:

6. Each API-key provider has a card in the layout selected in TASK_2026_2547_9da2, with input, output and cache
   tokens, requests, source and update time.
7. The plan-limit card and the Usage section show the same cost for the same provider and period.

Chat stats sidebar:

8. Dials and Bars show today's spend and tokens for the session's API-key provider. The open panel shows all periods.
9. The values update after a turn, with no restart.

Checks: tests at the sink, discovery and view-model levels, and Electron captures in both themes.
