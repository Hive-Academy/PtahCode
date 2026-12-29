# Remote RPC security re-review

Reviewed `78fdd10cc6` on `feat/remote-access-p1-transport` against D33 and `remote-rpc-method-audit-codex.md`. The method gate fails closed. The operations exposed through some allowed methods still violate D33.

The reproductions below describe isolated regression tests derived from source inspection. I ran the existing focused suites only. I did not change desktop state, run a remote client or test a Windows host.

## Blocking — Remote configuration can replace or clear desktop credentials

`libs/backend/remote-access/src/lib/policy/remote-rpc-gate.ts:263,622–626,680–687` admits `agent:setConfig` with only three field exclusions. In `libs/backend/rpc-handlers/src/lib/handlers/agent-rpc.handlers.ts:840–843,865–883`, serialization wraps the write, but the transition check applies to lane defaults and sandbox mode. Lines 1052–1056 and 1244–1285 route a Cursor key to the host secret store, including deletion for a blank value. Lines 942–946 and 1025–1029 also forward decision-model credentials to the writer. This is a credential mutation even if no secret is returned.

**Reproduction.** In a handler test with a fake secret store, dispatch a remote configuration update containing only a dummy Cursor key. Observe the store setter called without desktop approval. Repeat with a blank value and observe deletion. Expect both to be refused before any write. Use an explicit remote field allowlist and test the decision-model key fields too.

## Blocking — A second configuration route changes host tool and skill permissions

The gate marks `agent:setClaudeBuiltin` host-only at `libs/backend/remote-access/src/lib/policy/remote-rpc-gate.ts:101`. The allowed bulk setter validates string arrays at `libs/backend/rpc-handlers/src/lib/handlers/agent-rpc.handlers.ts:146–156,1008–1011` and persists global Claude tool and skill opt-ins at lines 1158–1185 and 1935–1941. Catalog filtering does not establish desktop consent. These settings affect subsequent main sessions and lanes.

**Reproduction.** Seed a fake workspace configuration with a valid opted-in tool. Confirm the dedicated remote setter is denied. Pass an empty enabled-tool list through the bulk setter and observe the global preference cleared. Repeat with a known skill. Both paths should preserve the desktop preference. Deny both opt-in fields for remote callers.

## Major — Workspace switching can register a second storage root

`apps/ptah-electron/src/remote-access/remote-workspace-admission.ts:93–104,157–164` compares canonical paths. `apps/ptah-electron/src/remote-access/electron-remote-gateway.ts:32–48,61–64` forwards the original request. `libs/backend/rpc-handlers/src/lib/handlers/workspace-rpc.handlers.ts:381–393,410,431` uses that spelling for switching, recent history, import and indexing. `libs/backend/vscode-core/src/services/workspace-context-manager.ts:126–141` checks lexical path membership and creates missing storage. Electron independently ignores an unknown spelling at `libs/backend/platform-electron/src/implementations/electron-workspace-provider.ts:175–183`.

**Reproduction.** In a fixture register one directory and give it a second, unregistered symlink name. Switch remotely using the alias. Admission succeeds and the storage manager creates and activates another registration while Electron retains its original folder list. This demonstrates storage and active-folder divergence. It does not by itself expand the provider's admitted folder list. Resolve switches to an existing desktop registration and prohibit lazy creation for remote switches.

## Major — Agent discovery follows links beyond the admitted root

`libs/backend/rpc-handlers/src/lib/handlers/autocomplete-rpc.handlers.ts:98–109` returns the discovery result directly. In `libs/backend/workspace-intelligence/src/autocomplete/agent-discovery.service.ts:205–214,260–286,358–365,414–439`, the service appends the project agent directory after admission, enumerates Markdown entries and reads them without checking their final targets. A valid agent's prompt is returned. This requires an existing link and a parseable agent document. It does not establish unrestricted reads of arbitrary formats.

**Reproduction.** Use a temporary registered project with a linked project agent entry pointing to a valid fixture document outside all registered folders. Give it a unique name and harmless marker in the prompt. On a cold cache, search remotely for that name. The returned project agent includes the outside marker. Enforce containment at discovery and file open, including linked directories, and keep remote results separate from unrestricted cached results.

## Major — Windows case folding conflates distinct directories

`apps/ptah-electron/src/remote-access/remote-workspace-admission.ts:117–134,160–164` lowercases every Windows path, even when the filesystem distinguishes case. This affects exact switches and descendant checks.

**Reproduction.** Inject Windows admission dependencies with two distinct case-sensitive sibling directories whose canonical names differ only by case. Register one and request the other as a context root. The relative comparison returns an empty string and admits the other directory. This is a modeled case-sensitive Windows configuration. Use filesystem identity for exact matches and verify ancestor identity for containment.

## Coverage and residual limits

- `libs/backend/remote-access/src/lib/policy/remote-rpc-gate.ts:636–675` checks exact known names, reserves the admin prefix and denies missing allowlist entries. The partition test at `remote-rpc-gate.spec.ts:198–220` passed for all 544 names. I counted 534 distinct explicit entries across the two lists, with 379 allowed, 155 host-only and 10 additional admin names. No duplicate literals surfaced.
- `libs/backend/remote-access/src/lib/ws/remote-rpc-dispatch.ts:57–85,107–113` validates one call and forwards the same method. I found no casing, prefix, batch or method-name alias route to a denied handler. Other frames require one of four prompt types from `libs/backend/remote-access/src/lib/ports.ts:60–65` and a safe ID. The bulk configuration issue concerns shared effects across distinct methods.
- Admission lines 9–27,61–74,147–159 inspect named keys one object deep, top-level `root` and switch `path`. Arrays and deeper objects are skipped. I found no confirmed arbitrary-root consumer of a deeper object. `git:watchRoots` uses a separate `roots` array and independently checks folders or confirmed worktrees at `libs/backend/rpc-handlers/src/lib/handlers/git-watch-rpc.handlers.ts:116–145` and `git-root-resolver.ts:164–200`. That can include linked worktrees outside open folders. I found no arbitrary-folder acceptance there.
- Ordinary relative and drive-relative values fail the absolute check. Windows drive-rooted and UNC paths reach canonicalization before a membership decision. I did not verify network-share behavior. Existing direct links are resolved, but missing tails are reconstructed from ancestors at admission lines 99–113. A successful check does not bind subsequent I/O to the same object. A concurrent link replacement between admission and use remains possible. No remote-only mechanism to force that race was established.
- I retained D33's catalog, Git read, in-workspace file view and guarded model/autopilot decisions. No additional yolo bypass was established. This review does not prove all downstream handlers safe.

Focused Jest passed 223 tests in five suites with `--runInBand --coverage=false --runTestsByPath`. Backend gate, dispatch and frames passed 205 tests. Electron admission and dispatch integration passed 18. These suites do not establish the new regression expectations above.

Verdict: FAIL
