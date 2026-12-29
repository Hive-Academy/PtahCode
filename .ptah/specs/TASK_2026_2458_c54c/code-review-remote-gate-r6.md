# Remote gate re-review, round 6

Reviewed `git show b7a33273e0` on `feat/remote-access-p1-transport` against D34 and the r5 report. B1, B2, M1 and M3 are closed for their original reproductions. M2 remains deferred to P2 under D34. I found one switch regression and one existing input-validation gap. Neither establishes a new credential or approval bypass.

## Major — Switching to a registered folder can activate another storage context

`apps/ptah-electron/src/remote-access/remote-workspace-admission.ts:197–203,221–229` takes the first canonical match in registration order, even when the caller supplied the exact spelling of a later registration. `apps/ptah-electron/src/remote-access/electron-remote-gateway.ts:46–59` rewrites the request to that first path.

Two registrations are possible because `libs/backend/platform-electron/src/implementations/electron-workspace-provider.ts:129–138` deduplicates by lexical resolution. `libs/backend/rpc-handlers/src/lib/handlers/workspace-rpc.handlers.ts:289–301,381–393` creates and later selects contexts by path. `libs/backend/vscode-core/src/services/workspace-context-manager.ts:126–141` switches storage using the resolved spelling. Consequently the second registration can be unreachable remotely, and a successful switch can leave the user working in the wrong session context. Both paths remain registered.

**Reproduction.** In an admission fixture register paths A and B in that order, with B a directory alias of A. Have realpath return A for both. Request a remote switch to B. Admission returns A and the gateway dispatches A. Reverse the registration order and the same request dispatches B.

**Fix.** Prefer an exact registered spelling among canonical matches. For an unregistered alias with multiple matches, reject the ambiguous switch. Test both registration orders and verify the dispatched path and active storage.

## Minor — Malformed allowed settings can disable routing evidence

`libs/backend/remote-access/src/lib/ws/frames.ts:15–19` accepts unknown params. `libs/backend/remote-access/src/lib/policy/remote-rpc-gate.ts:709–717` checks field names. The existing setter in `libs/backend/rpc-handlers/src/lib/handlers/agent-rpc.handlers.ts:1135–1137,1935–1941` forwards `disabledClis` unchanged. Electron delegates this key to file settings at `libs/backend/platform-electron/src/implementations/electron-workspace-provider.ts:94–101,216–222`. The cache stores the supplied value and casts it on read at `libs/backend/platform-core/src/file-settings-manager.ts:189–192,232–235`.

**Reproduction.** In an isolated handler test with an in-memory settings store, a registered routing service and one detected CLI, submit an empty object as `disabledClis` instead of a string array. Request routing evidence. `libs/backend/rpc-handlers/src/lib/handlers/routing-evidence-rpc.handlers.ts:69–75,104–110` calls `.includes` on the object and reports the request unavailable. A valid array restores the operation. This gap predates the patch. A nested credential-shaped value in this field remains data under the wrong setting and does not reach the credential writer.

**Fix.** Validate allowed values before any writes, including string arrays for `disabledClis` and `preferredAgentOrder`. Assert malformed updates leave existing settings unchanged.

## Closure checks

- **B1 and B2.** Compared all 33 fields in `libs/shared/src/lib/types/rpc/rpc-agents.types.ts:728–812` with `libs/backend/remote-access/src/lib/policy/remote-rpc-gate.ts:622–659,709–717`. All 22 allowlisted keys exist in the interface. The 11 omissions are the three credential fields, decision-model selection, both Claude opt-ins, disabled MCP namespaces, auto-approval, MCP port, external caller access and browser localhost access. Mixed updates fail as a whole. JSON own keys such as `__proto__`, `constructor` and `prototype` fail Set membership. A synthetic object with inherited fields is outside the JSON frame model.
- **Nested fields.** `libs/shared/src/lib/types/cli-lane-defaults.types.ts:5–8,30–36` restricts lane names and uses strict nullable rows with permission and network enums. Extra credential fields in a row fail parsing. `libs/backend/rpc-handlers/src/lib/handlers/agent-rpc.handlers.ts:865–883,966–972,1070–1080` checks the transition and saves parsed data. Removed rows are considered on both sides at `libs/backend/rpc-handlers/src/lib/remote-access/permission-fields.ts:168–198`. I found no nested route to secret writes, tool opt-ins or a new yolo transition.
- **M1.** A unique canonical match dispatches the registered spelling. Missing registrations are filtered out and switches require an existing target at `remote-workspace-admission.ts:104–129,194–209,217–229`. Ordinary missing descendants require an existing ancestor inside a live root. A missing registration confers no independent access.
- **M3.** `remote-workspace-admission.ts:108–115,137–154` normalizes drive-letter case and separators while preserving directory case. Exact or separator-bounded comparison distinguishes case-sensitive siblings, sibling prefixes, different drives and distinct UNC shares. Drive-relative paths fail the absolute check. Root-relative Windows paths resolve on the current drive and still undergo containment. UNC spelling differences can cause conservative refusals. Windows behavior was assessed from source and the simulated drive tests at `remote-workspace-admission.spec.ts:161–207`. Native Windows and live UNC shares were not exercised.

## Verification

Focused Jest passed 268 tests across seven suites using the requested in-band, coverage-disabled command. Gate and RPC dispatch passed 228, Electron admission and dispatch integration passed 21, and permission fields, transition guard and lock order passed 19. The two finding reproductions are source-derived regression cases. I did not add or run new test fixtures.

Verdict: FAIL
