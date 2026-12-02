# Research: official Kimi Code usage/quota and pricing surfaces for Ptah

Date: 2026-12-01. CLI probed locally: `kimi` 2.8.1 (`kimi --version`). All doc pages fetched on 2026-12-01.

## Short answer

**Yes — there is an official usage surface, and it is not the one the deleted reader used.**

- **Plan quota (used %, windows, reset times, Extra Usage wallet): YES, officially documented.** The Kimi Code local server (`kimi web`, the "Kimi Agent Protocol / Server API (Beta)") documents **`GET /api/v1/oauth/usage` — "Plan quota and booster wallet"**, returning `quota.usages` keyed by `limit5h` / `limit7d` / `monthTotal` / `monthCode`, each `{ usedRatio, resetAt? }` (RFC3339), plus `quota.extraUsage` (balance/total/monthly cap in cents). Ptah can reach it by spawning `kimi web --json` as a short-lived loopback subprocess, reading the ephemeral bearer token the CLI prints on stdout, calling the endpoint, and shutting the server down — zero model turns, no provider token handling, no credential files, no private endpoints. Source: [Service and configuration endpoints — Server API](https://moonshotai.github.io/kimi-code/en/reference/server-api-service.md).
- **Non-interactive CLI print command for usage: NO.** No `kimi usage|quota|balance` subcommand exists (verified against `kimi --help` and subcommand help, v2.8.1). `/usage` is a TUI-only slash command; in `-p` mode it goes to the model as a normal prompt (confirmed by Ptah's own test).
- **ACP quota surface: NO.** Kimi's ACP doc implements full core+session but documents no quota/rate-limit method or update; the only extension method is `session/set_model`. The ACP spec's optional `usage_update` carries context-window fill (`used`/`size`) and optional cumulative `cost` — not plan quota — and Ptah's live probe (commit f31b00639f) confirmed Kimi's `usage_update` carries only context fill and `PromptResponse` has no usage.
- **Public balance API: YES but for a different account system.** `GET https://api.moonshot.ai/v1/users/me/balance` is documented on the Kimi Open Platform (pay-as-you-go). It does not report Kimi Code membership quota, and it needs an Open Platform API key, which Ptah does not have for the CLI lane.
- **Per-model prices: documented** on official Kimi pages for the Open Platform (pay-as-you-go) models; the Kimi Code membership lane itself is quota-based, not per-token. Details and caveats in Q4.
- **Limit errors: documented** as HTTP 429 with fixed message strings per window kind (5-hour / weekly / monthly / balance / concurrency), but **no absolute reset timestamp in the text** — reset is described relatively ("when the current 5-hour window ends"). Error-derived at-limit state can classify the window kind from the message; exact reset times come from the `oauth/usage` endpoint's `resetAt`.

## Repository context (what was removed and why)

`git show f31b00639f` ("feat(acp-runtime,electron): run Kimi over official kimi acp", 2026-11-29) deleted `libs/backend/auth-providers/src/lib/quota/readers/kimi-code-plan-usage.reader.ts` (181 lines). The deleted reader:

- Called **`KIMI_CODE_USAGE_URL = 'https://api.kimi.ai/coding/v1/usages'`** — an undocumented, private provider endpoint (it appears in no official doc; the [error reference](https://www.kimi.com/code/docs/en/kimi-code/error-reference.html) documents only model-call traffic under `/coding/v1`).
- Authenticated with the CLI's OAuth credential (`KimiCodeRequestCredential` from the removed `KimiCodeAuthService`), i.e. Ptah read vendor credential files, refreshed OAuth tokens itself, and spoofed `X-Msh-*` headers — exactly what the project policy forbids and what the commit removed ("reused CLI OAuth client, spoofed X-Msh-* headers, and credential-file rotation").
- Parsed `{ used_ratio, reset_time }` / `{ usedRatio, resetAt }` per window — the same shape the official local-server endpoint now documents (see Q1), which confirms the account-service payload the CLI server wraps.

Current state in `libs/backend/auth-providers/src/lib/quota/plan-usage.service.ts`: the `readers` record (lines ~213-260) has entries for `anthropic`, `openai-codex`, `ollama-cloud`, `antigravity`, `opencode`, `opencode-go`, `opencode-zen` — **no `kimi` reader**; `NO_USAGE_SOURCE_PROVIDERS` contains only `grok`. The model for a CLI probe is `readers/antigravity-cli-usage.source.ts` (`agy -p /usage` with billing guards, circuit breaker, cache, single flight via `fallback-usage.runner`). The Kimi lane currently shows "no usage source".

## Q1 — Non-interactive CLI command for usage/quota with zero model turns

**No print-style command exists. The official zero-model-turn surface is the local server's REST endpoint.**

Evidence from the installed CLI (v2.8.1):

- `kimi --help` subcommands: `export`, `fork`, `provider`, `session`, `acp`, `web`, `rc|remote`, `login`, `doctor`, `vis`, `install-desktop`, `app`, `migrate`, `import-sessions`, `upgrade|update`. Nothing usage/quota/balance-related.
- `kimi provider --help`: `add`, `remove`, `list`, `catalog` (provider/model config only; `list --json` dumps local config, no quota).
- `kimi session --help`: `list` only. `kimi acp --help`: only `--login`, `--region`. `kimi login --help`: only `--region`. `kimi doctor --help`: config validation only.
- `kimi usage --help`, `kimi quota --help`, `kimi balance --help` all fall back to top-level help — no such subcommands.
- `/usage` ("Show token usage, context consumption, and quota information", always available) is a TUI slash command. The [slash-command reference](https://www.kimi.com/code/docs/en/kimi-code-cli/reference/slash-commands.html) scopes slash commands to the interactive TUI, and the [kimi command reference](https://www.kimi.com/code/docs/en/kimi-code-cli/reference/kimi-command.html) confirms print mode (`-p`) streams model output; Ptah already verified `kimi -p /usage` bills a model turn. Not acceptable.

The documented official surface — [Server API (Beta): Service and configuration endpoints](https://moonshotai.github.io/kimi-code/en/reference/server-api-service.md), "Login and usage" section (managed provider `managed:kimi-code`):

| Endpoint | Documented purpose |
| --- | --- |
| `GET /api/v1/auth` | Auth status snapshot |
| **`GET /api/v1/oauth/usage`** | **Plan quota and booster wallet**, "fetched live from the account service" |
| `GET /api/v1/oauth/userinfo` | Account profile |
| `GET /api/v1/oauth/region` | Resolve client region |

`GET /api/v1/oauth/usage` response (`data.kind` = `ok` | `error`):

- `quota.usages`: "usage per time window, keyed by `limit5h`, `limit7d`, `monthTotal`, `monthCode`; clients render whichever keys are present. Each entry is `{ usedRatio, resetAt? }`: `usedRatio` is the used fraction from 0 to 1 (a float), and `resetAt` is the reset time in RFC3339 format".
- `quota.extraUsage`: `{ balanceCents, totalCents, monthlyChargeLimitEnabled, monthlyChargeLimitCents, monthlyUsedCents, currency }` (the Extra Usage / booster wallet).
- On account-service failure the envelope still succeeds with `data.kind: 'error'`, `message`, and optional upstream `status`.

How Ptah reaches it (all documented in the [kimi command reference](https://www.kimi.com/code/docs/en/kimi-code-cli/reference/kimi-command.html) and `kimi web --help`):

- `kimi web` "runs the local Kimi server in the foreground … a single process that exposes the REST + WebSocket API"; `GET /api/v1/kap.md` returns the version-matched runtime guide and `GET /openapi.json` the OpenAPI document.
- `kimi web --json` "mints an in-memory bearer token for this process, prints a single JSON line (`{ origin, ws_url, token, kimi_agent_protocol_version }`) on stdout once ready, and routes logs to stderr"; `--no-open` is implied; default bind is loopback.
- `POST /api/v1/shutdown` is mounted on loopback binds and "sends the response first and shuts down immediately after" — a clean stop for a short-lived probe.
- Auth is the local server's own bearer token (printed to the spawning process's stdout), **not** the provider OAuth token; the CLI server holds the managed sign-in and calls the account service itself.

The what's-new page corroborates the feature set: "The web UI now supports … viewing your signed-in account and plan usage" and "Fail fast when quota runs out — Kimi Code now errors immediately instead of silently retrying for about 3 minutes" ([What's new](https://www.kimi.com/code/docs/en/kimi-code/whats-new.html)).

Caveats: the Server API is labeled **Beta**; the endpoint was verified against documentation only (no live server was started during this research); availability in the user's installed CLI version must be probed at runtime (404 → `cli-version-unsupported`).

## Q2 — ACP surface carrying quota/rate-limit data

**None documented; the one related update carries context fill only.**

- Kimi's [`kimi acp` reference](https://www.kimi.com/code/docs/en/kimi-code-cli/reference/kimi-acp.html): full core (3/3) and session (11/11) agent-side surface; `session/update` streams `agent_message_chunk` / `tool_call*` / `plan` / `config_option_update` / `available_commands_update`; the only extension method is `session/set_model`; `providers/*`, `nes/*`, `document/*`, `elicitation/complete` are **not implemented** ("All methods not listed above return `methodNotFound`"). No quota, rate-limit, or account method exists.
- The ACP spec's optional [`UsageUpdate`](https://agentclientprotocol.com/protocol/schema) is a "context window and cost update for a session": required `used` (tokens in context) and `size` (context window size), optional cumulative `cost`. It is not a plan-quota/rate-limit carrier.
- Ptah's own live probe (commit f31b00639f, gated `PTAH_LIVE_KIMI=1`): "its PromptResponse carries no usage field, and its one usage_update notification carries only context-window fill (used/size), no token or cost counts."
- The local server's WebSocket `usage` frame agrees: `{ context_tokens, max_context_tokens? }` only ([Server API — sessions/conversations](https://moonshotai.github.io/kimi-code/en/reference/server-api-conversation.md)).
- Errors when limited over ACP: not documented by Kimi. A rejected `session/prompt` returns a JSON-RPC error; whether its text carries the documented 429 strings is unverified (no live limited account available). Treat as a hypothesis to confirm in the next gated live check.

## Q3 — Public Moonshot/Kimi API for balance/usage with the user's own key

**Exists for the Open Platform only; it is a different account system and Ptah has no key for it.**

- Documented: [`GET https://api.moonshot.ai/v1/users/me/balance`](https://platform.kimi.ai/docs/api/balance) (Kimi API Platform, "Check Balance") → `{ code, data: { available_balance, voucher_balance, cash_balance }, scode, status }`, USD; `available_balance <= 0` → inference calls fail with `exceeded_current_quota_error`. Auth: `Authorization: Bearer $MOONSHOT_API_KEY` from the Open Platform console.
- The [FAQ](https://www.kimi.com/code/docs/en/kimi-code/faq.html) is explicit that the two systems are separate: Kimi Code (membership quota; base `https://api.kimi.ai/coding/`, keys from the Kimi Code Console) vs Kimi Open Platform (pay-as-you-go; base `https://api.moonshot.ai/v1`, keys from platform.kimi.com / platform.kimi.ai). "Keys and Base URLs are not interchangeable"; the balance page adds that `platform.kimi.ai` and `platform.kimi.com` keys are independent of each other (401 across).
- Consequences for Ptah: (a) the balance endpoint reports **pay-as-you-go cash/voucher balance, not membership quota windows** — it cannot answer the Kimi Code lane's "5-hour/weekly/monthly quota" question; (b) Ptah does **not** have an Open Platform key for the CLI lane (the lane's credential is the CLI sign-in, which Ptah must not read). It would only apply if Ptah later adds an Open-Platform-key provider entry; then it is a clean, policy-compliant `provider-api` reader with the user's own key.
- No documented public REST API exists for Kimi Code **membership** quota on `api.kimi.ai/coding/*`; the console web UI and the CLI's local server are the only documented readings. The old reader's `…/coding/v1/usages` remains undocumented/private.

## Q4 — Documented per-model prices

The Kimi Code **membership lane is quota-based** (5-hour rolling window + monthly total; weekly for legacy plans) — there is no per-token price for using the CLI under a subscription. Per-token prices exist for (a) the **Kimi Open Platform** (pay-as-you-go, model IDs `kimi-*`) and (b) **Extra Usage**, which "is close to the official API pricing of the Kimi Open Platform" ([Membership](https://www.kimi.com/code/docs/en/kimi-code/membership.html)). Prices below are Open Platform list prices.

Models the CLI offers ([Model Configuration](https://www.kimi.com/code/docs/en/kimi-code/models.html), six IDs): `k3.1-pro`, `k3.1-pro-highspeed`, `k3`, `k3-256k`, `kimi-for-coding` (K2.8 Preview), `kimi-for-coding-highspeed` (K2.7 Code Highspeed).

Officially documented prices (USD per 1M tokens, excl. tax):

| Open Platform model ID | Input (cache miss) | Output | Cache hit | Cache write 5m / 1h | Source (accessed 2026-12-01) |
| --- | --- | --- | --- | --- | --- |
| `kimi-k3.1-pro` | $2.00 | $10.00 | $0.20 | $2.00 / $4.00 | [Kimi K3.1 Pro pricing — kimi.ai](https://www.kimi.ai/resources/kimi-k3-1-pro-pricing) (rates checked 2026-10-24) |
| `kimi-k3.1-pro-highspeed` | $4.00 | $20.00 | $0.20 | $4.00 / $8.00 | same page |
| `kimi-k3` | $3.00 | $15.00 | $0.30 | billed by TTL per [platform pricing](https://platform.kimi.ai/docs/pricing) (table values render client-side; secondary sources cite $3.00/$6.00) | same page + platform docs |
| `kimi-k2.7-code` | $0.95 | $4.00 | $0.19 | n/a (K2 series: cache-hit price only) | [Kimi K2.7 Code — kimi.ai](https://www.kimi.ai/resources/kimi-k2-7-code) (2026-06) |
| `kimi-k2.7-code-highspeed` | $1.90 (2× standard) | $8.00 | $0.38 | n/a | secondary ([Geodd price tracker](https://geodd.io/blog/kimi-api-pricing), 2026-11-22); official table did not render |

Notes and caveats:

- `k3-256k` and `kimi-for-coding` (K2.8 Preview) have **no Open Platform listing** found; K2.8 Preview appears to be Kimi Code-only. `kimi-for-coding-highspeed` maps to `kimi-k2.7-code-highspeed`. The K3.1 Pro page notes highspeed ≈ 2× quota usage and `k3` (1M) ≈ 2× `k3-256k` quota consumption — quota multipliers, not dollar prices.
- Batch API: `kimi-k3.1-pro` and `kimi-k3` batch inference bills at 60% of standard ([platform pricing](https://platform.kimi.ai/docs/pricing)).
- K2 series retires end of December 2026 (platform pricing notice); new signups lost K2 access 2026-10-31.
- Membership subscription prices (for reference, annual billing, [kimi.ai K3.1 Pro pricing](https://www.kimi.ai/resources/kimi-k3-1-pro-pricing)): Plus $15/mo, Pro $31/mo, Max $79/mo, Ultra $159/mo; legacy tiers (Andante/Moderato/Allegretto/Allegro/Vivace) grandfathered with unchanged rules.
- Recommendation: store prices as versioned reference data with source URL + retrieval date; label them "Open Platform list price / Extra Usage approximation", never as the subscription lane's cost.

## Q5 — How Kimi reports a usage-limit error

Source: [Error Reference](https://www.kimi.com/code/docs/en/kimi-code/error-reference.html) (model-call errors; third-party clients may re-wrap codes — "focus on the text content"). Format: `error, status code: 429, message: <text>`.

| Window / condition | Documented message text (verbatim) | Reset information in text |
| --- | --- | --- |
| 5-hour rolling quota | `You've reached your 5-hour usage limit. Your quota will reset when the current 5-hour window ends. To continue now, purchase extra usage or upgrade your plan: https://www.kimi.com/membership/subscription?tab=quota` | Relative only ("when the current 5-hour window ends"); "check the reset time in the Console" |
| Weekly (legacy plans) | `You've reached your weekly (7-day) usage limit. Your quota will reset when the current 7-day window ends. …` | Relative only |
| Monthly total | `You've reached your monthly usage limit for this billing cycle. Your quota will be refreshed in the next cycle. …` | "next cycle", no date |
| Extra Usage / credit balance | `Your credit balance is insufficient. …` | n/a (wallet empty) |
| Org Extra Usage | `Your organization's Extra Usage balance has run out. …` / `You've reached the Extra Usage limit set for your account by your organization. …` | n/a |
| Concurrency (risk control) | `You've reached your concurrent request limit. Please wait for your ongoing requests to finish and try again.` | Transient; retry after in-flight requests finish |
| Transient rate | `We're receiving too many requests at the moment. Please wait a moment and try again.` | Transient; not quota-related |
| Engine overload | `The engine is currently overloaded, please try again later` | Transient; not account-related |

Implications for an error-derived at-limit state:

- Classify the window kind by matching the stable prefixes (`5-hour usage limit`, `weekly (7-day) usage limit`, `monthly usage limit`, `credit balance is insufficient`, `Extra Usage`). Do not treat the concurrency/overload 429s as plan limits — they are transient and must not set an at-limit window.
- **No absolute reset timestamp is documented in error text.** Record the at-limit state with the window kind and `resetAt` unknown; resolve the exact reset from the next successful `GET /api/v1/oauth/usage` (`resetAt` per window) or leave the ledger's window semantics (rolling 5h) to expire it. Distinguish quota-429 (retry pointless) from transient-429 (retryable) exactly as the doc does.
- With Extra Usage enabled, limits do not error at all ("seamlessly switches to the Extra Usage balance"), so absence of 429s is not evidence of remaining subscription quota — another reason the probe endpoint is the primary source and errors are fallback evidence.
- Over ACP, the 429 arrives as a JSON-RPC error on `session/prompt` (shape undocumented — see Q2); match on message text, not codes.

## Recommended design (fits the stated policy)

Add a `kimi` plan-usage reader modeled on `readers/antigravity-cli-usage.source.ts`, but probing the **documented local-server endpoint** instead of a print prompt:

1. **Probe**: spawn `kimi web --json` (loopback, `--port` from a free-port pick; argument array, no shell; allow-listed env without provider keys; private temp cwd; `windowsHide`). Wait for the single ready JSON line on stdout (`{ origin, token, … }`) with a bounded timeout (~8–10 s, mirroring the old reader's `TIMEOUT_MS = 8_000`). `GET {origin}/api/v1/oauth/usage` with `Authorization: Bearer <token>` (the ephemeral server token from stdout — never any file), then `POST {origin}/api/v1/shutdown` and kill the process tree as backstop. **Zero model turns** by construction: server boot and this endpoint run no inference.
2. **Parse**: accept only `data.kind === 'ok'`; map `quota.usages.limit5h/limit7d/monthTotal/monthCode` → windows (`usedRatio` → used %, `resetAt` → reset), `quota.extraUsage` → credits/balance. `data.kind === 'error'` → transient `service-unavailable` (keep upstream `status` for diagnostics); signed-out detectable via `GET /api/v1/auth` → `unsupported-auth`-style status. 404 on the route or missing `--json` support → `cli-version-unsupported` (Server API is Beta; gate on `kimi_agent_protocol_version`/`server_version` from `/api/v1/meta`).
3. **Guards** (same philosophy as the agy reader): single flight + 30 s cache via `PlanUsageService`; failure backoff; kill/timeout backoff without a billing circuit breaker (no prompt is ever sent, so billing proof is unnecessary); refresh pacing; never read `~/.kimi-code/server.token` or any CLI credential file — only the token the spawned process prints; never call `api.kimi.ai`/`api.kimi.com` directly.
4. **Owner identity**: use `GET /api/v1/oauth/userinfo` (documented, same server) to key the owner account, avoiding the agy reader's "no account identity" weakness across account switches.
5. **Ledger integration**: register `kimi` in the `readers` record in `plan-usage.service.ts` with source label `cli-command` (or a new `cli-server` label); keep recording error-derived 429 evidence from live ACP sessions as today, classifying window kind per Q5 and never letting transient 429s set plan-limit state.
6. **Verification path**: unit-test the parser against the documented response shape; add a `PTAH_LIVE_KIMI=1`-gated live check (mirroring `kimi-acp.live.spec.ts`) that spawns the probe once and asserts the envelope — never in CI.
7. **Pricing display**: ship the Q4 table as reference data (source URL + date per row) for Extra Usage/Open Platform contexts only; the subscription lane's cost story stays quota windows, not dollars.

## Sources

- [kimi command reference](https://www.kimi.com/code/docs/en/kimi-code-cli/reference/kimi-command.html) (incl. `kimi web`, `--json`, shutdown) — accessed 2026-12-01
- [Server API (Beta): Service and configuration endpoints](https://moonshotai.github.io/kimi-code/en/reference/server-api-service.md) — `GET /api/v1/oauth/usage` — accessed 2026-12-01
- [Server API (Beta): Sessions and conversations](https://moonshotai.github.io/kimi-code/en/reference/server-api-conversation.md) (WS `usage` frame = context tokens only) — accessed 2026-12-01
- [`kimi acp` reference](https://www.kimi.com/code/docs/en/kimi-code-cli/reference/kimi-acp.html) — accessed 2026-12-01
- [Slash commands](https://www.kimi.com/code/docs/en/kimi-code-cli/reference/slash-commands.html) (`/usage` TUI-only) — accessed 2026-12-01
- [Membership: quota, limits, Extra Usage](https://www.kimi.com/code/docs/en/kimi-code/membership.html) — accessed 2026-12-01
- [Error reference (429 texts)](https://www.kimi.com/code/docs/en/kimi-code/error-reference.html) — accessed 2026-12-01
- [Model configuration (six model IDs)](https://www.kimi.com/code/docs/en/kimi-code/models.html) — accessed 2026-12-01
- [FAQ (two platforms, keys not interchangeable)](https://www.kimi.com/code/docs/en/kimi-code/faq.html) — accessed 2026-12-01
- [What's new](https://www.kimi.com/code/docs/en/kimi-code/whats-new.html) — accessed 2026-12-01
- [Kimi API Platform: Check Balance](https://platform.kimi.ai/docs/api/balance) and [Model Pricing](https://platform.kimi.ai/docs/pricing) — accessed 2026-12-01
- [Kimi K3.1 Pro pricing — kimi.ai](https://www.kimi.ai/resources/kimi-k3-1-pro-pricing) (rates checked 2026-10-24) — accessed 2026-12-01
- [Kimi K2.7 Code — kimi.ai](https://www.kimi.ai/resources/kimi-k2-7-code) — accessed 2026-12-01
- [ACP protocol schema — UsageUpdate](https://agentclientprotocol.com/protocol/schema) — accessed 2026-12-01
- Local CLI evidence: `kimi --help`, `kimi --version` (2.8.1), `kimi provider/session/acp/login/doctor/web --help`, `kimi usage|quota|balance --help` (no such commands) — run 2026-12-01
- Repo: commit f31b00639f (deleted `kimi-code-plan-usage.reader.ts`, private `https://api.kimi.ai/coding/v1/usages` + CLI OAuth credential); `libs/backend/auth-providers/src/lib/quota/plan-usage.service.ts`; `libs/backend/auth-providers/src/lib/quota/readers/antigravity-cli-usage.source.ts`
