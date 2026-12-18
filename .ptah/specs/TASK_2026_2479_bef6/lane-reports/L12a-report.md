# L12a — Codex lifecycle and lane parity

All 26 reported failures were category (a), obsolete fixtures under D35–D43. No category (b) production defects found. Only the two specs and this report changed. No tests or existing assertions removed.

## codex-chat-turn-lifecycle.spec.ts

The shared setup omitted the API launch required at codex-chat-adapter.ts lines 668–690. For API cases only, setup now supplies an installed 0.177.3 selection and fake credential handle in apiLaunch, dispatch admission and an inherited MCP disable list on the profile, and env-key transport on live and resumed identities. Subscription and unknown billing retain their prior setup.

| Failed case | Category | Fixture change exercised |
| --- | --- | --- |
| Model-less pricing across auth change | a | Valid API launch on the first turn, subscription checkpoint accounting unchanged |
| In-turn terminal price once | a | Valid API launch before streaming |
| Detached terminal price once | a | Valid API launch before detach |
| Slow detach publishes once | a | Valid API launch before detach |
| API native usage estimated | a | API launch with env-key identity |
| Unknown price on failed terminal | a | API launch with unpriced model |
| Generic missing rate after missing evidence | a | API launch with unpriced model |
| Missing rate with complete evidence | a | API launch with unpriced model |
| Restored lifetime usage | a | Matching env-key resume identity and launch |
| Exact lifetime cost across model switch | a | Matching env-key resume identity and launch |
| Configured alias without model evidence | a | Valid API launch before usage processing |
| Checkpoint read failure | a | Valid API launch for partial coverage |
| Checkpoint write failure | a | Valid API launch before terminal persistence |
| Unavailable host usage store | a | Valid API launch before terminal persistence |
| Duration-only reopen | a | Matching env-key identity on reopen |
| No duplicate duration write after stats | a | Valid API launch before stats publication |
| Queued completion after interrupt | a | Valid API launch before interrupt |

## codex-lane-parity.spec.ts

The subscription adapter rejected the API profile at codex-app-server-lane.adapter.ts line 555. The harness now binds both to the selected provider. API cases use a fake revision-checked credential source, a simulated supported executable and an env-key context. The executable check is mocked at the runtime boundary. No real process, account or key is needed.

| Failed case | Category | Fixture change exercised |
| --- | --- | --- |
| Spawn through terminal and SDK handle | a | API adapter and source, added no-probe and transport assertions |
| Resume, queue and abort | a | Persist and resume env-key identity |
| Chat and lane policy separation | a | Matching API adapter for the lane |
| Same-home lanes and reopen | a | Provider-bound profiles and env-key identities |
| Command approval | a | API adapter opens the matching sink |
| File change approval | a | API adapter opens the matching sink |
| Permissions approval | a | API adapter opens the matching sink |
| MCP elicitation approval | a | API adapter opens the matching sink |
| Report, deliverable and Ptah MCP contract | a | API adapter opens the requested lane profile |

The previously passing missing-probe test now explicitly binds both profile and adapter to openai-codex. This exercises subscription refusal without an earlier provider mismatch.

## Verification

- Focused in-band Jest by path passed 57/57 lifecycle and 11/11 parity, 68/68 total.
- Both project tsconfig.spec.json no-emit checks passed.
- ESLint passed for both changed specs.
