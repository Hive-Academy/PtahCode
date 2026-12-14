REVISE

1. **Blocking — Distinguish new API pins from legacy ambiguous pins.**  
   `implementation-plan.md:45,63` assigns two meanings to the same unversioned `anthropic` input. `workspace-llm-resolver.ts:925-938,1055-1073` already has an explicit `apiKey` case, but the ambiguous case prefers CLI for a CLI workspace and returns `anthropic` even when CLI wins. `providers-settings-state.service.ts:157-165` also collapses both old spellings on recovery. Deleting the override correction at `sdk-query-runner.service.ts:170-177,791-800` makes an incorrect explicit ID reach credential resolution unchanged.  
   **Fix** Specify a distinct encoding for new explicit pins, e.g. reuse the existing stored `apiKey` token and normalize it before runtime. Apply legacy probing only to ambiguous stored input. Derive the returned ID from the winning method. Cover Setup, curator and enhancement reads, writes and undo with both credentials present and each alone. An explicit API choice must never fall back to CLI. If writers must persist bare `anthropic`, specify how readers identify legacy rows before ruling out a migration.

2. **Serious — The session alias accepts fresh API-key sessions indefinitely.**  
   `implementation-plan.md:28,44,56,62` cannot tell a pre-change CLI row from a new API row. Both store `anthropic`. The guards at `workspace-provider-profile-resolver.ts:409-435,511-515` protect stored bindings. Switching to CLI would bypass them and `sdk-agent-adapter.ts:1847-1860` would then restamp the API session as CLI. Even an old ambiguous row loses the previously available reverse switch after restamping.  
   **Fix** Scope compatibility to unversioned legacy identities. Mark new session and tab writes with connection provenance or a version and propagate it to resume and offer checks. Keep current bindings strict. Specify and test the policy for ambiguous rows, switching back and failed metadata writes. Flag any required historical rewrite or deliberate loss of cross-login resume for the reserved decision.

3. **Serious — The runtime checks the alias in the opposite order.**  
   `session-runtime.types.ts:53-58` accepts generic a/b arguments. `codex-app-server/session-runtime-identity.ts:63-73` supplies live first and persisted second, whereas `provider-session-execution.ts:109-118` supplies stored first. Simply replacing equality with the planned stored-first helper can reject the intended resume and allow the reverse.  
   **Fix** Normalize eligible legacy persisted identities at the binding boundary before strict comparison, or explicitly order all callers stored-first. Test both directions before metadata refresh and retain workspace, runtime and account mismatch checks.

4. **Serious — Carry-over offers bypass the planned tab fix.**  
   `message-sender.service.ts:390-397` is only the renderer check. `chat-carry-over.service.ts:387-412` independently tests strict equality and can offer a new session for a resumable legacy CLI chat.  
   **Fix** Assign B4 the same legacy-aware check in evaluate for both check and execution. Test no offer for legacy CLI and an offer for a real change. Keep the live pin checks at `chat-carry-over.service.ts:276-281` and `chat-session.service.ts:1170-1183` strict.

5. **Serious — Catalogue folding can reject models the CLI picker offers.**  
   `provider-rpc.handlers.ts:563-597` registers distinct fetchers and sign-in gates. `workspace-llm-resolver.ts:911-924,979-990` intentionally validates a native pin against its own cache. A nonempty, different API list can cause model-stale under the blanket mapping at `implementation-plan.md:45-46`.  
   **Fix** Share tier keys and Claude model rules while preserving connection-specific live discovery, validation and context-window keys. Extend `workspace-llm-resolver.spec.ts:1273-1292` with conflicting populated catalogues and an unrelated active route. Verify the CLI-only model remains selectable and runnable.

6. **Moderate — Plan-limit selection still treats both credentials as active.**  
   `plan-limit-owner-discovery.service.ts:814-836` treats a selected API ID as the active CLI method during CLI login. Replacing the constant at line 201 leaves that branch intact.  
   **Fix** In B4 compare selected against the exact active connection and fold only when matching owner references. Test selecting API while CLI is active with both credentials configured.

7. **Moderate — Status and eligibility still conflate authentication modes.**  
   `claude-cli-provider-entry.ts:26-31` declares authType none. `llm-rpc-app.handlers.ts:169-178,340-343` copies it, so deleting the old rewrite alone leaves no CLI status. `background-eligibility-facts.adapter.ts:58-70` accepts a stored API key for CLI and a verified CLI check for API.  
   **Fix** Map nativeAuth to cli in status construction. Resolve credential evidence by connection before mapping to the shared background matrix. Test CLI-only, key-only and signed-out states.

8. **Moderate — The renderer loses the default-account label.**  
   `session-list-row.component.ts:52,397-403` hard-codes anthropic. New or restamped CLI rows without a named account lose “Default”. `command-center-start.component.ts:252-257` checks branding only, while `command-center-projection.source.ts:144` hard-codes anthropic for SDK subagents.  
   **Fix** Assign B5 the Claude-family label check and test both row formats. Use the parent connection for subagent branding when available. No stored-versus-active alias is needed in the command-center brand lookup.

9. **Moderate — Disjoint write sets leave survey files unassigned.**  
   No direct overlap appears in `implementation-plan.md:71-78`, but “their specs” misses `auth/ambient-deletion.e2e.spec.ts:66-72` (both scopes still supply claudeCli), `auth/strategies/cli.strategy.spec.ts:77,228` and `di/register.spec.ts:267-278` (tier republish). Survey B lines 116-119 also list cli-engine, usage-analytics, persistence-sqlite and lane-routing outside B4.  
   **Fix** Assign the scope and DI fixtures to B2a and CLI strategy coverage to B2b. Explicitly mark unchanged survey files read-only with a reason, including storage and analytics. Run focused producer-to-consumer regressions after parallel batches converge.

**Verified** — `provider-registry.ts:31,244` registers the native entry. `auth-strategy.types.ts:69-76` selects cli and `provider-env-resolver.ts:266-279` returns an empty env. Removing the camel-case branch is safe once inputs are normalized. Delete both #1757 helpers as planned. Searches across libs and apps found no additional direct ActiveAuth-to-anthropic equality requiring a CLI exception. No bulk rewrite was demonstrated necessary, subject to the compatibility decisions above.
