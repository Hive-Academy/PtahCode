REVISE

1. **Resolved.** D-9 preserves pin behavior. `workspace-llm-resolver.ts:902-938,993-1014,1050-1076` fixes `apiKey` and both CLI spellings to their respective methods. Only bare `anthropic` probes both, API first for active API and CLI first otherwise. Bare pins cannot express API exclusivity today. That is a pre-existing limit. Returning the winning method’s ID addresses the runtime mismatch.

2. **Not resolved — Serious regression.** API → CLI already works, including for fresh API sessions. The reverse also works today. `active-provider-resolver.ts:165-166` and `workspace-provider-profile-resolver.ts:988,1011` give both methods `anthropic`, so both resume guards pass (lines 409-436 and 508-516).

   Start with an `anthropic` session, resume under CLI, close it, then switch back to a valid API key. Under §8.2, a successful `updateProvider` stores `claude-cli` (`sdk-agent-adapter.ts:1808,1847-1861`). The next API resume fails. A failed write leaves the old ID and permits the switch. New CLI sessions also lose API resume. This contradicts D-10 and D-11.

   **Fix** Allow both directions between the two direct Claude IDs for Claude SDK resume, persisted identity reconciliation and tab/carry-over comparisons. Keep live pins, other providers and all non-provider identity checks strict. Test new CLI → API and API → CLI → API after both successful and failed writes. If strict reverse rejection is intentional, obtain the capability-removal decision and amend D-10/D-11.

3. **Resolved.** Reconciling the persisted side before strict comparison removes caller-order dependence.
4. **Resolved.** Both carry-over paths share the stored comparison in `evaluate`. Live pins stay strict. Apply finding 2’s policy consistently here.
5. **Resolved.** Separate live catalogues, validation and context windows preserve native CLI model selection.
6. **Resolved.** Exact connection selection precedes owner-prefix matching.
7. **Resolved.** Native status reports CLI and each connection requires its own credential evidence.
8. **Resolved.** Both row formats retain the default label and subagent branding follows the parent when available.
9. **Resolved.** The omitted fixtures have owners, survey exclusions have reasons and the coordinator owns integration regressions. Both chat services are under B4.

**New findings**

- **Low.** §8.2 assumes a stored-side `claude-cli` identity can only arise after rollout. Missing provider metadata already yields that identity through `chat-runtime-profile.service.ts:90-99` and `session-runtime-identity.ts:30-42`. Today both direct methods fail the ID guard for that fallback. Distinguish a synthesized fallback from an actual stamp in the compatibility description and test missing metadata under each method.
