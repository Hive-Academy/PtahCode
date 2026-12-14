# Phase A code-logic review (independent)

Status: REVISE

## Commit 1 — 98157e0334 registry and param rules

**Blocking B1 — unrestricted response content.** `remote-capability-registry.ts:359–360` shares both file previews. In `handlers/file-view-rpc.handlers.ts:142–154,171–187` the host verifies location and size, then returns decoded text verbatim. An otherwise permitted workspace source file containing a provider token therefore discloses it. This needs a remote content policy or refusal under the stated no-secret requirement. No path escape is required.

The frozen catalog checks completeness against RpcMethodName and defaults unknown and inherited names to host-only (635–648). The specs check catalog equality and rule attachment. `remote-param-rules.ts:68–84,90–107` rejects unknown agent fields, leaves lane parsing to the handler and downgrades standing approvals on both answer paths. Settings set/import are host-only. I also checked `web-search-rpc.handlers.ts:93–101`, which returns only a configured boolean.

## Commit 2 — 23e3fe49db agent discovery containment

**Serious S1 — containment expires before open.** `contained-read.ts:53–75` checks a canonical pathname, then opens it separately. O_NOFOLLOW protects only the final component where supported. A concurrent change to a parent directory can redirect the open outside the root. The handle check establishes regular-file type alone. Bind the open to the admitted tree or verify the opened object against the root before reading. Cover parent replacement in addition to the final-link test at `contained-read.spec.ts:94`.

For stable trees, `agent-discovery.service.ts:218–234,372–400,466–474` validates the project directory and every markdown candidate. A failed check skips the entry. Only the separate home scan at 410–417 takes the unrestricted reader, intentionally tested at `agent-discovery-containment.spec.ts:162`. The cache performs no extra file reads.

## Commit 3 — a2feb671d4 gate rewrite

No independent defect confirmed. `remote-rpc-gate.ts:40–75` checks catalog membership, refuses admin and desktop calls, returns HOST_ONLY for browser-side alternatives and fails closed on rule exceptions. `remote-rpc-dispatch.ts:95–152` forwards normalized params, redacts successful data, removes failed redacted data and replaces gateway rejections and redactor exceptions with generic failures.

The envelope spread preserves error strings. Electron requests redacted diagnostics (`electron-remote-gateway.ts:58–68`), and `vscode-core/src/messaging/rpc-handler.ts:112–114,322–344` replaces thrown messages. A handler returning an error inside successful data still depends on its method policy. The dispatch tests at 94–112 exercise data removal and redactor failure.

## Commit 4 — c71073dd5b command discovery containment

**S1 also applies here** and is counted once. `command-discovery.service.ts:267–292,467–517,584–592` checks the project root, each recursive command directory and each command before parsing. Lines 281–288 and 671–697 independently resolve the skills directory and each final SKILL.md, including linked subdirectories. The lstat at 475 is diagnostic. Only the home walk (528–558) omits containment. The containment specs cover static links, cold and warm searches and failed root resolution. Both project readers still share the parent-directory race at `contained-read.ts:67–75`.

## Commit 5 — ad21b95431 secret vocabulary and redactions

**Blocking B2 — retained strings can carry credentials.** `remote-redactions.ts:144–147,160–175` copies remote names and queued message text verbatim. A queued message containing a device token survives even though the detector recognizes that format. Clearing image bytes and rewriting attachment paths does not protect message text. Deny or project sensitive content before delivery.

**Serious S2 — detector blind spots.** `secret-shape.ts:1–13,31–37` exports a URL userinfo pattern but omits it from the recursive string rules. A short credential in a URL under an ordinary text field passes that scan. Lowercasing alone also misses access_token and api_key fields with short values. The direct regex test at `secret-shape.spec.ts:25` does not exercise the recursive scanner. Git separately checks userinfo at `remote-redactions.ts:126–127`.

Auth projections drop apiKeyHint, nested native keyHint and every provider keyHint (22–25,72–93). Unlisted object fields are stripped and invalid required shapes throw a fixed error. See the dedicated trace below for URL and attachment behavior.

## Commit 6 — a9e081112d permission evaluators and guard evaluate

The guard serializes work, validates transaction identity and method, and refuses remote computation failures with a fixed message (`permission-transition-guard.ts:40–117`). The rejection handler at 56–60 only releases the queue. The caller receives the original rejected promise. The barrel exports the guard and evaluator types.

`permission-evaluators.ts:90–125` restricts settings to known keys, refuses import, computes saved and live changes and requires a prepared lane write exactly when lane fields are present. The guard returns void. The handler supplies the prepared value. `permission-fields.ts:48–91,102–122,146–198` compares stored, effective, SDK, target session, resolved lane and legacy sandbox values as applicable. Existing yolo may remain unchanged by design. The specs cover missing and extraneous preparation, bad state, method mismatch and queue recovery. No independent evaluator defect found for the final states. Intermediate writes are assessed below.

