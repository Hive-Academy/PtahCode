# L14b review fixes

All four findings confirmed within the assigned backend scope.

| Finding | Evidence and change | Focused coverage |
| --- | --- | --- |
| F1 blocking | Host profiles carry the gateway consumer, but the thread builder returned early for every non-chat consumer outside lane and background. API gateway now shares chat's D43 disable table and stdio refusal. Other API consumers outside the dedicated lane and background branches fail with codexApiConfigRejected. Subscription behavior stays unchanged. | 22/22 MCP config tests including unknown consumer and gateway stdio with subscription control. Two additional host cases check gateway thread/start and thread/resume frames for disabled inherited servers and retained Ptah HTTP configuration. |
| F3 major, chat only | Discovery previously dropped names matching overrides. Incomplete discovery, inherited ptah and any override collision now fail before key access. Successful discovery passes all names in a frozen copy. | 115/115 host tests shared with F1. One new HTTP collision test checks refusal, no key read and subject revocation. Existing incomplete and reserved-name cases pass. |
| F8 minor | The subscription catalog displaced live API models and classification ignored API-only installs. The API picker now prefers a nonempty API catalog with subscription fallback. Classification uses API models when subscription models are absent. | 20/20 model tests including distinct lists, empty API fallback and API-only provider-reported classification. |
| F12 nit, backend only | Repository grep found one declaration and five calls in its own spec. Ignored task specs contained historical Markdown references only. Removed forCodexActivation and moved the revision, write overlap and error checks to forCodexApiLaunch. Post-edit code search found zero references. | 19/19 native API key tests. |

## Verification

- Focused Jest under the verification lock passed 176/176 across four suites, counting each once. Jest warned about loading TypeScript config as an ES module. An initial RPC fixture typing error was corrected using the adjacent discovery mock pattern.
- All three focused tsconfig.spec.json checks passed after the correction. No concurrent-lane errors observed. Separate Ptah diagnostics left eight files unchecked at its 1024 MB memory limit.
- ESLint on eight changed TypeScript files returned zero errors and one existing max-lines warning in codex-chat-host-ports.ts.
- Gateway coverage inspects fake-child frames. No real binary or live host run. Lane adapter and frontend portions remain outside L14b. No dedicated Codex or Jest CLI skill was available.
