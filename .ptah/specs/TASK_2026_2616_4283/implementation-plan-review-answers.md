# Answers to the plan reviews

Two reviews of `implementation-plan.md` (2026-12-25):

- Parent session review: R1-R5 (must change), S1-S3 (should change).
- Independent review by antigravity Gemini (`gemini-4-neon-high`, another model family):
  `implementation-plan-review.md`, verdict REVISE, 14 findings.

The coordinator checked each finding in the code, the SDK, the Electron types or the spec before
any plan change. "Confirmed" means that the evidence was read again.

## Parent review

| # | Finding | Check | Plan change |
| --- | --- | --- | --- |
| R1 | Loopback allowed for every app | Confirmed (plan rule 3.2.2 as written). | 3.2 rule 2: loopback only for a loopback app server; literal private, link-local, CGNAT, metadata and local-name hosts refused; DNS limit stated. |
| R2 | Same-origin 307/308 sends the POST again | Confirmed: `shared/transport.js:62-79`; `streamableHttp.d.ts:82-90`. | 4.2 step 2-3: `redirect: "error"`; then made stricter by Gemini 7 (all requests). Tests in B2b. |
| R3 | Storage of a removed connection stays | Confirmed: no clear path in the plan. `session.clearData({ origins, dataTypes })`, `electron.d.ts:13147,20954`. | 4.1 removal order; B2a and B3 tests, including proof that `clearData` matches a custom-scheme origin. |
| R4 | Two launch tools share one host but one document | Confirmed. | 3.1: path `/s/<spaceKey>/index.html` for each Space; registry keyed by (host, spaceKey); D10. |
| R5 | WebRTC not covered | Confirmed by a live probe. Results went to the parent session only. | 3.3a: `setWebRTCIPHandlingPolicy('disable_non_proxied_udp')` on the shell, B3 probe, owner question Q8. |
| S1 | Show declared hosts | Accepted. | 3.2 rule 9 (connection details, change notice). |
| S2 | Public-suffix wildcards | Confirmed (`*.co.uk` passed rule 3). `tldts` 7.4.13 is in the tree only as a transitive dependency. | 3.2 rule 3: public suffix check in main; B0 adds `tldts` as a direct dependency. |
| S3 | Sidebar wording | Accepted. | Q1 states the issue wording. |

## Gemini review

| # | Severity (reviewer) | Finding | Check | Answer |
| --- | --- | --- | --- | --- |
| 1 | Blocking | Two Spaces of one connection collide on one host | Confirmed. Same as R4. | Fixed with a path for each Space, not with a host for each Space: the parent decided to keep one origin for each connection (D10). The base32 alphabet is now RFC 4648, `[a-z2-7]{26}`, checked in handler and guard. |
| 2 | Blocking | Teardown on a second `load` is racy; an early self-navigation fires only one `load`; the guard is global | Confirmed: `will-frame-navigate` has `frame` and `initiator` (`electron.d.ts:24612-24639`); `create-child-window.ts:27` installs the same guard. | Accepted. 3.3: first-mount-only rule in main, main window only; one-shot document; `did-frame-navigate` and `did-fail-load` watch; teardown on a second `ui/initialize`. |
| 3 | Blocking | Loopback, private and IP hosts, `ws:` in resources, IDN, no caps | Confirmed. Overlaps R1 and S2. | Accepted. 3.2 rules 6-8: `https:` only for resources, all IP literals refused for a public server after normalization, `*.local` and `*.internal` refused, 32 origins a list, 8 KiB CSP, header built from parsed parts only. |
| 4 | Moderate | `worker-src 'self' blob:` loosens the spec baseline | Confirmed: spec lines 274-286. | Accepted. `worker-src` removed. |
| 5 | Blocking | `isEncryptionAvailable()` is not enough; `store()` falls back to plain text; Linux `basic_text` | Confirmed: `electron-secret-storage.ts:30,58-69,152-156,165-167`. | Accepted. 4.1: `storeProtected()` only, backend must be `'protected'`, value checked before use. |
| 6 | Blocking | `space:*` diagnostics not redacted; Sentry; raw error bodies; wrong replay file | Confirmed: `ipc-bridge.ts:675`, `rpc-handler.ts:341`, `streamableHttp.js:317,353`, `replay-recorder.ts:12-19`. | Accepted. 4.1: closed reason codes, per-method redacted mode, no Sentry for raw `space:*` errors, `space:` in `isReplayExcludedRpc`. |
| 7 | Serious | `serverUrl` can be changed to steal the key; GET redirects carry the key | Confirmed: GET path does not read `requestInit.redirect` (`streamableHttp.d.ts:89`). | Accepted. `serverUrl` cannot change; `spaceFetch` forces `redirect: "error"` on every request (D11). |
| 8 | Serious | 404 session expiry wedges the client; a dropped stream hangs 60 s; no socket abort; redirects resend | Confirmed: `streamableHttp.js:152-158,465`. | Accepted. 4.2: 404 resets client and transport with no resend; stream error closes the transport so pending requests fail at once; each POST has its own `AbortController`. |
| 9 | Serious | Shared session; wrong claim about the CDP window | Confirmed: the CDP window uses partition `'ptah-browser-tool'` (`electron-browser-capabilities.ts:514`). | Accepted. 3.3b and 10.3 corrected. Cookie removal for frame requests, `clearData` on removal, `WebContentsView` with its own partition to be evaluated before `frameDomains` or `clipboardWrite`. |
| 10 | Serious | No `io.modelcontextprotocol/ui` capability in `initialize` | Confirmed: spec lines 1496-1510; SDK supports `extensions` (`types.js:456`). | Accepted. 4.2 step 2; B2b test. |
| 11 | Serious | `ui/open-link` through `isSafeExternalUrl` allows `http:` and `mailto:`; no own limit | Confirmed: `navigation-policy.ts:19`. | Accepted. New `isAllowedSpaceExternalUrl`, `https:` only, no IP or local names, 1 a second. |
| 12 | Moderate | `space:` not in `ALLOWED_METHOD_PREFIXES` | Confirmed: `rpc-handler.ts:53,217`. | Accepted. B2a write set and projects include `vscode-core`. |
| 13 | Moderate | Error replies to notifications; `size-changed`; `visibility` default; timer and idle close; tool profile | Confirmed: spec lines 397, 733; `mcp-tool-profile.ts:9`. | Accepted. No reply to notifications; `size-changed` accepted; missing `visibility` means `["model", "app"]`; timer stops in `unauthorized` and backs off in `offline`; Space tools only in a Space dock profile, denied for lanes and external clients. |
| 14 | Minor | Snapshot can race the send | Accepted as a design gap. | Snapshot goes in the same send payload; `selection: []` when sharing is off. |

The reviewer's "unverified" item (cross-origin ES modules from a custom scheme) stays risk 10.3.3,
proved or refuted in B3.

## Open after the reviews

Owner questions Q1, Q2, Q3, Q6 and Q8 (section 12). Implementation waits for the parent's
confirmation that the user approved the plan.
