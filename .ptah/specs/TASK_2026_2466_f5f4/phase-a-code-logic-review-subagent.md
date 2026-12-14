# Code Logic Review (subagent) — Areas 1-6, `TASK_2026_2466_f5f4`

Scope: strictly the six named areas of the host-only remote-access capability registry.
Every file below was read in full (not only the lines named in the brief) before judging it.

## Area 1: Registry fail-closed behavior

Files read in full: `remote-capability-registry.ts`, `remote-capability-registry.spec.ts`,
`remote-rpc-gate.ts`, `remote-rpc-gate.spec.ts`.

Traced the actual runtime path, not the type claim:

- `remote-capability-registry.ts:460-464` `remotePolicyOf()` uses `Object.hasOwn` and falls
  back to the frozen `HOST_ONLY` constant for anything not an own property of
  `REMOTE_METHOD_POLICIES`. This also defeats a `constructor`/`__proto__`/`toString`
  lookup (inherited properties are not "own"), confirmed by
  `remote-capability-registry.spec.ts:109-114`.
- `REMOTE_METHOD_POLICIES` is declared `as const satisfies Record<RpcMethodName,
  RemoteMethodPolicy>` (`remote-capability-registry.ts:49,450`), so the compiler rejects a
  build that is missing an entry for any method in the `RpcMethodName` union — the registry
  cannot silently omit a newly added RPC method. `remotePolicyOf`'s runtime fallback then
  covers the only way a method could still reach it unclassified: a value in `RPC_METHOD_NAMES`
  that predates a registry rebuild.
- `remote-rpc-gate.ts:40-76` `checkRemoteRpc`: unknown method name (not in the live
  `RPC_METHOD_NAMES` set) → refused (`unknown-method`) before policy lookup even runs
  (line 41). `desktop-admin` → refused. `host-only` OR `remote-fallback` with
  `via: 'browser'` → refused with `HOST_ONLY`. Only `shared` and `remote-fallback`/`redacted`
  fall through to the allow path. A `policy.params` rule that throws is caught and converted
  to the same `forbidden` refusal (line 68-70) — a parameter-rule bug fails closed, not open.
- `remote-capability-registry.spec.ts:28-35` asserts the registry is frozen (object and every
  value) and exactly matches `RPC_METHOD_NAMES`, so an added RPC method without a registry row
  cannot ship.

No defect found in this area. The fail-closed behavior is enforced in three independent
layers (compile-time completeness, frozen runtime map, `Object.hasOwn` lookup with a
restrictive fallback), and the gate correctly refuses before ever returning `allow: true`
for anything but `shared`/`redacted`.

## Area 2: `git:remotes` and `chat:queued-list` redactions

Files read in full: `remote-redactions.ts`, `remote-redactions.spec.ts`, `secret-shape.ts`,
plus the real handlers that produce these responses (`git-info.service.ts:3598-3649`
`computeRemotes`, `chat-rpc.handlers.ts` `registerFollowUpQueue`).

