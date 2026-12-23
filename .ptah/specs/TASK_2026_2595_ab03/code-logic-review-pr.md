REVISE
1. Major — Partially fixed. D9 protects subsequent cache hits with or without a saved reading. A routing caller joining the marked flight can still receive confirmed room.
2. Minor — Fixed. D10 disposes plan usage after backfill stops and before agent teardown. The disposed flag blocks later reads immediately. The race clears its timer and disposeSubsystem catches even late rejections.

Major — libs/backend/auth-providers/src/lib/quota/plan-usage.service.ts:404–418, 723–758
Start a slow Ollama Cloud routing read with allowCliFallback enabled. A separate same-owner refresh without fallback fails during credential lookup. Before the slow read finishes, route again with fallback enabled.
The second route joins the marked flight. Its late success stores supersededBy but returns an available snapshot directly to the waiter. Only cache hits check the mark. The regression test at plan-usage.service.spec.ts:1744 waits for the older flight to finish before routing.
Prevent background waiters from treating a superseded result as current. Test the second route before resolving the slow read.

Minor — libs/backend/cli-engine/src/lib/bootstrap/shutdown-host-runtime.ts:186
A minimal command that never reads limits can first construct PlanUsageService during teardown. container.ts:764 registers it before the full-mode branch at 1038. isRegistered checks registration, and resolve invokes the lazy factory (auth-providers/src/lib/di/register.ts:502–518), potentially loading ledger state and attaching listeners just to exit.
Track the created instance for disposal without forcing construction. Missing registrations are skipped and partial resolution failures are caught, so teardown continues.

Flight checks — Normal release follows settlement. Antigravity invalidation transfers waiters and pins, redirects and aborts the old flight. Last-waiter cancellation releases and aborts it. Aborted provider successes cannot settle. Flight and cache use the same owner/session key. A later successful read replaces the marked entry without inheriting the mark.
Focused Jest runs passed — 98 plan usage tests and 23 shutdown tests. D7 excluded as requested.
