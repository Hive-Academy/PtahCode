# Review r3 · 4278fd836e

**APPROVED**

No findings. `ui-ux-designer` and `angular-frontend-patterns` are installed; this diff has no UI surface, so they were not applied.

## Facts agree with the pin path

`readProvider` (`background-eligibility-facts.adapter.ts:58-66`) treats `anthropic` as authenticated only when `resolveDirectApiKey` returns a key. That helper (`workspace-provider-profile-resolver.ts:99-107`) trims the stored `apiKey`, then the startup `ANTHROPIC_API_KEY` seed. `hasAnthropicApiKey` (`:262-263`) calls the same helper, so eligibility and the pin probe share one lookup. `claude-cli` still uses only its connection check (`:62-66`). A verified CLI check does not authenticate `anthropic`; a stored key does not authenticate `claude-cli`. The matrix (`background-eligibility-facts.adapter.spec.ts:106-127`) asserts both directions. The ambient test (`:95-103`) captures the seed, deletes the live env var, and still dispatches via `decideCell`.

## Saved bare `anthropic` follows backend order

`disambiguateDirectAnthropic` (`workspace-llm-resolver.ts:1007-1032`) tries API then CLI only when workspace auth is `apiKey`; every other method tries CLI then API. `decideConsumerAdmission` (`provider-consumer-rows.ts:131-140`) uses that order: API first iff the active id is `anthropic` / `apiKey`. Probes are picker admissions (`selectable` means admitted). If neither is admitted, the preferred connection's saved decision keeps its cause (`:140`).

When the role inherits, the saved provider is empty, so disambiguation does not run and readiness uses the resolved inherited id (`:688-697`). When it does not, `makeRow` (`:384-391`, `:409`) passes `inheritedId`: the eligibility inherited provider when it differs from the route, otherwise the route. That inherited id comes from `selectBackgroundWorkspace`, the same active method `resolveActiveAuthForPath` feeds to disambiguation. Explicit `apiKey`, `claudeCli`, and `claude-cli` miss the bare-`anthropic` guard. A draft disambiguates only when it equals the saved pin (`provider-consumer-assignments.component.ts:954-960`). `setupModelIssue` (`provider-consumer-rows.ts:600-602`) sets the saved-pin flag only for `source === 'setup'` and receives the setup row's `inheritedId` (`provider-consumer-assignments.component.ts:915`).

## Boundary and specs

Both projects are `scope:extension`, which may depend on `scope:extension` (`eslint.config.mjs:293-296`). `rpc-handlers` already depends on `@ptah-extension/auth-providers`. The new barrel name is a function in the module already exported as `WorkspaceProviderProfileResolver` (`auth-providers/src/index.ts:51`). The eligibility spec (`provider-consumer-rows.eligibility.spec.ts:263-322`) asserts both orders, the preferred failure cause, checked-on-open only on the winning connection, exact aliases, and inherited rows that do not borrow the other connection.