- `redactGitRemotes` (`remote-redactions.ts:141-150`) projects through a strict zod schema
  requiring `fetchUrl`/`pushUrl` as plain strings (not optional). The real handler
  (`git-info.service.ts:3598-3649`) always initializes both to `''` and never leaves them
  `undefined`/`null`, so the schema never rejects a real response — the redaction cannot be
  bypassed by hitting the `project()` throw path and falling into the dispatcher's generic
  failure response (verified at `remote-rpc-dispatch.ts:133-149`, which does fail closed on a
  throw, but it's not the live path here).
- `redactUrl`/`projectUrl` (`remote-redactions.ts:105-131`): for `scheme://` URLs it
  reconstructs from `new URL()`'s `protocol+hostname+port+pathname` only, which structurally
  drops `username`/`password` (userinfo) and `search`/`hash` (query tokens, fragments) — this
  is a real strip, not a type narrowing. A protocol outside the allow-list
  (`http/https/ssh/git/file`) is hidden. SCP shorthand (`user@host:path`) and absolute local
  paths are passed through only when free of `?`, `#`, `@`-after-colon, userinfo pattern, or a
  transport-helper `::` prefix; otherwise hidden. `redactUrl` independently re-scans the
  *emitted* value with `findSecretShapes` and the userinfo/query-char/helper-prefix checks
  (line 125-129) rather than trusting the classification that produced it — defense in depth
  against a parser quirk in `projectUrl` itself.
  - Confirmed via `remote-redactions.spec.ts:89-160`: credential-bearing userinfo, query
    tokens, malformed/`[bad` URLs, `ftp://`, `ptr1.` device tokens, long key-shaped strings in
    scp form, and git transport-helper syntax (`ext::...`, `persistent-https::...`) are all
    hidden; clean `https/ssh/git/file`, IPv6 literal, Windows drive, and plain scp-shorthand
    remotes are preserved unchanged. This matches the stated requirement.
  - Residual (not flagged as a defect): `hasHelperPrefix` only inspects the first path
    segment (up to the first `/` or whitespace). A `::` occurring deeper in an scp-shorthand
    path (e.g. `git@host:path/to::rest`) would not be caught by that specific check. This data
    is sourced from `git remote -v` on the *host's own* repository config, not from remote
    caller input, and git's transport-helper syntax only triggers at the start of the string,
    so this is a theoretical gap with no demonstrated secret-leak or command-injection path. Not
    raised as a finding; noted for completeness since it touches the exact function under review.
- `redactQueuedList` (`remote-redactions.ts:160-183`): the `queuedItem` zod schema's `files`
  and `images` members use `.transform()` to rewrite every array entry
  (`redactFile`/`() => ''`) rather than deleting a field after the fact, so a shape that
  matches the schema cannot retain raw content. `images[].data` is always blanked regardless
  of content. Confirmed against the real handler's output shape via
  `remote-redactions.spec.ts:209-287` (desktop paths → `(host file)`, upload UUIDs →
  `ptah-upload:<uuid>`, Windows paths, extensionless uploads, all three optional receipt
  fields present/absent, and extra fields/`password`/`token` siblings dropped).
- Registry wiring: `remote-capability-registry.ts:307,375` routes `chat:queued-list` and
  `git:remotes` through `redacted(redactQueuedList)`/`redacted(redactGitRemotes)` respectively,
  confirmed structurally equal via `remote-capability-registry.spec.ts:68-79`.

No Blocking/Serious defect found in this area.

## Area 3: Key-hint redactions

Files read in full: `remote-redactions.ts`, `secret-shape.ts`, `remote-redactions.spec.ts`,
plus the live data source for `availableProviders` (`auth-status-cache.ts:300-380`) and a
broad search of every `maskedKeyDisplay` producer in `libs/shared/src/lib/providers/entries/*`
and `provider-registry.ts`.

- `redactAuthStatus` (`remote-redactions.ts:72-76`) deletes `apiKeyHint`. The
  `nativeApiKeyStatus` member of the schema (line 22-25) uses `.transform(({status}) =>
  ({status}))`, which structurally discards `keyHint` during projection — confirmed this is
  not just type narrowing, since the transform drops the field even if present in the input,
  verified by `remote-redactions.spec.ts:32-49`.
- `redactApiKeyStatus` (`remote-redactions.ts:90-94`) explicitly `delete`s `keyHint` per
  provider row, confirmed by `remote-redactions.spec.ts:64-74`.
- **`availableProviders[*].maskedKeyDisplay` is never touched by either function.** The
  `authStatus` schema (`remote-redactions.ts:34-49`) types `maskedKeyDisplay: z.string()` and
  `redactAuthStatus` passes it straight through unmodified — this is exactly the
  "type-narrowed, not removed" pattern the review brief calls out by name. The field is real:
  `auth-status-cache.ts:344-363` builds `availableProviders` from `allProviders =
  getAllAnthropicProviders()`, explicitly described in a comment there as "built-ins plus
  user-defined entries" — i.e. this list includes provider rows the *user* configured at
  runtime, not only a static catalogue.

  Mitigating evidence: every producer of `maskedKeyDisplay` I found (15+ files under
  `libs/shared/src/lib/providers/entries/*.ts`, plus `provider-registry.ts:228,243,518`
  `customEntryToAnthropicProvider`) sets it to a hard-coded, generic string (`'••••••••••••'`,
  `'sk-or-••••••••••••'`, `'Local (no key)'`, `'<provider> key saved'`, etc.) — none of them
  interpolate any fragment of the actual stored secret. So today, no real key material can
  reach a remote client through this field.

  This safety property is **not enforced anywhere in the redaction layer** — it is an
  unchecked convention across ~15 independent provider-entry files plus one custom-entry
  constructor. `apps/ptah-electron/src/remote-access/remote-response-secrets.fixtures.ts:820-825`
  is the project's own evidence that this is fragile: the generic secret-sweep test (built
  specifically to catch exactly this class of leak, per this task's own background —
  `auth:getEffectiveRoute` already leaked a Gemini key hint once) flags
  `availableProviders[*].maskedKeyDisplay` via `MASKED_HINT_PATTERN` for the built-in catalogue
  entries, and the fix was to add a manual allow-list exemption with the comment "Static
  provider catalogue sample, independent of stored credentials" rather than to strip the field
  in `redactAuthStatus`. A future provider entry (built-in or user-added custom entry) that
  computes a masked display from the real key's last characters — an extremely common and
  likely UX pattern for API-key management, and not something `redactAuthStatus` would reject,
  since the schema only requires `z.string()` — would leak partial key material to every remote
  client with nothing in this file catching it. The only backstop would be a developer noticing
  the generic secret sweep fail and, per the existing precedent, silencing it with another
  allow-list entry instead of fixing the redaction.
