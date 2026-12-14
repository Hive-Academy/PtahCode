## Summary

- OpenAI documents `CODEX_HOME` as the state directory. Both file storage and the checked keyring implementations distinguish real homes. One account per home is Ptah’s routing rule.
- Keep two provider IDs under #1758. Each named account is an instance of the ChatGPT or API-key connection. Use #1732’s exact API-key ID once confirmed.
- The App Server already verifies home. The interactive login service still launches the CLI. Replace that path with a managed JSON-RPC login.
- Existing probes can key by home. Electron usage can fail for an idle named home because its profile factory requires a live session.
- The Claude account store has useful leases, route validation and bindings. It also has hard-coded Claude filters.
- The active harness passes Ptah MCP settings at launch. Per-home coverage needs explicit config and trust reads. Persistent MCP writes would change current behavior.
- Bind history, resume, quota and spend to the original instance. Enumerate distinct roots for aggregate analytics only.

Evidence follows in the official references, inventory and risk notes. The provider split and issue references come from the supplied brief.

## Official Codex surface

**Verified.** [Advanced configuration](https://developers.openai.com/codex/config-advanced/) says “Codex stores its local state under `CODEX_HOME` (defaults to `~/.codex`).” The [authentication guide](https://developers.openai.com/codex/auth/) says “`auto` uses the OS credential store when available, otherwise falls back to `auth.json`.” Set `cli_auth_credentials_store` in the home config. File mode writes under that home. Keyring mode fails if the OS store is unavailable. Ephemeral mode lasts one process.

**Verified in upstream source, outside the protocol guarantee.** [OpenAI main storage.rs, lines 397–410 and 463–514](https://github.com/openai/codex/blob/main/codex-rs/login/src/auth/storage.rs#L397-L514) uses service `Codex Auth` and key `cli|<first 16 hex digits of SHA-256 of the home path>` for direct keyring access. [Encrypted storage, lines 541–558](https://github.com/openai/codex/blob/main/codex-rs/login/src/auth/storage.rs#L541-L558) passes the home to the secrets manager. [Secrets library, lines 165–186](https://github.com/openai/codex/blob/main/codex-rs/secrets/src/lib.rs#L165-L186) derives a passphrase entry with prefix `secrets|` from the same path scheme. Codex auth, managed secrets and MCP OAuth share that entry **within a home**. Both functions try the canonical path first and fall back to the supplied path. [The 0.165.0 release, lines 233–300](https://github.com/openai/codex/blob/rust-v0.165.0/codex-rs/login/src/auth/storage.rs#L233-L300) also derives the direct key from the home. Different real homes thus have separate entries in these implementations. Aliases can share one.

**Inference for #1733.** OpenAI documents state relocation. One account per real directory is a Ptah rule. It does not establish separate subscription limits or an OS security boundary. Start the process with the chosen home and check the initialization reply before any account RPC. The request has no home selector. Use persistent storage for independent short-lived clients.

The [App Server account reference](https://developers.openai.com/codex/app-server/#authentication) describes the calls below. All local line numbers here refer to `libs/backend/codex-runtime/src/lib/protocol/codex-app-server-protocol.schema.json`. See :3476 for the server home and :9915 for the writable config layer.

| RPC | Verified behavior for that server | Schema lines |
|---|---|---|
| `account/login/start`, type `chatgpt` | Open the returned `authUrl`. Match `loginId` to `account/login/completed`. Check success. Cancel a pending attempt by ID with `account/login/cancel`. | :2178, :2202, :6341, :14394, :14543–60 |
| Same method, type `apiKey` | Send the key in `apiKey`. The reply identifies the type. OpenAI shows completion with a null login ID. Keep correlation per process. | :14353–70, :14522–36 |
| `account/read` | Read the current account or null and `requiresOpenaiAuth`. Use `refreshToken: false` for a routine read. True requests proactive managed refresh. | :2718, :12927–31, :13007–25 |
| `account/logout` | Sign out the active account. Expect `account/updated`. Refresh the home’s readers. | :2226 |
| `account/rateLimits/read` | Read ChatGPT limits, including the compatibility bucket and optional buckets by limit ID. Merge sparse updates or re-read. This gives no API-key spend figure. | :2249, :6894, :12952–13002 |

Sources are undated unless stated. Upstream links to main can change. Ptah sets a minimum of 0.165.0 in `libs/backend/codex-runtime/src/lib/select-codex-executable.ts:9`. That is a version floor. No installed binary or live account was tested.

## Single-home inventory

Paths are relative to `libs/backend/<library>/src/lib/`. P = auth-providers, C = P/providers/codex, R = codex-runtime, H = harness-sync, M = H/targets/mcp, L = cli-agent-runtime/cli-agents, D = L/cli-adapters/codex, B = cli-engine, S = agent-sdk, X = rpc-handlers, U = usage-analytics. E = `apps/ptah-electron/src/di/`. A dagger marks an extra file beyond the starting list. The first three columns report verified behavior. The last column gives implications for #1733.

| File and line | Role | Today | Per-account need |
|---|---|---|---|
| C/codex-home-resolver.ts:18–25 | Default path | Constructor captures override, environment or user default once. | Keep ambient fallback separate from named lookup. |
| R/codex-home-path.ts:5–10,15–28 | Shared paths | Per call. Trims environment. Key validation requires an absolute path. | Normalize a verified physical directory once per route. |
| P/providers/register-providers.ts:75–113 | DI | Caches SDK_CODEX_HOME_AUTH and SDK_CODEX_HOME_RESOLVER. Registers singleton auth and usage. Usage client may be null. | Share keyed clients. Inject a directory lookup where callers now use one path. |
| C/codex-home-auth.service.ts:16–32,37–53,105 | Auth reader | Per-home facade, real path if present, probe and watch by home. Checks empty ambient env separately. | Call for each route. Revalidate a new directory after creation. |
| C/codex-auth.service.ts:14–35,43–50 | Compatibility auth | Singleton captures one path for status, eligibility and billing mode. | Restrict to ambient callers or inject a bound view. |
| C/codex-provider.types.ts:29–52 | Contract | Interactive start takes mode and restart. Key login and logout take home. | Carry connection and attempt IDs on start, cancel and status. Resolve home on host. |
| C/codex-login.service.ts:100,147–157,177–216,350–354 | Login | One active attempt. Launches CLI login or device auth from child env. Key login and logout pass home but clear default auth. | Replace interactive spawn with RPC. Scope completion, cancellation and cache changes to the same home. |
| R/codex-account-login-client.ts:64–76,85–122 | RPC writer | Per-call child verifies home, sends one key login or logout and closes. | Keep ChatGPT child open through notification, cancellation or timeout. Re-read account. |
| C/codex-readiness.reader.ts:108–121,189,218–230 | Readiness | One active generation and cached result per reader. Checks host env and calls injected probe or auth. | Separate binary checks from keyed account readiness and invalidation. |
| C/codex-account-usage.service.ts:104–124,220,301–364,602–646,710 | Usage and owner | Singleton accepts explicit homes through shared client. Legacy cache, eligibility and spawn use one default. Explicit homes can return unavailable. | Supply a profile for each registered home even when idle. Keep named failures isolated. |
| P/quota/readers/codex-plan-usage.reader.ts:59–75 and †P/quota/plan-usage.service.ts:257 | Plan refresh | Reader accepts a home callback. Provider table passes undefined. | Resolve a reader for the requested owner and home per refresh. |
| P/quota/provider-owner.resolver.ts:457–496,617–623 | Quota identity | Per-call home is optional. Unknown owner uses home. Route branch omits it. | Carry the immutable route through sync and async paths. Split key spend from plan owners. |
| P/auth/workspace-provider-profile-resolver.ts:252–253,322–335,356–386 | Chat and resume | Reads singleton path per request. Checks stored home and emits an openai-codex seed. | Resolve selected instance on new runs. Validate stored binding on resume and preserve provider kind. |
| X/handlers/auth/api-key-methods.ts:232–243,318 | Save and delete | Per call, forwards stored key or logout to current default. | Resolve both operations from the same key instance. Track failed synchronization. |
| †X/handlers/auth/interactive-login-methods.ts:56,93,115–122 and †X/handlers/auth/auth-status-probes.ts:120 | Login controls | Calls default start, cache, cancel and token status. | Address a single attempt and account. |
| †X/handlers/connection-check.ts:192–193, †X/chat/session/chat-carry-over.service.ts:451, †P/auth/strategies/oauth-proxy.strategy.ts:52 | Auth consumers | Check or invalidate default auth per call. | Bind to selected or saved account wherever Codex is requested. |
| †X/handlers/provider-rpc.handlers.ts:280–285 | Usage fallback | Requests legacy provider usage without home. | Pass owner context or return unavailable. |
| R/codex-app-server-process.ts:169,273,318–319 and †R/codex-execution-profile.ts:310–340 | Launch | Per process. Profile selects merged, captured or default home. Child gets that value and checks initialization. | Supply the bound path before fallback. Retain mismatch checks. |
| †R/codex-account-probe.ts:122,240,348–349, †R/codex-account-usage-client.ts:346–376,417–458,527–528 and †R/di/registration.ts:77 | Account clients | Key state and events by normalized home. Verify each new child. | Reuse these maps. Register all profile factories and invalidate only affected entries. |
| †E/codex-account-probe-composition.ts:25–33 and †E/codex-login-composition.ts:70–72,86–99 | Electron readiness | Helper canonicalizes env default. Login callback can supply a home. Cached readiness probes ambient. | Pass the same account to both closures. |
| †E/codex-runtime-composition.ts:490–514,653–665,866–876,1056–1077,1207–1211 | Electron history and background | Matches live profiles by home. History compares against singleton and one provider. Background resolves default per request. | Use registered bindings for history and background. Preserve exact home checks. |
| M/codex-home.ts:33–58 | Config path | Per call. Explicit codexHome wins. Explicit homeDir suppresses env. Otherwise uses env or default. | Pass codexHome directly. A parent directory means something different. |
| M/codex-toml-mcp-facet.ts:104–121 and †M/mcp-facet.registry.ts:39–50,145 | MCP config | One facet per target. Defaults to home. Registry forwards homeDir. Workspace mode uses workspace .codex/config.toml. | Construct one home facet per distinct path. Keep workspace scope separate. See the write policy below. |
| M/codex-project-trust.ts:103–123 | Trust | Per-call read from the selected config. Missing or unreadable means untrusted. | Evaluate each home separately. Never propagate a trust decision between accounts. |
| D/codex-user-mcp-servers.ts:168–203,253,276–279 and D/codex-lane-config.builder.ts:25–26,138–153 | Lane overrides | Reader checks home and trusted project layers per request. Builder formats disables before Ptah overrides. It resolves no path. | Derive names using the launch home. Keep builder independent of account storage. |
| †cli-agent-runtime/src/lib/mcp-directory/mcp-install.service.ts:209–211,528,553 | Config directory UI | Constructs one facet map per service. Looks up by target. | Show account-aware paths and rows. Preserve launch-time MCP injection. |
| †D/codex-app-server-lane.adapter.ts:310–368,399–401,495–501,767 | Lane client | Credentials and catalog use injected getter or ambient fallback. Run checks and MCP scan use resolved identity. | Bind all calls to the same lane instance. |
| †E/codex-lane-composition.ts:127–132,164,214,235,361 and B/codex-lane-runtime-composition.ts:100,129–141,156–175,206–217,231–241 | Host factories | Each reads its input env. Profile uses selected home. Catalog can fall back. | Inject lane selection in both hosts. Preserve ambient CLI default and explicit-empty refusal. |
| †cli-agent-runtime/src/lib/background-run/codex-background-runner.ts:171–206 | Background | Per job uses supplied home for probe, server scan and identity. | Carry the original selection into the Electron supplier. |
| L/limits/lane-owner.resolver.ts:128–129,162–164 and †L/limits/plan-limit-owner-discovery.service.ts:217–219,475,634,645–672,698,719–742 | Limits and spend | Sync and async lookups omit home. Discovery shares one pending and completed owner and reads default billing mode. | Enumerate instances and key pending work, mode and ledger lookup by route. |
| D/codex-rollout-usage.reader.ts:83–89,107–112,255–261 and †L/lane-resume-gate.ts:108 | Rollouts | One sessions tree per env lookup. Resume reads by thread alone. Collector can take a file. | Enumerate roots for import. For resume pass the bound sessions directory only. |
| †E/phase-2-libraries.ts:327 and †B/container.ts:752 | Import composition | Both call the one-root helper. | Supply a deduplicated root list to both hosts. |
| †U/usage-reconciliation.service.ts:494, †apps/ptah-electron/src/activation/usage-import-start.ts:85 and †apps/ptah-electron/src/usage-import/usage-import-worker-composition.ts:73 | Import worker | Already transports lists. | Refresh the list on account changes. Retain root provenance. |
| U/sources/codex.source.ts:26,40,73 and †U/usage-summary.service.ts:54 | Analytics | One source constructed with env or default. Scans that home’s sessions. | Build one source per distinct home and aggregate once. |
| †X/chat/codex-host/codex-chat-host-ports.ts:258 and †X/services/plan-limits-snapshot.service.ts:456 | Existing keyed paths | Pass home or execution identity to owner lookup per call. | Retain this behavior across provider split. |

**Scope of searches.** Production references under libs and apps included env names, literal default paths, home helpers, auth tokens, facet factories, owner calls and usage-root consumers. A dagger identifies additional inventory reads. Additional evidence outside the table appears by path below. Search-only matches such as fixtures, barrel exports and comments are not runtime selectors. †R/select-codex-executable.ts:251 locates a binary under the user bin path. It does not select auth. †R/codex-context.ts:396 and †R/codex-runtime.ts:284 already check profile home. †D/codex-rollout-file-source.ts:4–5 accepts a root.

## Named Claude accounts model

Verified paths use `A/` for `libs/backend/auth-providers/src/lib/accounts/`. Other prefixes follow the inventory. The reuse column is an inference.

| Step | Verified Claude behavior | Generic reuse and Claude-specific limits |
|---|---|---|
| Store and list | SQLite holds profile ID, label and state. Listing excludes removed rows and filters Claude. The service creates `<database parent>/provider-accounts/claude/<profileId>`. A/provider-account.store.ts:48,163,189 and A/provider-account.service.ts:225–259,328 | Reuse IDs, revisions and private directory allocation patterns. Change provider literals, queries and schema validation before reuse. Do not derive paths from labels. |
| Select and admit | Workspace, provider and scope (main or lane) select a profile. Admission accepts only named Claude requests. It resolves the directory, leases the revision, certifies identity and returns the canonical route. A/provider-account.service.ts:37,115–159,266–270,290–304 and A/provider-account.store.ts:386–410 | Reuse scoped selection, conflict checks and leases. A/provider-account-route.ts:32–55 checks real path, filesystem identity and fingerprint. Pass the Codex connection ID through admission. |
| Authenticate | Actions reserve a revision, launch a console and verify status and directory. The certifier rejects an unproved or changed identity. A/provider-account-actions.service.ts:418–454,530–552,732 and A/claude-route-certifier.ts:217–224,297–305 | Reuse operation epochs and exclusion against runs. Replace Claude status, class rules and terminal commands with the Codex RPC flow. |
| Launch | PowerShell and POSIX login scripts set the directory. Certified launches build an allowlisted environment and set both `CLAUDE_CONFIG_DIR` and `CLAUDE_SECURESTORAGE_CONFIG_DIR` to the canonical path. A/claude-login-console.ts:121–122,147–148 and S/helpers/claude-certified-launch.ts:247–250,368–396,432–433 | Reuse a fresh child environment and validate before launch. Codex has its own process builder and home variable. |
| Bind and resume | The store links a run to its lease and an SDK session to the run. Persistence checks provider, identity and physical route. A/provider-account.store.ts:218–226,244–273 and A/claude-named-account-persistence.ts:63–69,147–173 | Preserve immutable binding and fail on mismatch. Substitute Codex workspace, thread and home for Claude SDK identifiers. |
| Collect usage | Active roots include profile ID and canonical directory. The registry unions ambient and named `projects` trees. The signed-in list requires identity. A/usage-profile-roots.adapter.ts:11–24 and S/session-stats/usage-source-registry.ts:10–13 | Reuse separate historical and live lists. Codex uses `sessions`. |
| Probe and identify | The idle probe builds the certified env when given a directory. The live Claude owner uses email and organization. Discovery derives the owner from a stored identity digest and passes profile ID and directory separately. S/helpers/plan-limits/claude-idle-usage-probe.service.ts:47–76,109–134, P/quota/provider-owner.resolver.ts:121–137 and L/limits/plan-limit-owner-discovery.service.ts:541–547 | Reuse route-specific probe inputs. Claude identity and Codex home-bound identity use different keys. |
| Sync harness | H/targets/claude-target.ts:2–13,79–80 writes workspace skills and commands. H/manifest/harness-manifest.builder.ts:740 reads workspace agents. A targeted harness search found no loop over named Claude config directories. | Workspace files serve routes using that workspace. The usage list does not prove home sync. Codex needs explicit enumeration for home TOML. |

## Gaps and risks

**Verified conflict in harness comments.** M/codex-toml-mcp-facet.ts:181–198 describes a locked writer. M/codex-project-trust.ts:116–123 discusses choosing a write scope. But H/targets/rival-targets.ts:19–28 explicitly disables MCP writes. `libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-http/http-mcp-server.service.ts:16–25` confirms per-spawn delivery. D/codex-lane-config.builder.ts:138–153 emits those overrides. A writer method alone does not prove that sync calls it.

**Inferred risks and proposed safeguards**

- **Concurrent processes.** R/codex-account-login-client.ts:85–122, R/codex-account-probe.ts:348–349 and R/codex-account-usage-client.ts:527–528 can each open a process. Home verification catches misrouting. It cannot order a logout against an old read. Serialize credential changes per physical home across hosts. Reject stale completions by epoch. Bind login IDs to the initiating process. Allow independent homes to progress. No concurrent sign-in was tested.
- **Path changes.** The default resolver accepts a truthy override. Runtime trims env and the CLI host rejects explicit empty values. See the first inventory rows and B/codex-lane-runtime-composition.ts:129–143. Reject empty named paths, alias collisions and changed physical identities. A moved home may select a different keyring key. Do not silently fall back to ambient.
- **Config drift.** Read each registered home’s MCP names and trust before constructing overrides. Repeat on config change. A workspace trusted in one may be untrusted in another. Preserve local choices. If a separate feature authorizes mutation, M/mcp-config-lock.ts:61–78 serializes by config path. It does not synchronize different files.
- **Idle accounts.** E/codex-runtime-composition.ts:491–497 throws when no live profile owns the requested home. C/codex-account-usage.service.ts:358–364 allows legacy fallback only for default. Supply a registered idle profile and check account kind before plan reads. Keep stale results from crossing logout or account changes.
- **Plan identity.** R/codex-account-identity.ts:20–35 hashes normalized home plus account ID, else normalized email. Its sign-in digest at :45–51 only detects changes. C/codex-account-usage.service.ts:104–124 wraps the digest under openai-codex. Two homes for one subscription can produce separate owners. Never add their limits as independent capacity without proof.
- **API-key spend.** L/limits/plan-limit-owner-discovery.service.ts:649–658,684–698 explicitly records the same-home key collision and reads observed spend by owner key. P/quota/provider-owner.resolver.ts:472–479 falls back to an unknown home owner. Use a stable, non-secret connection reference consistently on ledger writes and reads. Define how key replacement affects history. Never infer spend from ChatGPT limits.
- **Compatibility.** CLAUDE.md:75–79 requires Electron first and working CLI lanes and benchmark libraries. Keep home selection behind shared inputs. Avoid an Electron-only dependency in B/codex-lane-runtime-composition.ts:100,156–175. The targeted platform-cli search found a provider field at `libs/backend/platform-cli/src/implementations/cli-user-interaction.ts:123` and no home resolver. Preserve that interface. Future checks should cover two simultaneous routes, idle usage, split trust, a changed selection before resume, and import deduplication on both hosts.

**Additional reads.** Besides dagger-marked inventory files, the extra evidence files were CLAUDE.md, R/codex-account-identity.ts, S/helpers/claude-certified-launch.ts, S/session-stats/usage-source-registry.ts, H/targets/claude-target.ts, H/manifest/harness-manifest.builder.ts, H/targets/rival-targets.ts, M/mcp-config-lock.ts and the platform-cli and HTTP MCP service files above. The targeted check of `libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-http/retired-ptah-mcp-slots.ts:74–77,120–132` excluded that path because it targets Antigravity. Other targeted searches used match lines only. No source changes, test runs, builds, private API calls, credential reads or sign-ins.

## Decisions

These are research interpretations. They leave product design and release approval open.

| Decision | Options considered | Evidence | Reversible |
|---|---|---|---|
| Treat the home as a state scope and account assignment as Ptah policy. | Documented state location or vendor guarantee of a single account | OpenAI configuration and keyring references above | Yes, revisit on version change. |
| Count callers that omit home separately from already keyed primitives. | Change all shared services or trace their inputs | C/codex-home-auth.service.ts:40–53 and E/codex-runtime-composition.ts:491–497 | Yes, repeat the trace after wiring changes. |
| Interpret sync coverage as per-home inspection and consistent launch settings under the current policy. | Per-spawn delivery or persistent config writes | H/targets/rival-targets.ts:19–28 and D/codex-lane-config.builder.ts:138–153 | Yes, revisit if the product explicitly changes write policy. |

## Open questions

- **User-reserved.** What vendor terms and distribution constraints apply to multiple managed sign-ins and API-key accounts? Which platforms, versions and storage modes may ship?
- **Provider contract.** What exact API-key ID and migration rules does #1732 specify for previously mixed openai-codex records? The supplied brief names the issue but omits the literal. The targeted shared-source search did not establish it.
- **Persistence and privacy.** Should Ptah keep a second stored key after successful RPC login? What should removal retain for history, and should it ever delete an owned home? See X/handlers/auth/api-key-methods.ts:232–243,318.
- **Accounting.** How should duplicate subscriptions across homes and key rotation within one instance affect reporting? Which historical owner records can be mapped with evidence?
- **Harness scope.** Does #1733 require a new persistent write policy beyond inspecting each home and applying launch config? Current target and server documentation rule out automatic writes.
