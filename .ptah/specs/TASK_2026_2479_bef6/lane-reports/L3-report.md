# L3 Codex API context and real-binary verification

**Release blocker for the coordinator — explicit stdio MCP forwarding exposed the fake key.** Codex CLI 0.177.3 excluded PTAH_CODEX_API_KEY from an ordinary Node stdio MCP child, but a second server naming the variable in `env_vars` received it despite both startup guards. Both probes recorded presence only. The test explicitly asserts this behavior. Block user stdio MCP on codex-api chat until mitigated per the plan. Keep lane and background suppression in force. Host policy changes are outside L3.

## Files changed

- `libs/backend/codex-runtime/src/lib/codex-context.ts`
- `libs/backend/codex-runtime/src/lib/codex-context.spec.ts`
- `libs/backend/codex-runtime/src/lib/codex-env-key.runtime.spec.ts` (new)
- `.ptah/specs/TASK_2026_2479_bef6/lane-reports/L3-report.md`

Loaded ddd-architecture. The context passes the handle as process argument eight and forwards the merged provider config. It checks resume provider and transport before startup, verifies ptah-api before committing an env-key identity, and retains provider binding across permission changes. Subscription account probing remains in place. The wire schema requires a provider, and the context rejects contradictory subscription results.

Opening checks the initialized home and the mandatory host callback before the thread RPC. API billing remains unknown until the context has a verified provider and committed identity. Turn start, both steers and compact check current host admission and child identity. Revocation or host errors close the context without exposing host diagnostics. API dispatch requires neither an account read nor subscription limits. Actual credential revalidation belongs to the host callback.

## Real-binary matrix

Linux Codex CLI 0.177.3, discovered via command -v and canonicalized. Ran Jest inside a private network namespace with only loopback up. The harness uses a temporary home, clean child environment, fake credential and random 127.0.0.1 port. Conflicting provider and shell settings in the temporary config tested override precedence. Spike scripts were absent, so the harness follows the spike report.

| Case | Result | Evidence |
| --- | --- | --- |
| API thread/start and turns | PASS | Exact fake bearer on POST /v1/responses, completed turns and usage events |
| Child environment | PASS | Variable present at API spawn and absent at ChatGPT spawn |
| Guarded exec_command | PASS | Function output reported ENV_ABSENT with both startup guards |
| Literal disk scan | PASS | Zero matching regular files under the temp home, including after the MCP probes |
| Same-provider resume | PASS | Same thread ID and another authenticated turn |
| Cross-provider resume | PASS | Context refused before startup and direct keyless binary resume refused with -32600 |
| Cold opens | PASS | Three fresh processes each completed the guarded command and authenticated turn |
| Denied admission and forced exit | PASS | Denial and SIGKILL after open left zero literal matches |
| Default stdio MCP | PASS | Variable absent |
| Explicit env_vars stdio MCP isolation | **FAIL** | Variable present. The characterization test passes by documenting the exposure |
| Separate production endpoint assertion | PASS | Profile metadata and merged config pin https://api.openai.com/v1 |

## Verification

- Focused Jest, runInBand, coverage disabled, runTestsByPath on both L3 specs passed 73 tests in 2 suites. The binary suite ran.
- All codex-runtime src/lib/*.spec.ts by path passed 1,318 tests in 28 suites. Jest emitted a TypeScript config module warning.
- `npx tsc --noEmit --project libs/backend/codex-runtime/tsconfig.spec.json` passed. Ptah diagnostics found zero errors.
- ESLint on the three changed TypeScript files exited 0. Four warnings in codex-context.ts cover file length and three existing preserve-caught-error sites. Nx boundary checking skipped for lack of a cached project graph.

## Unverified

No live credentials, signed-in home, upstream service, billing or real host credential store were used. Windows, other Codex versions, production host wiring, and mitigation of explicit MCP forwarding remain unverified. The disk checks establish point-in-time counts only. The loopback substitution exists only in the spec.