- `providerSessionStatus[*].signInHint` (`remote-redactions.ts:68`) is a plain descriptive
  string (e.g. install/sign-in instructions), not in `SECRET_FIELD_NAMES`, and not flagged by
  any pattern in `secret-shape.ts`; I did not find evidence it carries key material.

### Finding A3-1 (Serious)
- File: `libs/backend/remote-access/src/lib/policy/remote-redactions.ts:34-49,72-76`
- Scenario: a built-in or custom provider entry is added or changed so that
  `maskedKeyDisplay` is derived from the user's actual stored key (e.g. `sk-...` + last 4
  chars), the common pattern for "connected key" UI treatments.
- Impact: `auth:getAuthStatus` is `remote-fallback`/`redacted` (reachable by any paired remote
  browser client), and the partial key reaches that client verbatim — a masked hint narrows a
  real key to a small search space, which is the exact harm the review brief describes.
- Fix: strip or template `maskedKeyDisplay` in `redactAuthStatus` the same way `keyHint` is
  stripped (e.g. project to a fixed sentinel, or assert server-side that it contains no
  `secret-shape.ts` pattern and throw otherwise, the same defense-in-depth `redactUrl` already
  applies to git URLs), rather than relying on every provider-entry author never doing this.

## Area 4: the `always_allow` → `allow` rewrite

Files read in full: `remote-param-rules.ts`, `remote-rpc-gate.ts`, `remote-rpc-dispatch.ts`,
plus the two resolvers the rewritten value reaches
(`sdk-permission-handler.ts:1630-1689` `handleResponse`,
`agent-rpc.handlers.ts:1373-1433` `registerPermissionResponse`) and
`renderer-message-dispatcher.ts:106-250`.

- `agent:permissionResponse` path: `remote-capability-registry.ts:258-261` attaches
  `permissionResponseRule` as the `params` rule for this method. `remote-rpc-gate.ts:63-71`
  runs that rule inside `checkRemoteRpc` and uses its *returned* `params` (not the caller's
  original object) for the forwarded call (`remote-rpc-dispatch.ts:120-123` uses `gate.params`).
  `permissionResponseRule` (`remote-param-rules.ts:90-97`) rewrites
  `decision: 'always_allow'` → `'allow'` on a shallow copy before returning `allow: true`.
  The RPC handler (`agent-rpc.handlers.ts:1381-1412`) then passes `params.decision` straight
  to `handleResponse` — by the time it gets there the literal value can only be `'allow'`.