## Commit 7 — 3462c9624d handler migration

**Blocking B3 — split writes can activate a dormant yolo setting.** `config-rpc.handlers.ts:417–428,488–510` checks the final pair but persists enabled first. From disabled with saved yolo, enabling with ask passes evaluation. Between writes the pair is enabled/yolo. A reader can observe it, a crash can preserve it and failure of the second write plus failed rollback can leave it active despite an RPC error. `chat/codex-host/native-session-controls.ts:106–118,139–149` also saves enabled first. The guard serializes writers only. Use atomic persistence or ensure all intermediate and recovery states are safe.

The same issue applies to removing a safe Codex row that shadows legacy danger-full-access. `agent-config/cli-lane-defaults-config.ts:197–211,224–239` writes the row deletion first. The reader at 91–103 then sees the old full-access legacy value until that key is cleared. Test both paths with a read between writes and injected persistence and recovery failures.

| Method | Handler, evaluation and persisted state |
| --- | --- |
| settings:set | `settings-rpc.handlers.ts:241–282,301–314` evaluates the normalized value for the four permission keys in `permission-fields.ts:24–33` and writes that key under ptah. Other keys skip evaluation. The gate refuses remote set entirely. |
| settings:import | `settings-rpc.handlers.ts:492–523,559–560` refuses remote evaluation before secret import or the ptah config key loop. No remote persisted value. |
| config:model-set | `config-rpc.handlers.ts:310–348` evaluates autopilot.enabled before applying it. Omitting autopilot skips both evaluation and that write. The saved resolver at `codex-saved-permission-level.ts:12–23` returns ask unless enabled is true. |
| config:autopilot-toggle | `config-rpc.handlers.ts:403–428,452–522` reuses the evaluated target, writes autopilot.enabled and autopilot.permissionLevel through session controls or fallback, and sets SDK level after persistence. See B3. |
| agent:setConfig | `agent-rpc.handlers.ts:841–881,965–987,1066–1079` prepares the parsed patch inside evaluation and passes it to save. The keys are agentOrchestration.cliLaneDefaults and, when Codex changes, agentOrchestration.codexSandboxMode. Without either field there is no remote lane save. The recomputation fallback at `cli-lane-defaults-config.ts:224–226` cannot rescue a missing remote preparation because evaluation throws first. Readers prefer the row, then legacy, then the default. |

## Commit 8 — b22621356c redacted registry rows

All four frozen rows in `remote-capability-registry.ts:45–46,90–91,307,375` bind the intended functions. `remote-access/src/index.ts:8–13` exports the detector and registry API. The gate and dispatch use the actual callback on every successful data shape. B2 still applies to the resulting payload.

**Minor M1 — clean URLs can change.** `remote-redactions.ts:108–120` rebuilds clean URLs with the URL parser. For example, a clean HTTPS remote with explicit port 443 loses the port. Relative local remotes are hidden. The common clean HTTPS and scp cases are preserved, but literal preservation is narrower than the stated requirement.

## Commit 9 — fa29f072df write-site census

**Serious S3 — incomplete sink detection.** `permission-write-sites.spec.ts:56–62,164–208,222–235` walks the requested tree but recognizes selected callee names only. A bound alias of setConfiguration called under a local name or a direct store.writeGlobal call creates no site even with a literal permission key. There is a real writeGlobal at `chat/codex-host/native-session-controls.ts:118` and resolver.write at 108. These are persistence operations the census does not classify. Add mutation cases for these write APIs and aliases. The owner check at 175–186,710–713 also records presence of evaluate in a shared set without proving it runs before the write.

**Serious S4 — some safe proofs survive an unsafe change.** `permission-write-sites.spec.ts:180–185,259–262,723–731` requires a matching expression or receiver in addition to a nonempty single-line citation. A comment alone cannot exempt a site. But the memory proof pins only the name flatKey. Changing the iterable at `memory-rpc.handlers.ts:926–933` to yield unrestricted settings keys would keep the same expression and count. The audit would still accept it. Bind this proof to the validated source and key producer, with a same-count mutation test.

Six current citations checked out. The Map declarations at `indexing-rpc.handlers.ts:102` and `plugin-rpc.handlers.ts:1095–1096` match entries 339 and 347. The fixed template at `llm-rpc-app.handlers.ts:698` matches 341. The two builtin choices at `agent-rpc.handlers.ts:630–631` match 375. Web search uses the three literals at `web-search-rpc.handlers.ts:263–269` (411). Memory uses parsed triggers and the master switch at `memory-rpc.handlers.ts:906–942` with the closed prefix map at `memory-trigger-config.ts:122–135,320–332` (401). Both structural and closed-set arguments are valid for these current sites.

