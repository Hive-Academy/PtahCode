# Phase 5 re-review dispositions

1. **Fixed alias selection and revocation.** Migration 0099 makes directory identity unique. Reads prefer the live device and inode over spelling. The original source must still resolve to the stored canonical path and identity, and hosted consent must match the digest. A path match alone preserves the revision for replacement without authorizing it. Configuration checks the revision and replaces all matching rows in one transaction. The case-preserving mount simulation in `workspace-embedding-settings.spec.ts` checks both directions, stale saves and revocation with one remaining local row. Existing retarget, replacement, missing-directory and copied-consent tests passed.
2. **Fixed read-only settings and UNC roots.** A zero inode permits a local snapshot only. Writes and authorization still require a usable identity. Bare UNC share roots gain the trailing separator Windows expects. The settings handler test simulates a zero inode and refuses hosted configuration. The workspace spec checks share normalization against Node's Windows path resolver and keeps child paths strict.
3. **Fixed alias job lookup.** Cache versioning and vector coverage reuse the job validated under the authorized source root. Row access stays scoped to the caller's partition. The router spec compares versions and verifies non-degraded vector search through a real directory link.
4. **Fixed worker reranking.** The host reports reranker availability with a successful hosted embedding. The bridge tracks that capability per request and clears it on fallback. The router spec covers native reranking, embedding-only providers and local fallback without a local reranker. The review's separate claim about the local guard was incorrect. `isReranker` in `embedder.interface.ts` already rejects an explicit false capability.
5. **Fixed IPv6 failover.** The HTTP transport accepts EADDRNOTAVAIL and EAFNOSUPPORT during connect, plus EAFNOSUPPORT during socket creation. HTTP responses still cannot trigger replay. Transport tests cover a real loopback refusal and simulated failures with one endpoint lookup and two attempts.
6. **Fixed protected-write error reporting.** Rejected protected writes now use the same keychain guidance as a refused write. The settings handler test asserts the exact safe message for an exception containing the secret. Existing authentication storage is unchanged.

## Verification

- Focused Jest passed 173 tests in 9 suites across memory-curator (149), rpc-handlers (8) and persistence-sqlite (16).
- Ptah diagnostics timed out. Direct `tsc --noEmit` passed with a temporary strict config scoped to the 13 changed TypeScript files and their dependencies.
- ESLint passed with one existing max-lines warning in `memory-search.service.ts`. Prettier passed on all 13 files.
- Direct DI lint passed for 2,430 injection sites and 1,139 registered tokens.
- Commands used an isolated HOME. Case-preserving filesystem behavior, zero inodes and disabled IPv6 errors were simulated. UNC handling was checked with Node's Windows path implementation, without a live Windows share.
