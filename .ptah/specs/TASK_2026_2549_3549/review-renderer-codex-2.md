# Renderer re-review

**Verdict — Request changes**

1. **Medium — Decision 50 does not cover invented approval details.** decisions.md:54, permission-request-card.component.ts:135–141,222–227,703–705.
   A non-Pi MCP request with `{chatMode: "ask", action: "spawn"}` gets “Model — agent default” even though it supplied no model or default policy. A target plus revision can also replace the original header with a file path. These go beyond displaying the same input as text. Approval responses are unaffected.
   Keep generic details per decision 50, but gate the inferred model and file summary on trusted Pi provenance or have the Pi host supply the default explicitly. Add collision cases to permission-request-card.component.spec.ts:458.

2. **Low — Model deduplication hides the source of an explicit override.** permission-request-card.component.ts:185–190, agent-spawn-environment.service.ts:148–151,205–207.
   A configured spawn can carry the same model in configuredAgent.model and options.model. Only the first label survives, making an explicit choice look identical to an inherited one. Skip only options.model when it mirrors a top-level session model. Test both sources together at permission-request-card.component.spec.ts:280.

3. **Low — The CRLF regression test would pass without the fix.** permission-request-card.component.spec.ts:419–424, browser-approval.ts:41, browser-approval.spec.ts:8–18.
   A lone CR already produced a marker. Use CRLF in the shell test and assert U+000D followed by LF. Add a diff with CRLF before and LF after. JSON serialization preserves the distinction as escapes, so the diff should assert those escapes.

The other fixes hold. Structured arguments and arrays retain boundaries and empty containers as JSON. Angular interpolation renders text without interpreting HTML. Browser CRLF normalization remains unchanged. The labeled, focusable details region sits outside the header alert and the computed signals track request changes under OnPush (permission-request-card.component.ts:216–218,271–283,370–388,475–487).

Focused Jest passed both suites, 45/45 tests. Accessibility review covered markup and DOM assertions only.