## Commit 10 — ca67370424 secret sweep

Focused Jest run of `apps/ptah-electron/src/remote-access/remote-response-secrets.spec.ts` passed all 386 tests. Lines 193–201 independently derive expected names from REMOTE_METHOD_POLICIES and compare sorted fixture keys. I counted 375 simple shared rows, two parameterized shared rows and four redacted rows. All 381 fixture entries drive calls, including custom drives at `remote-response-secrets.fixtures.ts:913–916,1166–1173`. None uses the static exemption. The harness registers real classes against partial dependencies, sets a remote source, invokes RpcHandler and manually applies the registry projection (127–187). It does not run the WebSocket dispatcher.

Both controls exercise real failure paths. The pre-fix mode first verifies a seeded internal Gemini hint and obtains the real route, then restores the old projection (147–166). The assertion at `remote-response-secrets.spec.ts:203–205` requires a leak at the nested hint with the masked pattern. The missing-provider mode omits LLM registration (fixtures 196–206), so `auth/effective-route-method.ts:131–155` fails on the missing provider status before leak checking. The storage test also checks the safe error and a deliberately contaminated copy (213–219).

**Minor M2 — missing-provider assertion is imprecise.** `remote-response-secrets.spec.ts:107–114,208–210` accepts any drive exception or failed envelope. Assert the specific provider lookup failure as well so unrelated setup errors cannot satisfy this control. Passing the sweep establishes fixture coverage only. The file fixture supplies plain Review text (91–98), and the queue fixture seeds attachments (fixtures 277–283). Neither tests B1 or B2 in retained text.

## git:remotes and chat:queued-list trace

**git:remotes** — At `b22621356c`, `remote-capability-registry.ts:375` routes to `redactGitRemotes` in `remote-redactions.ts:96–150` from `ad21b95431`. I traced `git-rpc.handlers.ts:1146–1161` through `git-info.service.ts:3592–3647`. Missing root, nonzero Git exit and caught service failures return empty remotes. Cached and fresh populated lists have a name and both URL strings, with an empty string for a missing direction. Both URLs are projected independently. Scheme, host, port and path survive for allowed schemes. Userinfo, the entire query including credential parameters, and fragments are removed. Ordinary user@host:path and clean HTTPS examples survive. Helpers, malformed URLs and suspicious outputs are hidden. Names pass through (B2), and M1 qualifies clean URL preservation.

**chat:queued-list** — At `b22621356c`, `remote-capability-registry.ts:307` routes to `redactQueuedList` in `remote-redactions.ts:152–183` from `ad21b95431`. I traced `chat-rpc.handlers.ts:571–588` and `chat-follow-up-queue.service.ts:403–408,462`. No queue returns empty items. Ordinary lists return snapshots. ID lookups, including abandonment, return empty items with optional receipt, error code and committed flag. Unknown IDs can omit receipt and error code. All five receipt values fit the schema. Upload paths become ptah-upload plus a UUID, other paths become (host file), and image data becomes an empty string. Media type, ID and message text remain (B2). Both methods pass through `remote-rpc-gate.ts:73–75` and `remote-rpc-dispatch.ts:133–152`. Invalid success shapes yield a generic failure and failed envelopes lose data. I found no alternate success branch that skips projection.

## Verdict

**REVISE — 3 Blocking, 4 Serious, 2 Minor.**

- **B1** Shared file preview returns credentials embedded in readable workspace text.
- **B2** Redacted responses retain potentially sensitive queued text and remote names.
- **B3** Non-atomic autopilot and Codex updates can expose dormant full access before the second write.
- **S1** Discovery containment can be invalidated by parent replacement before open.
- **S2** The recursive detector misses URL credentials and common underscored secret fields.
- **S3** The census misses persistence APIs and aliases and cannot establish evaluation order.
- **S4** A reviewed dynamic key can change its source without invalidating the proof.

Minor findings are M1 (clean URL normalization) and M2 (overbroad missing-provider assertion).

I applied the stated no-secret rule to credentials embedded in workspace and message content as well as credentials held by the host. The review used the current worktree and the supplied commit attribution. Focused Jest checks passed 842 tests across 13 suites (386 Electron, 48 RPC handlers, 385 remote access, 23 workspace intelligence). Backend Jest configs emitted module-loading warnings and completed successfully. The race and partial-write findings follow from code order. I did not reproduce them with concurrent filesystem changes or crash injection.