- `chat:permission-response` (= `MESSAGE_TYPES.SDK_PERMISSION_RESPONSE`, confirmed via
  `message-constants.ts:63`) fire-and-forget path: `remote-rpc-dispatch.ts:60-88`
  `dispatchRemoteRpc` extracts the answer from `message['response'] ?? message['payload']`
  (mirrored exactly by `normalizeRemotePromptAnswer`'s own `frame['response'] ??
  frame['payload']` at `remote-param-rules.ts:104`), calls `normalizeRemotePromptAnswer`, and
  only forwards the *rewritten* object (`{...message, [field]: normalized}`) when it actually
  changed (`downgraded` check at line 75-77). The rewritten frame then reaches
  `ElectronRemoteGateway.dispatchFireAndForget` → `RendererMessageDispatcher.dispatchFireAndForget`
  (`renderer-message-dispatcher.ts:142-194`), which parses `msg['response'] ?? msg['payload']`
  with `RendererPermissionResponseSchema` and calls `this.resolvePermission(response, origin)`
  — the same field extraction order, so the rewritten value is what gets parsed.
- Verified the resolver itself cannot be tricked into a standing rule by a decision value other
  than the literal string `'always_allow'`: `sdk-permission-handler.ts:1664-1672` gates rule
  creation strictly on `effective.decision === 'always_allow'` (plus `ruleScope`,
  `neverAutoApproveTools`, `isCronMutatingTool`); `ruleScope` alone, without that exact decision
  value, creates nothing. Since the remote path rewrites the decision before this point,
  `effective.decision` can never be `'always_allow'` for a remote-originated answer.
- Checked for a bypass via the *other* remote fire-and-forget types that touch permission
  answers: `MESSAGE_TYPES.AGENT_MONITOR_PERMISSION_RESPONSE`'s own zod schema
  (`remote-rpc-dispatch.ts:30-34`) enumerates `decision` as `z.enum(['allow', 'deny'])` —
  `'always_allow'` is not a member, so `promptId()`'s `safeParse` fails for that type, `id`
  comes back `undefined`, `isSafeRemoteId` is false, and the frame is dropped
  (`client.logDrop(type)`) before it ever reaches `gateway.dispatchFireAndForget`. This path
  cannot carry `'always_allow'` through at all, let alone unrewritten.
  `MESSAGE_TYPES.SDK_PERMISSION_CLOSE` carries no `decision` field (it is a closure, always
  resolved as `deny`), so it is not a relevant path.
- Checked for a malformed-but-still-parsed payload: if `answer` is not a plain object
  (`isParamsObject` false) or `decision` is anything other than the literal string
  `'always_allow'`, `normalizeRemotePromptAnswer` returns the *same reference* unmodified —
  correct, since there is nothing to rewrite; this does not re-introduce the literal value, it
  simply declines to touch values that were never `'always_allow'` to begin with.

No bypass found. Both call sites use the one normalization function; I found no third path
(retry endpoint, alternate message type, or malformed-shape) that reaches either resolver with
the literal `always_allow` intact.

## Area 5: M2 realpath containment

Files read in full: `contained-read.ts`, `contained-read.spec.ts`, `agent-discovery.service.ts`
(full file, both the project-scope and user-scope paths), `command-discovery.service.ts` (full
file). Also checked `remote-workspace-admission.ts` (not in scope to critique, but needed to
know whether a remote caller can pick an arbitrary `workspaceRoot` before it ever reaches these
services — it cannot: `REMOTE_WORKSPACE_PARAM_KEYS` includes `workspaceRoot` and
`admitRemoteWorkspaceParams` requires it canonicalize inside an already-registered folder,
checked at the gateway before `dispatchRpc` forwards the call).

### Finding A5-1 (Serious) — containment check and the read it protects are not atomic
- File: `libs/backend/workspace-intelligence/src/autocomplete/contained-read.ts:53-79`
- Scenario: `realpathWithin(candidate, root)` (line 53-64) resolves and validates a path, then
  returns a plain string. Every call site re-passes that *string* to `readContainedText`
  (`agent-discovery.service.ts:370`, and the equivalent `command-discovery.service.ts:517,697`
  calls) as a **second, independent** filesystem operation (`open()` at
  `contained-read.ts:67-69`). Nothing binds the validated realpath to the file descriptor that
  is actually read: if a parent directory component of that path is replaced (e.g. a directory
  swapped for a symlink/junction pointing outside the workspace root, or the final file itself
  replaced) in the window between the `realpath()` call and the `open()` call, the open follows
  the new target, not the one that was validated.
  - `O_NOFOLLOW` (line 69) only blocks the *final* path component from being a symlink at open
    time; it does nothing for a parent-directory replacement, which is the more realistic race
    here since every call site resolves a whole directory tree (`scanProjectAgentDirectory`,
    `scanProjectCommandDirectory`, `scanWorkspaceSkills`) with an `await` between each file's
    validation and its read (`Promise.all(agentFiles.map(async (file) => { ... await
    realpathWithin(...); ... return this.parseAgentFile(filePath, real); }))`), giving a
    concurrent filesystem actor a window per file, not just once.
  - On Windows, `constants.O_NOFOLLOW` does not exist, so `constants.O_NOFOLLOW ?? 0` is `0` —
    no symlink protection at open time at all on that platform, leaving the junction-race case
    the review brief explicitly asks about with zero defense beyond the earlier realpath check.
  - `readContainedText`'s own file-type check (`handle.stat()).isFile()`, line 72-74) runs
    *after* the open, so it rejects a directory but cannot detect that the opened object is a
    different regular file than the one that was realpath-checked.
- Current handling: none — the realpath validation and the read are two calls with no shared
  handle, and `contained-read.spec.ts:94-114` only tests a symlink at the *final* component,
  not a parent-directory swap (confirmed by reading the spec in full: it has no test that
  mutates a parent directory between `realpathWithin` and `readContainedText`).
- Fix: resolve and read through the same open handle (open the path first, then verify the
  opened descriptor's realpath — e.g. via `fs.realpath` on `/proc/self/fd/<n>` on POSIX, or
  equivalent `GetFinalPathNameByHandle`-based check on Windows — before trusting its contents),
  rather than validating a path string and reopening it by name afterward. Add a parent-replacement
  test alongside the existing final-component symlink test.

### Examined, not flagged as a defect — user/home-scope reads bypass containment by design
- `agent-discovery.service.ts:380-401` `scanUserAgentDirectory` and the matching
  `command-discovery.service.ts:528-544` `scanUserCommandDirectory` both scan
  `os.homedir()+'/.claude/agents'` (or commands) and call `parseAgentFile`/`parseCommandFile`
  with `realPath` omitted, which takes the plain `fs.readFile(filePath, ...)` branch
  (`agent-discovery.service.ts:441-444`, `command-discovery.service.ts:588-592`) — no
  containment at all. This is explicitly commented as deliberate ("User-managed dotfiles may
  intentionally link outside the home directory", `agent-discovery.service.ts:380`) and the
  directory itself is a fixed host path (`os.homedir()`), not derived from any
  workspace-/remote-supplied parameter at this layer. Combined with the gateway-level
  `workspaceRoot` admission check (outside this review's file list) that already restricts the
  *workspace*-scope `workspaceRoot` parameter to a registered folder before these services ever
  see it, a remote caller has no way to redirect this scan to an arbitrary host path through
  these two files. This matches the design intent and existing test coverage the brief
  describes; I traced it myself rather than taking that on faith, and agree it is not a
  containment bypass of the kind Area 5 is asking about (a workspace-relative path escaping the
  *workspace* root). I did not find any other file read in either service that skips
  `realpathWithin`/`readContainedText` for a workspace-scoped path.

## Area 6: the yolo ceiling

Files read in full: `permission-transition-guard.ts`, `permission-evaluators.ts`,
`permission-fields.ts`, plus every one of the five call sites
(`settings-rpc.handlers.ts:241-317,440-540`, `config-rpc.handlers.ts:296-352,394-540`,
`agent-rpc.handlers.ts:826-1220`) and the DI registration
(`libs/backend/rpc-handlers/src/lib/di/register.ts:32-33`,
`register-shared-rpc-handlers.ts:67,96`).

- `PermissionTransitionGuard.check()` (`permission-transition-guard.ts:82-97`) is a pure
  pre-flight check: `evaluate()` runs it synchronously before the caller's own write logic
  executes (every call site puts `this.permissionGuard.evaluate(tx, ...)` before the actual
  persistence call — e.g. `settings-rpc.handlers.ts:306-313`, `agent-rpc.handlers.ts:865-882`
  before `applySetConfig` continues, `config-rpc.handlers.ts:343-347,417-428` before `apply()`).
  A throw from `evaluate()` means the persistence code never runs.
- It genuinely **blocks**, not logs: `check()` throws `RemotePermissionRefusal` (`extends
  RpcUserError`) for both the yolo-introduced case (`REMOTE_YOLO_FORBIDDEN`) and any evaluator
  exception (`REMOTE_FORBIDDEN`, the `catch` at line 93-95 — a malformed/unexpected evaluator
  input fails closed, not open). Every call site either lets this propagate uncaught or
  explicitly re-throws it rather than converting it to a quiet `{success:false}`/`{success:true}`
  — confirmed at `agent-rpc.handlers.ts:1193-1194` (`if (error instanceof RemotePermissionRefusal)
  throw error;`), `config-rpc.handlers.ts:525-526` (same), `settings-rpc.handlers.ts:286` (same).
  For a local (non-remote) source, `check()` returns immediately (line 87) — the yolo ceiling is
  remote-only, matching the stated model that desktop users are unrestricted.
- Verified a single shared instance serializes all five methods against each other, not one
  guard per handler class: `PermissionTransitionGuard` is `@injectable()` with no
  class-level `@singleton()`, but `libs/backend/rpc-handlers/src/lib/di/register.ts:33` calls
  `container.registerSingleton(PermissionTransitionGuard)` inside `registerSkillServices`
  (an odd home for this registration by name, but functionally correct), and that function is
  itself called from `register-shared-rpc-handlers.ts:96` inside `registerSharedRpcHandlers`,
  which `apps/ptah-electron/src/di/container.smoke.spec.ts:515` and
  `apps/ptah-electron/src/di/surface-composition.spec.ts:113` both confirm is wired into the
  real composition root. Each handler constructor's `@inject(PermissionTransitionGuard)`
  default-value fallback (`= new PermissionTransitionGuard(...)`) only fires if DI resolution
  fails outright; under normal boot all three handler classes receive the same singleton, so
  `serialize()`'s internal `this.tail` queue correctly orders all five permission-bearing
  methods against one another, not just against themselves.
- Traced the "yolo-equivalent" definition in `permission-fields.ts` for completeness against
  the five methods:
  - `settings:set`/`settings:import`/`config:model-set` → `savedTransition`/`laneTransition`
    covering `autopilot.permissionLevel`, the derived `autopilot.effectiveDefault`, and (when
    the write touches lane defaults or the legacy Codex sandbox key) every `lane:<cli>` and
    `codex:sandbox`/`codex:rowSandbox` field.
  - `config:autopilot-toggle` → additionally tracks `live:sdkHandler` and, when a session
    target is named, `session:<id>`, so a toggle that is scoped to one running session cannot
    sneak a yolo level in unflagged.
  - `agent:setConfig` → only computes a transition when `cliLaneDefaults`/`codexSandboxMode`
    is present (`permission-evaluators.ts:116-124`); every other field a remote caller can send
    is restricted upstream to the non-permission allow-list in
    `remote-param-rules.ts:40-66` (`REMOTE_AGENT_CONFIG_FIELDS`), which does not include
    `codexAutoApprove`/`mcpExternalCallerAccess` at all — a remote request naming either field
    is refused by `agentSetConfigRule` before the RPC handler runs, making the evaluator's own
    `REMOTE_REFUSED_AGENT_FIELDS` check (`permission-evaluators.ts:67-70,114-115`) pure
    defense-in-depth rather than the only gate.
  - Tried to construct a bypass: setting `codexSandboxMode: 'danger-full-access'` directly
    (without touching `cliLaneDefaults`) still counts as `laneChange` in the evaluator
    (`permission-evaluators.ts:116-118` checks `codexSandboxMode !== undefined` independently of
    `cliLaneDefaults`), which forces `laneWriteTransition`, which sets `codex:sandbox` to
    `'yolo'` when the new legacy mode is `'danger-full-access'`
    (`permission-fields.ts:158-163`) — caught by `introducesYolo`, not a bypass.
  - I could not construct a combination of the five methods' own exposed parameters that
    changes a permission/sandbox field without going through one of the tracked
    `PermissionFieldKey`s. I cannot rule out a future field added to `AgentSetConfigParams` or a
    new lane/session concept that introduces a yolo-equivalent state under a key shape the
    `PermissionFieldKey` union does not anticipate (e.g. a brand-new scope prefix), since that
    is inherently a forward-looking gap in a fixed union type, not a bug in the current code.

No Blocking/Serious defect found in this area's wiring or blocking behavior.

## Overall verdict

**REVISE**

### Blocking
None.

### Serious
1. **A3-1** — `libs/backend/remote-access/src/lib/policy/remote-redactions.ts:34-49,72-76`:
   `redactAuthStatus` never strips/validates `availableProviders[*].maskedKeyDisplay`, so this
   masked-key-hint-shaped field is type-narrowed, not removed, exactly as the review brief
   warned against. Not currently exploitable (every present producer of the field is a static
   string), but nothing in the redaction layer prevents a future provider entry from deriving it
   from the real key, and the project's own secret-sweep test already had to special-case this
   exact field rather than fix the redaction.
2. **A5-1** — `libs/backend/workspace-intelligence/src/autocomplete/contained-read.ts:53-79`:
   the realpath containment check and the subsequent file open are two separate, unbound
   filesystem operations (TOCTOU). `O_NOFOLLOW` protects only the final path component and is a
   no-op on Windows, so a parent-directory symlink/junction swap between validation and open —
   the exact case the review brief asks about — is not defended on any platform and not covered
   by the existing spec.

### Moderate
- None raised to that level independently; see the two Serious items above for the only
  structural gaps found.

### Minor
- `remote-redactions.ts` `hasHelperPrefix` only inspects the first path segment of an
  scp-shorthand remote, so a `::` occurring deeper in the path is not treated as a
  transport-helper prefix. Host-sourced data (`git remote -v`), not remote-caller input; no
  demonstrated leak. Noted for completeness only.
- `libs/backend/rpc-handlers/src/lib/di/register.ts:33` registers `PermissionTransitionGuard`
  inside a function named `registerSkillServices`, which has nothing to do with skills.
  Functionally correct (confirmed wired and singleton), but the name makes the registration
  easy to miss on a future refactor of that function. Not a logic defect; flagged only because
  it is adjacent to Area 6's wiring question.

### Confidence
HIGH on Areas 1, 2, 4, 6 (full files read, call sites traced end to end, DI wiring confirmed
reachable). MEDIUM-HIGH on Area 3 and Area 5: the findings are grounded in code read in full,
but Area 3's severity judgement rests on an exhaustive-but-not-guaranteed-complete search for
every current `maskedKeyDisplay` producer, and Area 5's TOCTOU is a known class of race whose
practical exploitability depends on an attacker already having local filesystem write access to
the scanned directory concurrently with a scan — a narrower threat model than the remote
browser client itself, though still a real gap in the containment primitive the review was
asked to verify.
