# The real plan-limit data model

Read from the code, not invented. Every prototype from V2.1 onward follows
this shape. Source of truth:

| Fact | File |
| --- | --- |
| Window kinds, keys, the window record, owners | `libs/shared/src/lib/types/plan-limit.types.ts` |
| Window state union | `libs/shared/src/lib/utils/plan-limits/window-state.ts` |
| Antigravity family identity | `libs/backend/auth-providers/src/lib/quota/readers/antigravity-usage-window.ts` |
| Claude window mapping | `libs/backend/agent-sdk/src/lib/helpers/plan-limits/claude-rate-limit.mapper.ts` |
| Window clearing rules | `libs/backend/auth-providers/src/lib/quota/plan-limit-ledger.rules.ts` |
| Renderer projection, group passthrough | `libs/frontend/chat-ui/src/lib/molecules/session/plan-limits/stats-limit-view-model.ts` |
| Renderer tile and detail models | `.../plan-limits/stats-limit-view-model.types.ts` |
| Warning threshold | `.../plan-limits/stats-tile.styles.ts` (`BAR_WARNING_PERCENT = 75`) |

## 1. A provider owns a LIST of windows

There is no single "the limit". One owner (`QuotaOwnerRef`) holds zero or
more `PlanLimitWindow` records. How many, and which, is decided by the
provider reader. The renderer shows what the reader supplies.

```ts
type PlanWindowKind =
  'five_hour' | 'weekly' | 'weekly_model' | 'monthly' | 'overage' | 'other';

type PlanWindowKey =
  | 'five_hour'
  | 'weekly'
  | `weekly_model:${string}`   // model-scoped, e.g. weekly_model:opus
  | 'monthly'
  | 'overage'
  | `other:${string}`;         // provider-specific, e.g. other:cli-gemini-models-weekly
```

`PlanLimitWindow` carries, among other fields:

| Field | Meaning for the UI |
| --- | --- |
| `key` | Stable identity within the owner. Use it as the track-by key. |
| `kind` | Which allowance the window measures. |
| `label` | The display label the reader produced, e.g. `5 Hour`, `Weekly`, `Gemini Models · Weekly`. |
| `group` | Display name of the model group, when the provider reports quota per group. **This is what "family" means.** |
| `modelScope` | Stable model pool key or legacy model family. The second family mechanism. |
| `used` | `{kind:'percent', percent}` **or** `{kind:'amount', amount, limit, unit}`. **Absent when unknown.** |
| `usedSource`, `resetSource` | A `PlanLimitSource` per field, not per window. |
| `resetsAt`, `lastResetAt` | Next reset, and the start of the current window. Either may be absent. |
| `exhaustion` | `OwnerLimitEvidence` — the window was refused. This is the at-limit signal. |
| `disabled` | The provider reports the window inactive. |
| `durationMins` | Window length, when known. |

Consequences the prototypes must respect:

- **Never assume two windows.** A provider may have one, two, four or none.
- **Never assume a percent.** `used` is optional and may be an amount with a
  unit instead.
- **Never compute at-limit from the percent.** See section 3.

## 2. Families are `group`, and there are TWO family mechanisms

### Antigravity: family by `group`

`antigravityWindowIdentity` builds, for each model group and each window:

```
key   = `other:cli-${groupSlug}-${five_hour|weekly|<labelSlug>}`
label = `${group} · ${5 Hour|Weekly|rawLabel}`
```

So Antigravity produces, for two groups, four windows:

| group | key | label |
| --- | --- | --- |
| Gemini Models | `other:cli-gemini-models-five_hour` | `Gemini Models · 5 Hour` |
| Gemini Models | `other:cli-gemini-models-weekly` | `Gemini Models · Weekly` |
| Claude and GPT models | `other:cli-claude-and-gpt-models-five_hour` | `Claude and GPT models · 5 Hour` |
| Claude and GPT models | `other:cli-claude-and-gpt-models-weekly` | `Claude and GPT models · Weekly` |

The renderer passes `group` straight through
(`windowGroupOf` in `stats-limit-view-model.ts`), and the tile model carries
`group?: string | null`.

**To render families, group the provider's windows by `group`.** Do not
branch on the provider id.

### Claude: family by `modelScope`

`claude-rate-limit.mapper.ts` maps provider rate-limit types to:

| Provider type | key | modelScope |
| --- | --- | --- |
| five-hour | `five_hour` | — |
| seven-day | `weekly` | — |
| seven-day opus | `weekly_model:opus` | `opus` |
| seven-day sonnet | `weekly_model:sonnet` | `sonnet` |
| overage | `overage` | — |

So Claude is **also** family-split, by `modelScope` rather than `group`.
A Claude account may show `five_hour`, `weekly`, and a per-model weekly.

### The rule for the UI

A provider has families when its windows carry more than one distinct
`group`, or more than one distinct `modelScope`. Treat both the same way:
one sub-group of gauges per family. Those are the only two mechanisms in the
code today.

## 3. At-limit is a STATE, never a percent

```ts
type PlanWindowState =
  | 'limit-reached'
  | 'reset-usage-unknown'
  | 'usage-unknown'
  | 'estimate-only'
  | 'aged'
  | 'not-confirmed'
  | 'near-limit'
  | 'ok';
```

- `limit-reached` means the provider refused a request (`exhaustion`). A
  window can read 100 percent and be `ok`, and can be `limit-reached` below
  100 percent.
- `near-limit` is the warning tier. The bar turns warning at
  `BAR_WARNING_PERCENT = 75`.
- `not-confirmed` is common and must render: Antigravity readings are
  `provider-unofficial` with an unknown last reset, so its windows arrive as
  `not-confirmed`, not `ok`.
- `usage-unknown` means there is no reading. Show "unknown", never zero.

## 4. Sources

```ts
type PlanLimitSource =
  'provider-api' | 'provider-unofficial' | 'stream-event'
  | 'error-derived' | 'estimated';
```

Each of `used` and `resetsAt` carries its own source. A window can have an
authoritative percent and a guessed reset, so the tooltip states the source
of the field it quotes.

## 5. What this changes for the prototypes

1. Render **every** window the provider has, not only the weekly one.
2. Group windows by family (`group`, else `modelScope`) when more than one
   exists.
3. Keep the 5-hour gauge as prominent as the weekly gauge. They are peers.
4. Drive the state from the window state, never from the percent.
5. Handle an absent `used`, an amount-shaped `used`, an absent `resetsAt`,
   and a `disabled` window without breaking the layout.
6. A provider with four windows needs more room than one with one window, so
   a cell must be able to span the grid.
