## Cases

The nine timeout cases and the delivery failure correctly attribute closure to Ptah. Their appended retry instruction was a regression because the unattended policy already forbids retrying the same call. They now tell the agent to continue with other work and report the blocked call to the parent via `ptah_agent_report`. The policy explanation, allowlist, and explicit no-retry instruction remain in the result. The handler selects the guidance in `sdk-permission-handler.ts:132` and preserves the policy text when appending the prompt outcome in `sdk-permission-handler.ts:1277`. The shared formatter retains its existing default guidance for callers that do not supply a replacement.

File references in the table are relative to `libs/backend/agent-sdk/src/lib`.

| Failing case | Disposition and change | Spec |
| --- | --- | --- |
| Write outside the root | Regression in retry guidance. Assert host timeout and parent reporting. | `sdk-permission-handler.unattended.spec.ts:451` |
| Edit escaping with `..` | Regression in retry guidance. Assert host timeout and parent reporting. | `sdk-permission-handler.unattended.spec.ts:456` |
| Write without a path | Regression in retry guidance. Assert host timeout and parent reporting. | `sdk-permission-handler.unattended.spec.ts:460` |
| Chained Bash command | Regression in retry guidance. Assert host timeout and parent reporting. | `sdk-permission-handler.unattended.spec.ts:461` |
| Bash command outside the allowlist | Regression in retry guidance. Assert host timeout and parent reporting. | `sdk-permission-handler.unattended.spec.ts:462` |
| Foreign MCP tool | Regression in retry guidance. Assert host timeout and parent reporting. | `sdk-permission-handler.unattended.spec.ts:463` |
| WebFetch | Regression in retry guidance. Assert host timeout and parent reporting. | `sdk-permission-handler.unattended.spec.ts:464` |
| WebSearch | Regression in retry guidance. Assert host timeout and parent reporting. | `sdk-permission-handler.unattended.spec.ts:465` |
| Unknown tool | Regression in retry guidance. Assert host timeout and parent reporting. | `sdk-permission-handler.unattended.spec.ts:466` |
| No webview | Regression in retry guidance. Assert that Ptah could not show the prompt and directs the agent to report the blocked call. | `sdk-permission-handler.unattended.spec.ts:545` |
| Abort during pending permission | Intended interruption result. Assert the exact interruption message so continuation guidance would fail the test. | `sdk-permission-handler.unattended.spec.ts:548` |

All eleven cases assert `interrupt: false` and zero pending timers. The timeout cases also verify the prompt stays pending up to its configured deadline.

## Tests

Jest runs used `npx jest --config libs/backend/agent-sdk/jest.config.ts --runInBand --coverage=false --runTestsByPath` with the named spec under `libs/backend/agent-sdk/src/lib`.

| Check | Result | Log under `.ptah/tmp` |
| --- | --- | --- |
| Unattended spec before edits | 41 passed, 11 failed | `fc4-before.log` |
| `sdk-permission-handler.unattended.spec.ts` | 52 passed, 0 failed | `fc4-unattended.log` |
| `sdk-permission-handler.spec.ts` | 125 passed, 0 failed | `fc4-permission.log` |
| `npx tsc --noEmit --project libs/backend/agent-sdk/tsconfig.lib.json` | Exit 0, no diagnostics | `fc4-typecheck.log` |
| `npx eslint` on the four changed TypeScript files | Exit 0, 0 errors and 4 warnings. One file-length warning and three non-null assertion warnings. | `fc4-eslint.log` |

The search under `libs/backend/agent-sdk/src` for “permission request expired” and “could not be delivered to the UI” found only the two assertions in the unattended spec before editing. A follow-up search returned zero matches.
