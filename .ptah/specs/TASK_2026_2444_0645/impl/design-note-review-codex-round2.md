# Codex usage design review, revision 2

Scope limited to the six prior requirements. Line references to R2 are in `design-note-account-ref-path.md`. D-30 is accepted.

1. **Blocking — NOT DISCHARGED.** For upgraded writers sharing a ledger, the write-once rule and matched-route refusal close the fresh-claim race and transient failure (R2:71–74,122–134). S0015 leaves existing claims unbound, and older named writes may have no claim row at all.
2. **Serious — DISCHARGED.** R2:169–180,205–211 requires strict containment on each use, including model lookup, fresh and pending reads, fresh fingerprint checks and a pre-commit check. This guarantee applies to new descriptors carrying the home boundary, with legacy payloads explicitly exempt.
3. **Serious — DISCHARGED.** R2:250–270 puts whole-range totals, checkpoint membership, lane windows and replay multiplicities in one synchronous deferred transaction after readiness, including the case where later writes change billability in place.
4. **Serious — NOT DISCHARGED.** R2:218–231 covers successful updates and a representable durable state, but a failed refresh still has no specified coverage signal and an earlier complete cycle can mask a later partial one. The reconciliation and summary gaps are detailed below.
5. **Serious — NOT DISCHARGED.** Token injection and lazy lookup are correct (R2:235–243), but `usageRoots()` still returns `CodexUsageRootsResult`, whose elements are registry homes (R2:96,108–117), contradicting the conversion to import descriptors at R2:244–246. Deferring admission introduces no separate usage defect because chat already falls back to the selected home (`codex-chat-host-ports.ts:656–668`, `codex-runtime-composition.ts:917`).
6. **Minor — NOT DISCHARGED.** The listed write sets are disjoint, including F5–F7, but F8 names a nonexistent path and F2 omits two specs pinned to migration 14 (R2:305–317). The corrected order also needs a decision on ownership of the input contract for F3.

## 1. Scope continuity and interpretation

**(a) A split is reachable across upgrade.** A named write currently returns the profile ID before consulting the ledger (`codex-usage-ref.resolver.ts:27–44`). If a storeless host selects that same physical home as its own ambient route first after upgrade, it can claim an ambient scope, and later Electron reads that scope while historical turns retain the profile ID. The existing turn-account table has no fingerprint from which to reconstruct this association (`session-store-migrations.ts:288–300`). A legacy string also still maps unconditionally to bare `ambient` (`usage-import-worker-protocol.ts:38–42`), so the all-host invariant cannot cover unbound legacy writers. No equivalent split was found for concurrent upgraded writers using one atomic claim on a previously unused fingerprint.

**(b) A scoped ambient ID is acceptable.** No usage reader or renderer was found parsing or displaying `ambient:<fingerprint>` as a profile. The **exact** sentinel `ambient` has special behavior. It omits the account side row (`session-stats-repository.ts:395–408`), selects legacy event keys (`codex-rollout-usage.reader.ts:125`) and is the default model lookup (`codex.source.ts:89`). All other IDs use the same scoped path. Queries compare equality (`provider-turn-queries.ts:214,244,273,282`), and the summary keys by the full value and logs it on model lookup failure (`usage-summary.service.ts:224,247,410–413,430,551–569`). Searches of `libs/frontend` and `apps` found no renderer consumer of the usage ID. The preview object in `rpc-provider-accounts.types.ts:124–131` is a separate type.

R2:81–84 promises the scoped form for CLI-first, but R2:142 makes ambient eligible. With no existing owner, today's claim awards **bare** `ambient` (`codex-usage-scope.repository.ts:21–36`). That is a legacy ownership decision with consequences for historical attribution. Specify eligibility for an unverified storeless selection explicitly.

**(c) Backfill before any proposal wins.** R2:59–74 adds a nullable column only. Existing `legacy_keys = 1` rows must retain `ambient` and `legacy_keys = 0` rows must retain `'ambient:' || route_fingerprint` (`codex-usage-ref.resolver.ts:43–51`). Otherwise a named proposal can overwrite the effective historical choice. Preserve the legacy owner and historical turn rows. For named history without a claim, seed verified fingerprint-to-profile bindings before accepting ambiguous first claims, or fail closed until the mapping can be established. Explicitly bound the guarantee where old data cannot be linked.

## 4. Coverage and storage

**No status migration is needed.** `usage-import-status.ts:11,31–47` allows an importing patch with omitted timestamps. `usage-cursor-repository.ts:55–63,184–197` updates state and retains both previous timestamps when omitted. An explicit null would clear them.

A refresh exception only logs and keeps prior roots (`usage-import-worker-client.ts:307–322`). Claude and Codex precede the current status loops (`usage-reconciliation.service.ts:63–65,201,591,616,715–725`), and importing with a previous caught-up timestamp and zero malformed rows can still render complete (`usage-summary-status.ts:70–78`). Carry an incomplete result through saved continuation state (`usage-reconciliation.service.ts:455–483,492–497`) and make it override that complete branch until a fully covered cycle finishes, even if the live listing has recovered.

## 6. Batch order and dependencies

**No literal write collisions. There is a forward dependency as specified.** F3's conversion depends on F4's revised listing and descriptor contract (`usage-reconciliation.types.ts:70–79`). Directly importing analytics types from auth would reverse the existing analytics-to-auth edge (`usage-pricing.service.ts:2`). Put the small descriptor and listing types in an earlier neutral contract, for example F1's tokens package, and have F4 reuse them. Alternatively specify a structurally compatible F3 output with no analytics import. F1's fingerprint location itself is viable (`claude-ledger.source.ts:3`).

F4's breaking listing change also leaves old consumers in F5–F8 until they migrate (`codex.source.ts:52`, `usage-reconciliation.service.ts:530`, `usage-import-start.ts:85`, CLI `container.ts:752`, `usage-summary.service.spec.ts:1268`). This is a transition issue, not a parallel write collision. F8 alone owns the summary service and fixture. The SQL interface is at `persistence-sqlite/src/lib/session-store/usage-analytics-sql.ts:13–15` and already exposes the required operations.

VERDICT: REVISE
1. **Blocking** — Backfill legacy scope rows, protect historical named bindings before storeless claims, and define bare-ambient eligibility and the legacy-writer boundary.
2. **Serious** — Specify failed-refresh coverage, Claude and Codex cycle tracking through continuation, and partial summary precedence after a previous complete cycle.
3. **Serious** — Correct the service return type and make the import descriptor contract available before F3 without a reverse library dependency.
4. **Minor** — Remove or correct F8's SQL path and assign F2 `session-store-migrations.spec.ts:21–30,47–48` and `usage-cursor-repository.spec.ts:103–123` for S0015.
