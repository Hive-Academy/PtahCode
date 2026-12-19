# L13a Codex API detection

## Root cause and evidence

The CLI scan cached a missing key across a successful save. In the new service regression test, the first scan returned false, a real NativeApiKeyAccess backed by an in-memory fake store saved the codex slot successfully, and the next detectAll() still returned false before the fix. The two new tests failed before the patch, with 167 others passing. The adapter test also reproduced the missing reason.

- agent-rpc.handlers.ts uses detectAll() for agent:getConfig. Cursor writes invalidate detection there. In contrast, auth/api-key-methods.ts changeCodexKey clears connection checks, auth status and provider models only. Cached CLI detection and CLI models survived the write. Deletion also left a positive lastCompleted result available to getDetection().
- AuthRpcHandlers injects the registered NativeApiKeyAccess singleton. Electron createApi() forwards the credential source whose status reads that singleton for codex-api. The native store maps the provider to the codex slot. No Electron composition or RPC change was needed.
- assertCodexApiExecutableSupported checks only the selected binary when no fallback is advertised. An advertised fallback still must pass. The adapter regression exercises a primary with no fallback and a mocked gate. No version or shell guard was relaxed.

## Changes

The backend invalidation point is libs/backend/cli-agent-runtime/src/lib/cli-agents/cli-detection.service.ts. The singleton listens for committed codex slot revisions, drops codex-api detection and clears the aggregate model cache and pending model lookup. The generation change prevents older scans from repopulating these caches. Other slot writes are ignored and completed subscription detection remains reusable.

The Codex adapter warns with only a fixed reason (binary-resolution, binary-gate, key-status, key-unreadable, key-disabled or needs-key). No thrown message, key hint or executable path enters the warning. The service also omits the API executable path from its success log. Both implementation files and their adjacent specs changed. No frontend changes.

## L13b renderer contract

Cursor returns installed false and cli-matrix-rows.ts infers needs-key from the CLI name alone. For Codex API, reuse that status and credentials action when `cli === 'codex-api' && !installed && codexReason === 'needs-key'`. This uses the existing CliDetectionResult.codexReason field only after the binary gate passes and status is missing. Failed gates, absent sources and unreadable stores do not emit that marker. A saved key with a supported binary returns installed true with the original binary metadata.

After a successful Codex key save or removal, refresh an already mounted matrix through ProvidersSettingsStateService.redetectClis() (agent:detectClis and lane read-backs). Backend invalidation affects the next read and does not push new renderer state. agent:detectClis already explicitly refreshes detection.

## Verification

- Focused cli-agent-runtime Jest passed 169 tests across two suites. Coverage includes save, delete, model availability, unrelated slot writes, subscription cache reuse and fixed warning payloads.
- Project spec TypeScript check passed. Ptah diagnostics found zero errors. ESLint on four changed files exited 0 with one existing adapter max-lines warning.
- No live guard probe, real credentials or Electron visual rerun. This reproduces the stale backend result independently of any additional renderer or local executable issue. The coordinator should recheck the matrix after L13b.
- Electron codex-lane-composition.spec.ts passed 26 tests, including saved, missing, unreadable and absent stores. Combined focused result was 195 tests in three suites.
