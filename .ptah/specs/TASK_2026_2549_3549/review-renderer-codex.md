# Renderer review · TASK_2026_2549_3549

**Request changes.** Distinct Pi operations can look identical, and the new presentation can apply to other providers.

## Findings

1. **High** — permission-request-card.component.ts:184–209, pi-tools.ts:319, pi-gate.ts:111–112.
   `files: ["a, b"]` and `files: ["a", "b"]` both display `a, b`. Empty arrays and objects vanish without a count.
   Ptah arguments lose parent names, equal leaves collapse across paths, and an entire array of objects becomes “1 more value” with no way to inspect it.
   Render `arguments` and arrays as complete formatted JSON text, including empty containers. Limit deduplication to the known mirrored session model. Replace the lossy expectations in permission-request-card.component.spec.ts:388.

2. **High** — permission-request-card.component.ts:185, browser-approval.ts:37, pi-operations.ts:375–380.
   A write changing only CRLF to LF displays identical before and after text. The shared marker helper strips carriage returns in CRLF pairs.
   Add a Pi-only option to preserve CR so the existing U+000D marker appears. Test a line-ending-only change and keep browser defaults.

3. **Medium** — permission-request-card.component.ts:136–142,248–258,467–478,654,694.
   Any provider’s MCP input with a string `chatMode` gets Pi details and potentially a Pi file summary. The new block and minimum-width classes also apply unconditionally.
   Gate the details, summary and sizing on trusted Pi session/provider identity passed to the card. Add a non-Pi case with the same input at permission-request-card.component.spec.ts:435.

4. **Medium** — permission-request-card.component.ts:262–268,343,352–386.
   The entire Pi diff sits inside an assertive atomic alert. A countdown update can reannounce up to two 1 MiB file bodies. “Approved tool inputs” also implies approval before consent.
   Use the browser card’s group and header-only alert pattern for Pi. Name the focusable region “Proposed tool inputs”.

## Other checks

- Traced lane spawn, resume, message, child start, send, stop and close. Resolved modes, target, configured agent, options, spending, model and delivery follow the host fields. Shell rights, command, cwd, timeout, file revision, target and web host/full URL are reachable.
- Angular interpolation keeps values as text. The computed model tracks the request signal under OnPush. The scroll region is keyboard focusable and actions remain outside it.
- pi-settings.component.ts:26,72,92,121,167,187 — the shrinkable block host and explicit minmax(0, 1fr) tracks address intrinsic select width in the narrow drawer.
- Static review of the fixed snapshot only. No Jest run or rendered drawer measurement.
