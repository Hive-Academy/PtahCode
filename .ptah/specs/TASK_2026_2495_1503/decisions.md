# Decisions — TASK_2026_2495_1503 (issue #1503)

Each decision lists the options, the evidence, and whether it is reversible.

## 1. Phase 1 is the local-config import; claude.ai connectors are a follow-up

- **Decision**: this PR imports servers from CLI config files. claude.ai account
  connectors stay out.
- **Options**: (a) also map account connectors to public endpoints and run a
  second OAuth sign-in; (b) leave them out and record the follow-up.
- **Evidence**: the issue itself marks connectors "Phase 2", their sign-in lives
  in the claude.ai account which Ptah cannot reuse, and what `claude mcp list`
  exposes about them is still to verify. (a) would be a second feature with an
  unverified contract.
- **Reversible**: yes, it is purely additive later.

## 2. Secrets: one encrypted envelope per server key, referenced from the intent

- **Decision**: a literal header/env value is stored in the host's encrypted
  secret slots under `mcp.import.<serverKey>` (JSON `{env, header}`) and the
  intent holds `ptah-secret:<kind>.<name>` instead. The gateway resolves the
  reference for INTENT origins only, from the envelope of that intent's own
  server key. An unresolved reference skips the server, like an unset variable.
- **Options**: (a) leave secrets in the intent file (today's install path);
  (b) `${VAR}` placeholders that expand from the host env; (c) the envelope +
  reference above.
- **Evidence**: (a) is exactly what the issue asks to stop. (b) only works when
  the user's shell exports the variable, and it makes a stored secret
  indistinguishable from an env reference. (c) follows the existing MCP OAuth
  token store (provider-key slots, dotted non-auth prefix,
  `NON_AUTH_PROVIDER_KEY_SLOT_PREFIXES`), so a write ends no session; and it
  keeps the trust boundary: a repository file or another server's intent cannot
  name its way to a stored value because the gateway asks for exactly
  `mcp.import.<own serverKey>`.
- **Also decided**: `mcpApprovalNeeded` now returns true for a config carrying a
  secret reference, so an AGENT-recorded intent with one is `pending` until the
  user allows it. Without that, an agent could record a request that pulls a
  stored credential.
- **Reversible**: yes for the storage format (a migration could rewrite the
  references), no for the principle that a secret never lands in the plain file.

## 3. `${VAR}` values stay references, literal values become stored secrets

- **Decision**: a value containing `${...}` is left as written (the gateway already
  expands it from the process env); a literal non-empty value is stored.
- **Evidence**: `GatewayServerSources` expands `${VAR}`/`${VAR:-default}` for
  intents today; storing a frozen copy would change what a user's config means.
- **Reversible**: yes.

## 4. Named Claude config dirs: default file + `CLAUDE_CONFIG_DIR` + passed dirs

- **Decision**: the scanner reads `~/.claude.json` always, and
  `<dir>/.claude.json` for each named dir: `CLAUDE_CONFIG_DIR` from the
  environment plus any dir a caller passes.
- **Options**: (a) enumerate every named account from the provider-account store;
  (b) the dirs above.
- **Evidence**: named accounts live under `~/.ptah/claude-accounts/<id>`, owned
  by the auth-providers account store; reaching it from the MCP directory
  handler would add a dependency (and a boot-order constraint) for a display
  list. The active account's dir is already in the environment of a named
  launch. The scanner API accepts more dirs, so (a) can be added without a
  contract change.
- **Reversible**: yes.

## 5. Two identities: a strict one for "duplicate", a looser one for "changed"

- **Decision**: the duplicate badge compares the endpoint exactly as the issue
  defines it (same normalized URL, or same command AND args) against everything
  the Installed inventory lists. The `new`/`changed`/`imported` state compares
  against Ptah intents only, with the command alone for stdio.
- **Evidence**: a Codex entry is listed by the inventory but the gateway does
  not serve it, so an inventory match must not disable the tick. Conversely, an
  argument bump is the same server with a new version: with the strict identity
  a re-scan would report it `new` and Import would create `name-claude`, so the
  state uses the command only. A different command or URL is a different server
  sharing the name, and gets a suffixed key instead of overwriting.
- **Reversible**: yes, it is one pure function each.

## 6. Import scope and targets

- **Decision**: workspace scope is the default (matching every other install), global is
  the explicit opt-in; a workspace import with no folder open is refused before
  anything is read. The intent's target is the source provider's own target
  (`claude`, `codex`, ...), because the gateway serves the intent to all providers and
  the target only records where it came from.
- **Evidence**: `mcpDirectory:install` has the same rules (D-4), and the
  gateway ignores targets when serving.
- **Reversible**: yes.

## 7. One envelope per server key, not per scope bucket

- **Decision**: the secret envelope is keyed by server key only, so a global and
  a workspace intent of the same key share it; the last import wins.
- **Evidence**: the intent store keeps config per scope bucket, but the gateway
  resolves references with the server key alone, and a second slot for the scope
  would have to be encoded in the reference itself. Two scopes of one key are
  the same server in practice, and re-importing is the refresh path.
- **Reversible**: yes, the reference syntax has room for a scope segment.

## 8. Only env and header values are moved

- **Decision**: a literal secret inside an argument (`--token=...`) or a URL
  query stays as written; the row shows the argument as the stdio prompt
  already does.
- **Evidence**: the issue names "header/env secrets". Extracting from args would
  need per-argument parsing with no reliable rule, and the approval prompt has
  always shown arguments.
- **Reversible**: yes.

## 9. Re-scan hides already imported rows by default

- **Decision**: after a scan, rows in state `imported` are hidden; a "Show
  already imported (N)" toggle brings them back.
- **Evidence**: the issue calls Re-scan "a report of only new or changed
  servers"; without the filter a re-scan is the same long list as before.
- **Reversible**: yes, a signal.

## 10. No native CLI config is written: the scanner only reads

- **Decision**: every source goes through existing read-only readers
  (`inspect`/`readAll` of the facets, the `~/.claude.json` reader). The import
  writes only the Ptah intent store and the secret store.
- **Evidence**: `mcp-install.service.ts` already states that Ptah no longer
  writes native MCP files (decision row 10, TASK_2026_979). The new specs
  compare the files byte for byte after scan and import.
- **Reversible**: no, and it should not be (removed on purpose in #1500).

## 11. claude.ai connector catalog and `claude mcp list`: still unknown

- **Decision**: not investigated beyond the issue text; the follow-up should
  verify what a supported route exposes before designing the connector import.
- **Evidence**: the issue itself lists it as "to verify first", and it belongs
  to Phase 2.
- **Reversible**: yes.

## Visual check

- **Required** for the renderer change, under the verify lock, both themes.
- **Outcome**: ran in Electron. `node scripts/verify.mjs --exec --task
marketplace-import-visual -- npx playwright test --config=apps/ptah-electron-e2e/playwright.config.ts
apps/ptah-electron-e2e/src/specs/marketplace/mcp-import.spec.ts` passed (1 test,
  about 9 s) against the built app (`nx run ptah-electron:build-dev` and
  `copy-renderer-dev` under the lock). The new spec
  (`apps/ptah-electron-e2e/src/specs/marketplace/mcp-import.spec.ts`) drives the
  real renderer through the fake RPC bridge: it scans, checks the transport,
  duplicate and blocker rows, ticks one row, imports it, asserts the host
  received `{ids, scope}` only, and captures the section in `ptah-glass` (idle
  and scanned) and `anubis-light` (scanned). The PNGs are under
  `.ptah/specs/TASK_2026_2495_1503/visual/` (git ignored).
- One earlier run failed before the section's switch rendered: the harness
  answered the page's own `mcpDirectory:listInstalled` with `{}`, and the
  installed-slice computed threw during change detection. The spec now mocks
  those reads with valid shapes; this was a harness fixture gap, not an app
  defect.

## 12. A separate handler class for the import RPC methods

- **Decision**: `McpDirectoryImportRpcHandlers` owns the two methods; the
  `mcpDirectory:` prefix is shared with `McpDirectoryRpcHandlers` through a
  second manifest entry (`mcpDirectoryImport`).
- **Evidence**: `assertManifestInvariants` requires one owner per METHOD, not
  one owner per prefix. The directory handler already exceeds the 700-line lint
  budget, and the repo rule is to split rather than grow a handler. The import
  has its own collaborators (scanner, import service, secret slots), so the
  split is by responsibility, not size alone.
- **Reversible**: yes, the methods could move back.

## Review round (CodeRabbit on PR #1897)

Thirteen findings; all thirteen were confirmed against the code and fixed. The
ones that changed a documented decision above:

- **Envelope identity now includes the bucket** (supersedes #7's "one envelope
  per server key, last import wins"). `HarnessMcpIntent` carries `scope` and
  `workspaceKey`, and a workspace envelope reads over the global one of the
  same key. Two workspaces that import `api` with different credentials keep
  their own: the gateway resolves with the intent's own bucket. The merged
  intent (global and local buckets served alike) resolves as the workspace
  bucket, with the global envelope as a fallback.
- **Mixed literal/template values are stored whole** (supersedes #8's "only env
  and header values" limit for templates). `Bearer sk-live-${TOKEN}` goes to the
  envelope; the gateway resolves the reference before it expands variables, so
  the dynamic part still expands and the literal part never reaches the intent
  file.
- **Codex's native `http_headers` table is read** (harness facet), beside the
  `headers` table Ptah's marker blocks write. A native Codex server would
  otherwise import unauthenticated.
- **The import writes through `storeProtected` when the host offers it**, so a
  machine without OS encryption refuses the credential instead of storing it
  with the plaintext fallback; a host whose secret storage has no protected
  path keeps the ordinary write.
- **The selection is bounded at 200 ids** (`MCP_IMPORT_MAX_SERVERS`, shared by
  the RPC schema and the section), and the section says so instead of sending a
  request the host rejects.
- The import now restores the previous envelope when the intent write fails,
  refuses a reference it cannot resolve, contains one entry's failure, reuses
  the key an earlier import allocated (by its registry name), and reloads the
  capability snapshot after a successful import.
