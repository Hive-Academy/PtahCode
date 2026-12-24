VERDICT: REVISE

## Original findings

Plan references are to the revised implementation-plan.md. Status describes design coverage.

1. **Resolved** — Plan:93-95 restricts Code Mode to one-argument decide and hides route writers and readers. Preserve host access as described below.
2. **Resolved** — Plan:25-28,73,121 requires current verification and unpinned reranking even for route-only, expired and republished pins.
3. **Accepted risk** — Plan:61-66 separates authenticated lanes and fails closed on missing identity in enabled hosts, while SDK subagents share parent authorization and unsupported hosts retain legacy behavior.
4. **Still open** — decisions.md:10 accepts attempt instead of failure, but Plan:86-87 cannot establish attempts for all primary kinds.
5. **Resolved** — decisions.md:12 and Plan:76-77 explicitly refuse an unknown resume with an unverified lane and preserve trusted records.
6. **Resolved** — Plan:80-84,129 mandates sanitized dispatch through HTTP and Code Mode with manager-level assertions.
7. **Still open** — Plan:48-57 separates most injected text and defers answers, but generated resume prompts still replace the entry despite decisions.md:8.
8. **Accepted risk** — Plan:101-105,111-112 assigns both warnings and adopts the dual event accounting in decisions.md:11. Refusal totals change meaning.
9. **Resolved** — Plan:39-44 specifies whole-message extraction, inventory resolution, longest identifiers and rejection of ambiguous aliases.
10. **Resolved** — Plan:96,101-103,112 covers help, refusal guidance and visible replay warnings.

## New Blocking or Serious problems

### Blocking — Moving helpers off the host route object can disable routing and audit

Plan:93-95 moves helpers into a binding that only agent-namespace.builder.ts:655 reads today. HTTP uses ptahAPI.route for resolution and both audits (protocol-dispatcher.ts:1486-1488,1586-1593,1690-1691). Stdio does the same (agent-tool.dispatcher.ts:503-505,563-564,686). Missing readers cause route refusal or native fallback (spawn-route-resolver.ts:365-368,663-676). The direct decide handler also supplies trusted context (route-tool-handlers.ts:112).

Keep the full host namespace and project a decide-only wrapper at protocol-dispatcher.ts:4904-4907, binding the caller internally. Alternatively migrate both dispatchers and audits to getBoundSpawnRoute(ptahAPI.agent) before removing helpers, preserving directly supplied test/legacy routes. Test real HTTP and stdio route selection and audit alongside bridge isolation.

### Serious — The attempt mark can be premature or impossible

Plan:86-87 equates selection with attempt. HTTP and stdio can still refuse after selection and before invocation (protocol-dispatcher.ts:1573-1586, agent-tool.dispatcher.ts:559-564). Code Mode also has role resolution before launch (agent-namespace.builder.ts:789-806,880,1067-1071). Marking at selection unlocks a fallback without dispatch. Marking only on running misses launch failures.

Record once at the actual primary dispatch boundary, after preflight, scoped to owner, route, phase and original executor. Pass trusted metadata into the common namespace for both CLI launch branches. Cover direct transport adapters without that namespace at their invocation boundary. Test preflight rejection, launch exception, successful dispatch and replay.

Only lane cards pass route and phase IDs. Agent and ptah_session_start omit them (lane-routing/src/lib/brief/do-args.ts:29-40,43-63). The resolver declines those primaries (spawn-route-resolver.ts:558-568). Limit the automatic fallback exception to lane primaries until trusted correlation exists. For other primaries require a verified override or a fresh decision. Update Plan:127 accordingly.

### Serious — Generated resume text can grant authorization

Plan:56 calls replacement fail-closed. chat-view.component.ts:1750-1752,1777-1779 sends generated text containing agent metadata through ordinary chat. Matching that text can grant a lane by mention. Even an empty replacement revokes a valid pin contrary to decisions.md:8. Carry an explicit generated-action origin from both buttons through the queue and skip registry mutation. Assign the frontend change in Plan:113 and test a lane name in generated metadata plus preservation of the previous pin.

## Notes for implementers

- sqlite-routing-bypass.store.ts:48-57 counts each kind independently. The pair adds one routed spawn and one enforceRefusals, with no pinned increment. Refusals will include ignored pins on successful launches. Document that counters overlap and cannot distinguish hard denials without a discriminator.
- No inherent ID collision exists. spawn-bypass-audit.ts:84-99 uses agentId for starts and :109-116 uses a refusal prefix only for policy-unjustified-pin. Add a dedicated replacement branch on actual start using agentId and a stable distinct ID such as ignored-pin:<agentId>. Skip the original pinned branch. Duplicate IDs are silently ignored (sqlite-routing-bypass.store.ts:31-36). Test replay and no routed event on launch failure.
- Clarify Plan:74-75,127 so refusal of an early fallback means ignoring the override and starting the eligible primary per decisions.md:7. Keep the existing non-lane refusal when no CLI primary can start.
