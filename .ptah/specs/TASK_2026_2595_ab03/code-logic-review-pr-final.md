APPROVED
Major — Fixed. Background starters and joiners follow replacements and receive stale when a newer failure supersedes the result. Callers without background retain their cache and response behavior.
Minor — Fixed. Both CLI consumers use single-token injection on the tracked container. The Codex child resolves its own runtime. The once-only hook captures the cached service on first use and unused hosts skip disposal.

Minor — libs/backend/auth-providers/src/lib/quota/plan-usage.service.ts:694–700
Start three named Claude reads A, B, C for one account with distinct route keys, as in plan-usage.accounts.spec.ts:133–140. A is a background caller. Let all succeed in order C, B, A.
C caches available and clears its mark. B marks A before returning C’s newer cached result at line 700. A also returns C’s result, but withDoubt downgrades it to stale. This affects A’s waiters only.
Skip marking older flights when a higher-sequence cache entry already exists. Preserve sourceInvalid handling. Add a reverse-completion regression test.

The 48-case settlement model found four false stale cases (C succeeds first, then B, then A, either outcome for B and A). No false available result surfaced.
Replacement transfers pins and waiters. Aborting a waiter rejects its returned chain while join handles late rejection. The added then leaves no detached rejection.
Focused Jest passed all 100 plan usage and 25 shutdown tests. No open Blocking or Serious defect found in origin/main...HEAD. D7 remains deferred as present on main.
