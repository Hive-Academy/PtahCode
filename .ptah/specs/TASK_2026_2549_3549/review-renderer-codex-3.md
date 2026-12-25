# Renderer and host re-review 3

**Verdict — Approve**

All three round-two cases are fixed for Pi cards. The child model change preserves the consent checks. Two low-severity display issues remain for other providers that supply a string `chatMode` under decision 50 (decisions.md:54). Neither changes dispatch or the approval response.

## Findings

1. **Low — Model deduplication compares formatted text.** permission-request-card.component.ts:179,191,197–207,464–467. With `{chatMode: "ask", model: "none", options: {model: null}}`, the nested null becomes the string “none” before comparison and disappears. A literal top-level key named `"options.model"` can also match the flattened path. Pi validates the nested model as a string (pi-gate.ts:107). For generic inputs, check the actual parent and field and compare the raw string values before formatting. Add both cases alongside permission-request-card.component.spec.ts:303.

2. **Low — A supplied host and a URL can produce indistinguishable rows.** permission-request-card.component.ts:199–204,361–366. With `{chatMode: "ask", host: "proxy.example", url: "https://docs.example/"}`, the supplied and derived hosts both get the label “Host” and Angular tracking key `host`. This makes their origins ambiguous and violates the loop’s unique-key requirement. Give the derived row a distinct key and label such as “URL host” when both exist. Extend permission-request-card.component.spec.ts:365 with the collision.

## Verified fixes

- **Lane and session cards.** pi-gate.ts:156–182 supplies the lane default only for an unconfigured spawn without a model. Session cards omit private consent and generation fields. The renderer preserves the configured agent model and different overrides. Only `file` and `read` qualify for the Pi target summary (permission-request-card.component.ts:150–159,686–688). The previous MCP collisions are covered at permission-request-card.component.spec.ts:284–316.
- **CRLF and accessibility.** permission-request-card.component.spec.ts:457–481 checks the marker followed by LF, escaped diff line endings, and separation of the alert and labeled details. browser-approval.spec.ts:32–39 checks both normalization modes. Values use Angular text interpolation (permission-request-card.component.ts:351–371).
- **Child model and consent.** chat-session.service.ts:1902–1910,1952–1955,2249–2258 gives explicit pins priority, then uses Pi consent before generic settings. The resolved model must match consent, and dispatch rechecks the consent stamp and live route (chat-session.service.ts:1859–1881,2321–2341). chat-session-provider-profile.spec.ts:775–824 covers route drift, consent changes, unpinned preview and launch, and a mismatched preview pin.

## Focused checks

Jest passed 239/239 tests across five suites. The two renderer suites passed 50, Electron Pi gate passed 76, Electron Pi child passed 25, and RPC provider profile passed 88. The RPC run emitted a Jest configuration module-loading warning and completed successfully. Review covered source and Jest DOM assertions. Live Electron and screen-reader behavior remain unverified in this lane.

## Follow-up

**Verdict — Approve.** Both low-severity findings are resolved.

1. permission-request-card.component.ts:177–200 compares the raw string only for the nested `options.model` field and assigns unique keys in encounter order. The nested null and literal dotted key both remain visible (permission-request-card.component.spec.ts:457–465).
2. permission-request-card.component.ts:208–217 labels the derived value “URL host” when the same object owns a `host` field. The regression test checks both labels, values and key uniqueness (permission-request-card.component.spec.ts:467–475).

Focused Jest passed all 52 tests across the card and browser approval suites. ESLint passed for the component and its spec.
