# B2-R1 report (fork A leftovers) — finished by the coordinator

Agents: fork A, then R1 subagent (both stopped at the budget limit); coordinator finished the rest.

## Files edited (R1 scope)
- marketplace: data/{attention,coverage,provider-row,provider-filtering,server-ref}(+specs),
  data/marketplace-inventory.store.ts (comments) + spec (Smithery fixtures -> OAuth rows; removal
  routing test now ptah-managed + oauth; removeMany id `oauth:hubspot`), installed-provider-rows.ts,
  harness.ts, mcp-connector-rows.ts (comments), ui/{status-pill,provider-card-list,provider-filters,
  source-band}(+specs), pages/servers/{installed-servers-page,provider-list-view.testing}(+specs),
  needs-attention, overview-page.
- chat-ui: installed-mcp-removal.ts, mcp-directory-browser.component.ts (3 guards),
  marketplace-rpc-timeouts.ts (MCP_TWO_REQUEST_MS removed: 0 users after R2 rewrote the connector
  store; MCP_SINGLE_REQUEST_MS kept: 3 users in mcp-directory-browser), installed-mcp-groups(+spec),
  plugin-catalog-panel spec.
- chat: mcp-server-status.service(+spec), mcp-server-list spec, mcp-status-chip spec.
- dashboard: skill-selection-card spec (comment).
- ui: brand-slugs.ts (comments) + spec (Smithery URLs -> gmailmcp.googleapis.com; registry-name
  fixtures -> acme-ai/*; `gmail-smithery` key -> `Google Gmail`), catalog-card/catalog-grid/
  storefront-panel doc comments + specs.

## Checks (focused jest, --runInBand --coverage=false)
- marketplace: 11 suites, 382 tests passed.
- chat-ui 2 suites / 42 tests, chat 4 suites / 78 tests, dashboard 1 suite / 11 tests: passed.
- ui: 3 suites / 68 tests passed.
- lint + typecheck: run by the coordinator gate.

## Remaining smithery hits (intended)
- chat mcp-status-chip.component.spec.ts: 2 regression tests for a session that started before
  the retirement and still reports a `smithery` server.
- core marketplace-route.spec.ts: retired tile id + `servers/smithery` -> servers list.
- marketplace server-ref.spec.ts: `smithery:exa` decodes to null.
