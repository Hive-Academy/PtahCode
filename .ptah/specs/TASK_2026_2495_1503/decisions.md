# Decisions — TASK_2026_2495_1503 (issue #1503)

Each decision lists the options, the evidence, and whether it is reversible.

## 1. Phase 1 is the local-config import; claude.ai connectors are a follow-up

- **Decision**: this change imports servers from CLI config files. claude.ai account
  connectors stay out.
- **Options**: (a) also map account connectors to public endpoints and run a
  second OAuth sign-in; (b) leave them out and record the follow-up.
- **Evidence**: the issue itself marks connectors "Phase 2", their sign-in lives
  in the claude.ai account which Ptah cannot reuse, and what `claude mcp list`
  exposes about them is still to verify. (a) would be a second feature with an
  unverified contract.
- **Reversible**: yes, it is purely additive later.

## 2. Secrets: one encrypted envelope per record, referenced from the intent

- **Decision**: a literal header/env value is stored in the host's encrypted
  secret slots (one per record, see #7; JSON `{env, header}`) and the
  intent holds `ptah-secret:<kind>.<name>` instead. The gateway resolves the
  reference for INTENT origins only, from the envelope of that intent's own
  server key and scope (#7). An unresolved reference skips the server, like an unset variable.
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
  the slot of its own record (#7).
- **Also decided**: `mcpApprovalNeeded` now returns true for a config carrying a
  secret reference, so an agent-recorded or imported intent with one is
  `pending` until the user allows it (#13). Without that, an agent could record a request that pulls a
  stored credential.
- **Reversible**: yes for the storage format (a migration could rewrite the
  references), no for the principle that a secret never lands in the plain file.

## 3. A `${VAR}` value is not imported; a literal value becomes a stored secret

- **Decision**: an entry that names a variable in its command, arguments, URL,
  env values or header values is listed with the `host-variable` blocker. This
  covers `${VAR}`, `${VAR:-default}`, Cursor's `${env:NAME}` and Codex's
  `bearer_token_env_var`. Every literal, non-empty env or header value goes to
  the encrypted slot.
- **Evidence**: the entry was written for the environment of another program.
  Whether the variable is set in the Ptah process says nothing about that, and
  expanding it would hand a value of this process to a config the user did not
  write in Ptah. The scan therefore reads no process variable for an entry.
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
  state uses the command only. A `changed` row cannot be ticked and the import
  refuses it: a record the user has, and may have approved, is not replaced by
  another tool's file. The user removes the record first. A different command
  or URL is a different server sharing the name, and gets a suffixed key.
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

## 7. One envelope per server key and scope bucket

- **Decision**: the secret slot is `mcp.import.global.<serverKey>` or
  `mcp.import.workspace.<workspaceKey>.<serverKey>`. A workspace record reads
  its own envelope over the global one of the same key.
- **Evidence**: the intent store keeps a config per bucket, so two workspaces
  can hold the same key with different credentials. The reference in the intent
  names no slot; the gateway takes the bucket from the intent it serves.
- **Write path**: only the protected write of the host's secret storage. A host
  without it cannot keep an imported secret, so that entry fails and the others
  go on.
- **Reversible**: yes.

## 8. A secret in the command line or URL blocks the entry

- **Decision**: env and header values move to the encrypted slot. An entry whose
  command, arguments or URL look like they hold a credential gets the
  `secret-value` blocker. The rules are in `import/secret-shapes.ts`: URL
  userinfo, parameters and flags with a credential name, header arguments, known
  token prefixes, and long generated-looking strings (24 characters or more that
  keep switching between character classes, and UUIDs).
- **Display**: a row shows the command, arguments and URL as written, with only
  the secret-looking part masked, and the names of env and header values. The
  mask and the blocker come from the same function, so they always agree.
- **Evidence**: an argument has no name the gateway could resolve a reference
  for, and the intent file is plain JSON. A wrong hit costs the user one manual
  add; a miss would store the value in plain text. Package versions, long paths,
  pinned digests and Docker's `-e NAME` are covered by the spec as no hits.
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

## 13. An imported server waits for approval

- **Decision**: an import records `provenance: 'imported'`. An stdio command, and
  a remote server with a stored credential, are `pending` until the user allows
  them in the Installed tab. A remote URL with neither is served at once.
- **Evidence**: `mcpApprovalNeeded` already decides this for agent records, and
  the gateway already skips a record that is not approved. The user ticks an
  entry another program wrote, which is not the same as typing a command.
- **Consequence for agents**: an agent-recorded remote config that carries a
  `ptah-secret:` reference also waits for approval (#2).
- **Reversible**: yes.

## 14. The scan reads files up to 1 MiB, the Claude state file up to 8 MiB

- **Decision**: a config file over 1 MiB gets the source status `error` with the
  copy "This file is too large to read." and no servers. The scan does not open
  it. A path that is no regular file is not opened either.
- **One exception**: `.claude.json`, in the home or in a Claude config dir, can
  have up to 8 MiB. The scan builds only its server maps (`mcpServers`, and
  `mcpServers` and `disabledMcpServers` of each project). It passes over all
  other values without parsing them.
- **Evidence**: a server list is a few KB, but `.claude.json` also holds the
  state of that CLI and can grow to some MB. A limit of 1 MiB there would hide
  real servers.
- **Consequence**: a mistake inside an unrelated value of `.claude.json` does
  not stop the scan. A file whose structure does not close is an `error`.
- **Reversible**: yes, two constants.

## 15. Rules for stored secrets and foreign files

- **Envelope lifetime**: uninstalling a server deletes the stored secrets of
  exactly that record. When they cannot be deleted, the server stays installed
  and the user can try again. Promoting a workspace server to global copies the
  envelope to the global slot first, then promotes the record, then deletes the
  workspace slot; a failed copy promotes nothing.
- **References in foreign files**: a `ptah-secret:` value in the config file of
  another program is data, never a reference. It is stored as a literal value
  in the slot of its own record. Only the import creates references.
- **Slots are replaced**: an import replaces the slot of its record and does
  not merge with older values.
- **Reserved keys**: the names `__proto__`, `constructor` and `prototype` are
  listed but cannot be imported, because they can change the objects that hold
  the parsed entries.
- **Failed writes**: when the intent write fails, the import restores the
  previous envelope.
- **One entry at a time**: the failure of one entry does not stop the others.
- **Other installs**: only the import creates stored-value references. Any other
  install whose config holds one is refused and nothing is saved.
- **Uninstall of two records**: each target reports what is left, and a running
  session hears about a removed record at once.
- **Storage id**: the id of a workspace server's stored values holds a hash of
  the workspace, not its path.
- **Known limits**: when an ordinary install overwrites an imported record, the
  old stored value stays in its slot until that server is uninstalled. An id has
  at most 512 characters, and the path of the config file is part of it. An
  entry with a longer id is listed but cannot be selected.
- **Reversible**: yes, but each rule protects a stored credential or a record.

## 16. Bounds and completeness of the scan and the import

- **Codex headers**: the scan reads the native `http_headers` table of Codex and
  the `headers` table that Ptah's marker blocks use. Without the first one, a
  native Codex server would be imported without its credentials.
- **Codex parsing**: the scan time is linear in the file size, also when a
  statement is not terminated.
- **Request limit**: one import carries at most 200 ids
  (`MCP_IMPORT_MAX_SERVERS`, shared by the RPC schema and the section). The
  section tells the user about the limit and does not send a larger request.
- **After an import**: the section reloads the installed list and the capability
  snapshot, so the new server has its session toggle at once.
- **Reversible**: yes.

## 17. Visual check

- **Required** for the renderer change, in Electron, under the verify lock, in
  both themes.
- **Scenario**: `apps/ptah-electron-e2e/src/specs/marketplace/mcp-import.spec.ts`
  uses the real host. `HOME`, `USERPROFILE`, `CLAUDE_CONFIG_DIR` and `CODEX_HOME`
  point to a temporary home with sample config files, so the scan and the import
  never touch the home of the person who runs it.
- **Coverage**: it scans, checks the transport, duplicate and blocker rows and
  the masking, imports one local command, and checks the approval text, the Ptah
  record and that the servers in the CLI file did not change.
- **Images**: the section in `anubis` and `anubis-light` for the idle, scanned
  and imported states, written with `testInfo.outputPath`.
- **State**: the scenario has not run on this head yet.
