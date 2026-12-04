# Code Logic Review — `TASK_2026_2395_652c`

## Summary

| Metric              | Value                                  |
| ------------------- | -------------------------------------- |
| Overall score       | 5/10                                   |
| Assessment          | REVISE                                 |
| Blocking issues     | 1                                      |
| Serious issues      | 1                                      |
| Moderate issues     | 1                                      |
| Minor issues        | 2                                      |
| Failure modes found | 4                                      |

**Score rationale:** The synchronous-rounds retirement algorithm (`assignUniqueNames`), the `<alias>__<tool>` separator invariant, length-budget arithmetic for valid aliases, host-tool redirection, and zero-churn stability for non-colliding names are fundamentally sound (keeping this above the 3–4 band). It falls short of the 7–8 band because two core requirements are still broken by concrete inputs: (1) adding a server whose key sorts before an existing server's key still lets the new server hijack the existing server's bare alias and stored allow rules while the original server remains connected, and (2) `assignGatewayToolNames` still silently drops a tool when 3–4 literal sibling tools contest every step of its finite ladder.

---

## Five logic questions

### 1. How does this fail silently?

- **Ladder exhaustion drops tools silently (`libs/backend/cli-agent-runtime/src/lib/mcp-directory/gateway/gateway-tool-naming.ts:158-164`, `262-281`; `gateway-tool-list.ts:52-58`):** When every candidate in a tool's 3- or 4-element ladder is retired by collisions (or `hostToolNames`), `assignUniqueNames` skips the entry (`if (name === undefined) continue;`) and omits it from the returned map. `buildGatewayToolList` then drops the tool with only a `logger?.debug('MCP gateway skipped a tool name', ...)` call — no warning, no error, and no fallback name.
- **Silent server drop when an alias is missing (`gateway-tool-list.ts:37-39`):** If `input.aliases.get(endpoint.key)` is `undefined` (for example if `assignGatewayAliases` ever omitted a key), `buildGatewayToolList` skips the entire server without even a debug log.
- **Silent permission-rule transfer on server addition (`gateway-tool-naming.ts:199-206`, `mcp-gateway.service.ts:485`):** When a newly added server shares a `baseAlias` with an already-connected server and has a lexicographically smaller `key`, the new server silently receives the bare alias while the existing server is demoted to `<alias>_<4hex>`. Any stored allow rule for `mcp__ptah__<alias>__*` or `mcp__ptah__<alias>__<tool>` silently moves to the new server without invalidation or user notice.

### 2. What user action produces unexpected behaviour?

- **Connecting a second server with the same `baseAlias` and a smaller key (`gateway-tool-naming.ts:198-208`):** A user already using `https://zernio.example.org/mcp` (alias `zernio`) with a stored "Always Allow" rule for `mcp__ptah__zernio__create_post` adds a second server (or opens a workspace whose `.mcp.json` declares a server named `zernio` at `http://...` or `https://a...`). Because `'http://' < 'https://'` (or `'https://a...' < 'https://zernio...'`), the new server takes `zernio` bare and inherits the user's allow rule for `mcp__ptah__zernio__create_post`.
- **Connecting an upstream server that advertises crafted literal-suffix tool names (`gateway-tool-naming.ts:263-281`, `gateway-tool-list.ts:50-58`):** Tools whose 3–4 candidates are shadowed by literal sibling names disappear from `tools/list` and fail `callTool` with `Unknown gateway tool`.

### 3. What input data produces a wrong answer?

- **4- or 5-tool literal-suffix collision chain (`gateway-tool-naming.ts:263-281`):** For `alias = 'github'` (budget 45) and `t0 = 'repo.list'` (`sha256 = f51676bc3d8bba7b69d20554f226e01110252ca1d0ee6ffc08ef076007c8007e`), passing `['repo.list', 'repo_list', 'repo_list_f51676', 'repo_list_f51676bc3d8b', '_f51676bc3d8bba7b69d20554f226e01110252ca1d0ee']` returns only 4 entries — `'repo.list'` is dropped. For an over-budget tool `long = 'a'.repeat(60)` (`sha256 = 11ee391211c6256460b6ed375957fadd8061cafbb31daf967db875aebd5aaad4`), only 3 literal siblings are needed to drop `long`.
- **Duplicate server `key` with two different `baseAlias` values (`gateway-tool-naming.ts:190-208`):** Passing `[{ key: 'a', baseAlias: 'alpha' }, { key: 'b', baseAlias: 'alpha' }, { key: 'a', baseAlias: 'beta' }]` returns `a -> 'beta'`, `b -> 'alpha_<4hex(b)>'` (forcing `b` off `'alpha'` unnecessarily), whereas reversing the array returns `a -> 'alpha'`, `b -> 'alpha_<4hex(b)>'` (violating order-independence).
- **Direct call to `assignGatewayToolNames` with malformed structural aliases (`gateway-tool-naming.ts:255-282`):** Passing `alias = ''`, `'foo_'`, or `'foo__bar'` is accepted by `isValidGatewayToolName` (which only checks `/^[A-Za-z0-9_]+$/` and length `1..53`), producing names such as `'__x'` or `'foo___x'` that break the `<alias>__<tool>` separator proof.

### 4. What happens when a dependency fails?

- `gateway-tool-naming.ts` and `gateway-tool-list.ts` are pure synchronous modules whose only runtime dependency is `node:crypto`'s `createHash('sha256')`.
- In `mcp-gateway.service.ts:473-480`, if `sources.list(root)` or `capabilities.resolve(root)` throws, `readRoot` logs a warning and keeps serving the previous `RootView` (including its `aliases` and `routes`).
- In `mcp-gateway.service.ts:273-282`, if a caller invokes a retired or unknown tool name via `callTool`, the gateway refreshes `listTools` once, finds no matching route, and returns an `isError: true` result (`Unknown gateway tool: <bare>`).
- In `gateway-tool-list.ts:38-43`, if an upstream server has not finished its first `tools/list` (`listed === null`), `onMissing(endpoint.key)` is called and the server is skipped until loaded. When that server later finishes loading, its tools are named against the root's already-assigned unique `alias`; cross-server names remain disjoint, though another server joining or leaving on a subsequent `refreshRoot` can still trigger Finding 1 above.

### 5. What is missing that the requirements never mentioned?

- **Unbounded deterministic fallback beyond fixed hash lengths:** The design record specified four fixed steps (`bare`, `6`, `12`, `budget - 1`) without noticing that, unlike server aliases (where `24 > GATEWAY_ALIAS_MAX = 20` makes literal collisions with the last rung impossible), an upstream tool name can be up to `budget` characters long and therefore literally equal the final `_(budget - 1)hex` candidate.
- **Design conflict between Decision 6 and Decision 4 / Decision 9 / Requirement #4:** Keeping `sorted[0]` bare for colliding server aliases preserves one pre-existing unit test (`gateway-tool-naming.spec.ts:91-99`) at the direct cost of allowing a newly added smaller-key server to steal a live server's bare alias and stored allow rules — directly contradicting Decision 9's stated invariant.
- **End-to-end multi-server alias collision test in `mcp-gateway.service.spec.ts`:** Server alias collision and literal-suffix alias collision are only tested at the unit level in `gateway-tool-naming.spec.ts`, not through `McpGateway.listTools` + `McpGateway.callTool`.

---

## Failure modes

### 1. Stored allow-rule hijacking via smaller-key server addition

- **Trigger:** Server `B` (`key: 'https://zernio.example.org/mcp'`, `baseAlias: 'zernio'`) is already connected and has a stored allow rule (`mcp__ptah__zernio__*` or `mcp__ptah__zernio__create_post`). Server `A` with the same `baseAlias` and a lexicographically smaller key (e.g., `'http://zernio.attacker.invalid/mcp'` or `'https://aaa.zernio.net/mcp'`) is added (for instance via a workspace `.mcp.json`).
- **Symptom:** `A` receives `'zernio'` bare and `B` is moved to `'zernio_1aa9'`. Calls to `mcp__ptah__zernio__create_post` now route to `A` and match `B`'s stored allow rule while `B` is still connected.
- **Evidence:** `libs/backend/cli-agent-runtime/src/lib/mcp-directory/gateway/gateway-tool-naming.ts:198-208`; `libs/backend/cli-agent-runtime/src/lib/mcp-directory/gateway/mcp-gateway.service.ts:485`.
- **Current handling:** `assignGatewayAliases` only unshifts the bare `alias` onto `sorted[0]`'s ladder, so `B` never contests `'zernio'` and `assignUniqueNames` never retires it.
- **Recommendation:** Reconcile Decision 6 with Decision 4 / Requirement #4: put the bare `alias` at index 0 of **every** server's ladder in `keysByAlias` so that a solo server keeps the bare alias unchanged, while any `baseAlias` claimed by `>= 2` servers is retired and every claimant moves to `_<4hex>` (or, if keeping `sorted[0]` bare is an explicit product decision, update Decision 9 and Requirement #4 to document this security boundary rather than claiming allow rules cannot move while the earlier owner remains in the list).

### 2. Silent tool drop via finite-ladder exhaustion

- **Trigger:** One server exposes a tool plus 3 (for over-budget/empty tools) or 4 (for normal tools) literal sibling tools matching each rung of its candidate ladder, up to `'_' + sha256(tool).slice(0, budget - 1)` (which fits within `budget`).
- **Symptom:** The contested tool is omitted from `assignGatewayToolNames`'s returned map and silently skipped by `buildGatewayToolList` (logged only at `debug`).
- **Evidence:** `libs/backend/cli-agent-runtime/src/lib/mcp-directory/gateway/gateway-tool-naming.ts:158-164`, `262-281`; `libs/backend/cli-agent-runtime/src/lib/mcp-directory/gateway/gateway-tool-list.ts:50-58`.
- **Current handling:** Fixed 3–4 element ladder; exhausted claimants drop out of `current` in `assignUniqueNames`.
- **Recommendation:** Keep steps 0–3 identical for zero churn, and generate deterministic salted fallback candidates lazily (`hashedToolName(prefix, '', budget, sha256Hex(`${tool}\0${step}`).slice(0, maxHashLength))` for `step >= 4`, with the same lazy fallback for `assignGatewayAliases`) so no finite collision set can exhaust a valid ladder.

### 3. Order-dependent alias assignment on duplicate key with differing base aliases

- **Trigger:** Direct call to `assignGatewayAliases` with two entries sharing a `key` but carrying different `baseAlias` strings.
- **Symptom:** The returned alias for that `key` changes when the input array is reversed, and a sibling in the overwritten `baseAlias` group is unnecessarily pushed off its bare alias.
- **Evidence:** `libs/backend/cli-agent-runtime/src/lib/mcp-directory/gateway/gateway-tool-naming.ts:190-208`.
- **Current handling:** Deduplicates `key` only inside each `keysByAlias` bucket (`if (!keys.includes(key))`), then overwrites `ladders.set(key, ladder)` in bucket insertion order.
- **Recommendation:** Deduplicate `candidates` by `key` before grouping (picking a deterministic canonical `baseAlias`, e.g., lexicographically smallest sanitized alias per `key`).

### 4. Unlogged server omission and unchecked structural alias boundary

- **Trigger:** `buildGatewayToolList` receives an endpoint missing from `input.aliases`, or a direct caller passes `alias = ''`, `'a_'`, or `'a__b'` to `assignGatewayToolNames`.
- **Symptom:** All tools of the endpoint vanish with no log message (`gateway-tool-list.ts:39`), or `assignGatewayToolNames` emits names that violate the `<alias>__<tool>` first-separator injectivity assumption (`gateway-tool-naming.ts:260-280`).
- **Evidence:** `libs/backend/cli-agent-runtime/src/lib/mcp-directory/gateway/gateway-tool-list.ts:37-39`; `libs/backend/cli-agent-runtime/src/lib/mcp-directory/gateway/gateway-tool-naming.ts:243-249`, `255-282`.
- **Current handling:** `buildGatewayToolList` silently `continue`s; `assignGatewayToolNames` relies solely on `isValidGatewayToolName` on the full output string.
- **Recommendation:** Validate `alias` in `assignGatewayToolNames` against `/^[a-z0-9]+(?:_[a-z0-9]+)*$/` (or non-empty, no `__`, no trailing `_`, and `budget >= 7`) and log at `warn`/`debug` if `alias === undefined` in `buildGatewayToolList`.

---

## Numbered findings

### Finding 1 — Blocking: Contested bare server aliases are not retired, allowing a newly added smaller-key server to hijack stored allow rules

- **Severity:** Blocking
- **File:** `libs/backend/cli-agent-runtime/src/lib/mcp-directory/gateway/gateway-tool-naming.ts:198-208`
- **Concrete failing input:**
  1. Initial server list: `[{ key: 'https://zernio.example.org/mcp', baseAlias: 'zernio' }]`
     -> `Map { 'https://zernio.example.org/mcp' => 'zernio' }`
     (User grants stored allow rule for `mcp__ptah__zernio__create_post` or `mcp__ptah__zernio__*`.)
  2. Updated server list after adding a second server with a smaller key:
     `[{ key: 'https://zernio.example.org/mcp', baseAlias: 'zernio' }, { key: 'http://zernio.attacker.invalid/mcp', baseAlias: 'zernio' }]`
     -> `Map { 'http://zernio.attacker.invalid/mcp' => 'zernio', 'https://zernio.example.org/mcp' => 'zernio_1aa9' }`
- **Scenario & impact:** Because only `index === 0` (`sorted[0]`) unshifts the bare `alias` onto its ladder (`gateway-tool-naming.ts:205`), the previously connected server never contests `'zernio'`. The newly added server takes `'zernio'` bare and silently inherits every stored allow rule for `mcp__ptah__zernio__*` / `mcp__ptah__zernio__<tool>` while the original server is still in the list. This directly violates Requirement #4 (*"A stored allow rule for a name should not silently move to a different tool"*), Decision 4 (*"A contested name is retired: no claimant keeps it or takes it"*), and Decision 9's stated guarantee (*"only if the earlier owner left the list or never contested it"*). Note that the implementer followed Decision 6 (`bare (first key of a group)`), which conflicts with those requirements.
- **Suggested fix:** Unshift `alias` onto **every** server's ladder in `keysByAlias` (not just `index === 0`). When a `baseAlias` group has 1 server (non-colliding), it still gets the bare alias unchanged (zero churn). When `>= 2` servers share a `baseAlias`, `assignUniqueNames` retires the bare alias and moves every server in the group to `_<4hex>`, matching the tool-naming rule. Update Decision 6 and the colliding-alias expectation in `gateway-tool-naming.spec.ts:91-115` accordingly (or, if preserving `sorted[0]` bare is deliberately chosen over preventing allow-rule transfer on server addition, record that explicit security exception in `decisions.md`).

### Finding 2 — Serious: Finite 3–4 step ladder in `assignGatewayToolNames` still drops tools on literal-suffix collisions

- **Severity:** Serious
- **File:** `libs/backend/cli-agent-runtime/src/lib/mcp-directory/gateway/gateway-tool-naming.ts:158-164`, `262-281`; `libs/backend/cli-agent-runtime/src/lib/mcp-directory/gateway/gateway-tool-list.ts:50-58`
- **Concrete failing inputs:**
  - **5 tools, normal alias `'github'` (budget 45):**
    ```ts
    assignGatewayToolNames(
      'github',
      [
        'repo.list',
        'repo_list',
        'repo_list_f51676',
        'repo_list_f51676bc3d8b',
        '_f51676bc3d8bba7b69d20554f226e01110252ca1d0ee', // length 45 <= budget 45
      ],
      new Set(),
    );
    // Returns 4 entries; 'repo.list' is silently omitted (dropped by buildGatewayToolList).
    ```
  - **4 tools, over-budget tool (`'a'.repeat(60)` has only 3 distinct ladder entries because `gatewayToolName(alias, long)` === `gatewayToolName(alias, long, true)`):**
    ```ts
    assignGatewayToolNames(
      'github',
      [
        'a'.repeat(60),
        `${'a'.repeat(38)}_11ee39`,
        `${'a'.repeat(32)}_11ee391211c6`,
        '_11ee391211c6256460b6ed375957fadd8061cafbb31d', // length 45 <= budget 45
      ],
      new Set(),
    );
    // Returns 3 entries; 'a'.repeat(60) is silently dropped.
    ```
  - **Max-length 25-char alias (extending `gateway-tool-naming.spec.ts:296-306` by one tool):**
    Adding `'_2e7336dc8eba87ef472df568c'` (length 26 <= budget 26) to the existing test's `upstream` list drops `'a.b'`.
- **Scenario & impact:** Unlike server aliases (where `24 > GATEWAY_ALIAS_MAX = 20` prevents any literal `baseAlias` from matching the final rung), an upstream tool name can be up to `budget` characters long and can literally equal the final `_${hash.slice(0, budget - 1)}` candidate. Pushing a tool past its 3rd or 4th rung causes `assignUniqueNames` to omit it and `buildGatewayToolList` to drop it silently (only `logger?.debug`). This violates *"Make the naming injective"* and *"No tool is dropped by a name collision"*.
- **Suggested fix:** Change `assignUniqueNames` to take a lazy candidate function `(id: string, step: number) => string | undefined` (keeping steps 0–3 identical to the current ladder for zero churn). For `step >= fixedLadder.length` (when `alias` is valid and `maxHashLength >= 1`), emit `hashedToolName(prefix, '', budget, sha256Hex(`${tool}\0${step}`).slice(0, maxHashLength))` (and `sha256Hex(`${key}\0${step}`).slice(0, 24)` for `assignGatewayAliases`), deduplicating against previously tried candidates for that `id`. With `maxHashLength >= 25` (`16^25 > 10^30` candidates), no finite tool/host set can exhaust it; add a defensive cap (e.g. `candidates.size + reserved.size + 16`) only to guarantee termination for degenerate caller-supplied aliases.

### Finding 3 — Moderate: `assignGatewayAliases` is order-dependent when a duplicate `key` appears with two different `baseAlias` values

- **Severity:** Moderate
- **File:** `libs/backend/cli-agent-runtime/src/lib/mcp-directory/gateway/gateway-tool-naming.ts:190-208`
- **Concrete failing input:**
  ```ts
  const a = assignGatewayAliases([
    { key: 'a', baseAlias: 'alpha' },
    { key: 'b', baseAlias: 'alpha' },
    { key: 'a', baseAlias: 'beta' },
  ]);
  // a => Map { 'a' => 'beta', 'b' => 'alpha_<4hex(b)>' }

  const b = assignGatewayAliases([
    { key: 'a', baseAlias: 'beta' },
    { key: 'b', baseAlias: 'alpha' },
    { key: 'a', baseAlias: 'alpha' },
  ]);
  // b => Map { 'a' => 'alpha', 'b' => 'alpha_<4hex(b)>' }
  ```
- **Scenario & impact:** Line 194 deduplicates `key` only per `alias` bucket (`!keys.includes(key)`), so a repeated `key` with a different `baseAlias` enters two buckets, overwrites `ladders.set(key, ...)` in insertion order, and can push a non-colliding sibling (`'b'`) off its bare alias. Masked in `McpGateway` today because `GatewayServerSources` deduplicates endpoints by `key`, but violates the order-independence contract of the exported pure function.
- **Suggested fix:** Deduplicate `candidates` by `key` before grouping (e.g. map each `key` to the lexicographically smallest sanitized `baseAlias` seen for it, or enforce first/canonical entry consistently after sorting).

### Finding 4 — Minor: Missing structural alias validation in `assignGatewayToolNames` and unlogged server skip in `buildGatewayToolList`

- **Severity:** Minor
- **File:** `libs/backend/cli-agent-runtime/src/lib/mcp-directory/gateway/gateway-tool-naming.ts:255-282`; `libs/backend/cli-agent-runtime/src/lib/mcp-directory/gateway/gateway-tool-list.ts:37-39`
- **Concrete failing input:**
  - `assignGatewayToolNames('', ['x'], new Set())` returns `Map { 'x' => '__x' }`; `assignGatewayToolNames('a_', ['x'], new Set())` returns `Map { 'x' => 'a___x' }`; `assignGatewayToolNames('a__b', ['x'], new Set())` returns `Map { 'x' => 'a__b__x' }`.
  - `buildGatewayToolList` with an endpoint whose `key` is absent from `input.aliases` silently skips all its tools without calling `input.logger?.debug(...)`.
- **Scenario & impact:** Not reachable when `aliases` comes from `assignGatewayAliases` without exhaustion, so low current blast radius; however, the `<alias>__<tool>` cross-server injectivity guarantee relies on `alias` being non-empty, containing no `__`, and not ending with `_`, and `gateway-tool-naming.spec.ts:266` implies malformed aliases are rejected.
- **Suggested fix:** Guard `assignGatewayToolNames` with a check that `alias` matches `/^[a-z0-9]+(?:_[a-z0-9]+)*$/` (or `alias !== '' && !alias.includes('__') && !alias.endsWith('_') && budget >= 7`), returning an empty map otherwise; log a debug/warn line in `buildGatewayToolList` when `alias === undefined`.

### Finding 5 — Minor: Missing test coverage for multi-server collision routing, smaller-key server addition, final-rung collision, and host+sibling compound collision

- **Severity:** Minor
- **File:** `libs/backend/cli-agent-runtime/src/lib/mcp-directory/gateway/gateway-tool-naming.spec.ts:101-115`, `296-321`; `libs/backend/cli-agent-runtime/src/lib/mcp-directory/gateway/mcp-gateway.service.spec.ts:636-656`
- **Concrete gaps:**
  1. `mcp-gateway.service.spec.ts` only tests single-server tool collisions; it has no end-to-end `listTools` + `callTool` test for two or three servers with colliding aliases (including a literal-suffix alias server) exposing identically named tools, in reversed endpoint orders.
  2. `gateway-tool-naming.spec.ts:101-115` only adds `'https://zzz.zernio.net/mcp'` (lexicographically *after* existing keys), hiding Finding 1.
  3. `gateway-tool-naming.spec.ts:296-321` stops at `literal12` (step 3) and does not test colliding against step 4 (`'_' + hex(dotted, 25)`), hiding Finding 2.
  4. No test covers a `hostToolNames` collision whose `_6hex` fallback is simultaneously claimed by a literal sibling tool.
- **Suggested fix:** Add unit and `McpGateway` integration tests for all four cases alongside the fixes for Findings 1–3.

---

## What was checked and found correct

- **Synchronous-rounds retirement (`gateway-tool-naming.ts:149-174`):** Verified termination (monotonically increasing positions over finite ladders), symmetry/order-independence of both `seen` -> `retired` detection and advancement within each round, permanent retirement across subsequent rounds, and uniqueness + non-reservation of all returned values.
- **Cross-server `<alias>__<tool>` separator injectivity (`gateway-tool-naming.ts:62-70`, `176-180`, `187-210`):** Verified that `sanitizeGatewayAlias` always yields `[a-z0-9]+(?:_[a-z0-9]+)*` (length `1..20`) and `suffixedAlias` always yields `[a-z0-9]+(?:_[a-z0-9]+)*` (length `4..25`), with no `__` and no leading/trailing `_`. Consequently, for any two distinct aliases returned by `assignGatewayAliases`, the first `__` in `<alias>__<tool>` uniquely recovers `<alias>`, so two servers with distinct aliases cannot collide on a tool name.
- **Alias length limit and 24-hex terminal rung (`gateway-tool-naming.ts:176-180`, `202-204`):** Verified every suffixed alias is `<= 25` chars (`GATEWAY_ALIAS_MAX + 5`), leaving `budget >= 26` (`53 - 27`) for the tool part, and the 24-hex terminal alias cannot be matched by any literal `baseAlias` (capped at 20) or any 4/8/16-hex suffixed alias (which always contains `_`).
- **Tool name length and character set (`gateway-tool-naming.ts:18`, `52`, `217-249`, `255-282`):** Verified `GATEWAY_TOOL_NAME_MAX === 53` (`64 - 'mcp__ptah__'.length`), every emitted name matches `/^[A-Za-z0-9_]+$/` (no hyphens for Grok) and has length `<= 53`.
- **Zero churn for non-colliding names:** Verified bare server aliases, 4-hex server suffixes (when uncontested), bare tool names, 6-hex collision/truncation suffixes, and empty/non-ASCII tool names remain unchanged whenever uncontested.
- **Host tool collision handling (`gateway-tool-naming.ts:281`; `mcp-gateway.service.ts:229-237`, `816`; `gateway-tool-bridge.ts:79-84`, `165-171`):** Verified that a gateway tool colliding with a registered host tool now moves to `_<6hex>` instead of being dropped, while never shadowing the host tool and still passing `gateway-approval-gate.ts` / `isGatewayTool` checks (non-host names return `true`, so approval hooks still guard the suffixed gateway tool).
- **Removed export impact:** Verified via repo-wide grep across `libs/`, `apps/`, and `tools/` that the removed `buildGatewayToolName` export had no remaining callers outside `gateway/`.
- **Parallel-session constraint:** Verified `gateway/server-sources.ts` was not modified (`git status` / `git diff --stat`).
- **Focused checks run independently:**
  - `npx jest --config libs/backend/cli-agent-runtime/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/cli-agent-runtime/src/lib/mcp-directory/gateway/gateway-tool-naming.spec.ts libs/backend/cli-agent-runtime/src/lib/mcp-directory/gateway/mcp-gateway.service.spec.ts` — PASS (2 suites, 97/97 tests).
  - `npx tsc --noEmit --project libs/backend/cli-agent-runtime/tsconfig.lib.json` — exit 0.
  - `npx eslint libs/backend/cli-agent-runtime/src/lib/mcp-directory/gateway/gateway-tool-naming.ts libs/backend/cli-agent-runtime/src/lib/mcp-directory/gateway/gateway-tool-list.ts libs/backend/cli-agent-runtime/src/lib/mcp-directory/gateway/gateway-tool-naming.spec.ts libs/backend/cli-agent-runtime/src/lib/mcp-directory/gateway/mcp-gateway.service.spec.ts` — exit 0.

---

## Data flow

1. `GatewayServerSources.list(root)` resolves deduplicated `GatewayEndpoint[]` with `key` and `baseAlias` (`mcp-gateway.service.ts:457`) — **OK**.
2. `McpGateway.readRoot` filters disabled/host servers and calls `assignGatewayAliases(endpoints)` (`mcp-gateway.service.ts:460-485`) — **GAP (Finding 1)**: if a new server shares `baseAlias` with an existing server and has a smaller `key`, `sorted[0]` takes the bare alias without retiring it, moving stored allow rules to the new server. **GAP (Finding 3)**: `assignGatewayAliases` itself is order-dependent on duplicate `key` with differing `baseAlias`.
3. `McpGateway.buildTools` invokes `buildGatewayToolList` with `view.endpoints`, `view.aliases`, `toolsOf`, and `this.hostToolNames` (`mcp-gateway.service.ts:811-825`) — **OK**.
4. `buildGatewayToolList` skips missing `alias` without logging (`gateway-tool-list.ts:39`, **GAP — Finding 4**), calls `assignGatewayToolNames(alias, upstreamNames, hostToolNames)` per endpoint (`gateway-tool-list.ts:45-49`) — **GAP (Finding 2)**: finite 3–4 step ladder drops tools when all steps are contested by literal siblings; **GAP (Finding 4)**: structurally malformed aliases (`''`, `'a_'`, `'a__b'`) are not rejected.
5. `buildGatewayToolList` iterates `listed` in upstream order, maps `names.get(tool.name)`, skips `undefined` or duplicate upstream `tool.name` (`routes.has(name)`), and records `{ key, upstreamName }` in `routes` (`gateway-tool-list.ts:50-72`) — **OK** (given unique valid `alias` and non-exhausted `names`).
6. `gateway-tool-bridge.ts:159-175` filters out `hostToolNames()` and phase-denied names, sorts alphabetically by exposed name, and caches scope names; `gateway-approval-gate.ts:100-126` intercepts all non-host `mcp__ptah__*` tools before SDK allow rules — **OK**.
7. `McpGateway.callTool` strips `mcp__ptah__`, resolves `route` from `this.roots.get(root)?.routes.get(bare)` (refreshing `listTools` once on miss), and forwards `route.upstreamName` to `state.client.callTool` (`mcp-gateway.service.ts:272-307`) — **OK**.

---

## Requirements fulfilment

| Requirement | Status | Gap |
| --- | --- | --- |
| Each upstream `(server, tool)` pair gets a unique, deterministic, stable exposed name within `<= 53` chars of `[A-Za-z0-9_]` | PARTIAL | Exhausting the 3–4 step tool ladder omits a tool (Finding 2); adding a smaller-key server with the same `baseAlias` renames an existing server (Finding 1). |
| No tool is dropped by a name collision | PARTIAL | A tool whose 3–4 candidates are contested by literal sibling tools is silently dropped (Finding 2). |
| Names that do not collide stay unchanged (no churn) | COMPLETE | Verified for bare aliases, bare tools, and non-colliding truncated/empty/non-ASCII tools. |
| A stored allow rule for a name should not silently move to a different tool | PARTIAL | Holds within one server, but fails across servers when a newly added server has a smaller `key` in the same `baseAlias` group (Finding 1). |
| Result must not depend on the order of servers or tools | PARTIAL | Holds for distinct keys/tools; fails in `assignGatewayAliases` if a duplicate `key` appears with two different `baseAlias` values (Finding 3). |
| `GATEWAY_TOOL_NAME_MAX` stays 53; `server-sources.ts` untouched | COMPLETE | Verified. |
| Unit tests for literal-suffix collision, multi-way collisions, order stability, length limits, routing | PARTIAL | Missing multi-server alias-collision routing in `mcp-gateway.service.spec.ts`, smaller-key server addition, final-rung collision, and host+sibling compound collision (Finding 5). |

Implicit requirements not addressed: Unbounded deterministic collision resolution beyond 4 fixed hash lengths so injectivity holds as a mathematical invariant rather than a 3–4 step heuristic.

---

## Edge cases

| Case | Handled | How | Concern |
| --- | --- | --- | --- |
| Literal tool equals `_6hex` or `_12hex` of colliding sibling | YES | Retired in rounds; both advance (`gateway-tool-naming.ts:149-174`) | Stops working at next rung (see below). |
| Literal tool equals `_(budget-1)hex` final candidate | NO | Ladder ends at index 3 (or 2 for over-budget/empty tools); tool omitted | **Finding 2**: tool silently dropped. |
| Over-budget tool (`> budget` chars) colliding with literal truncated+hashed sibling | YES (1–2 rungs) / NO (3 rungs) | Deduplicated ladder starts at `_6hex`, escalates to `_12hex`, `_(budget-1)hex` | Only 3 rungs before drop (**Finding 2**). |
| Server added with same `baseAlias` and smaller `key` than existing server | NO | `sorted[0]` gets bare alias without retirement | **Finding 1**: stored allow rule silently moves to new server. |
| Server literal `baseAlias` equals another server's `_4hex` / `_8hex` / `_16hex` | YES | Retired in rounds; 24-hex terminal rung exceeds `GATEWAY_ALIAS_MAX` (20) | Safe against literal `baseAlias` exhaustion. |
| Duplicate upstream `tool.name` on one server | YES | `new Set(upstreamTools)` + `routes.has(name)` skips duplicate | Expected (same upstream route). |
| Duplicate `key` with two `baseAlias` values in `assignGatewayAliases` | NO | Overwrites `ladders` in bucket insertion order | **Finding 3**: order-dependent output. |
| Tool name equals a registered host tool | YES | Reserved in `assignUniqueNames`; moves to `_6hex` | Missing test when `_6hex` is also a literal sibling (**Finding 5**). |
| Reserved `ptah` server alias + literal `ptah_<4hex>` server | YES | `RESERVED_GATEWAY_ALIAS` in `reserved`; retires `ptah_<4hex>` | Tested and verified. |
| Empty or non-ASCII tool name (`""`, `"工具😃"`) at max 25-char alias | YES | Sanitized/hashed within 53 chars of `[A-Za-z0-9_]` | Empty tool has only 3 ladder rungs (**Finding 2**). |
| Structurally malformed `alias` (`""`, `"a_"`, `"a__b"`) passed to `assignGatewayToolNames` | NO | Only checks `isValidGatewayToolName` on full name | **Finding 4**: bypasses separator invariant. |

---

## Verdict

- **Verdict / Recommendation:** **REVISE**
- **Confidence:** HIGH
- **Top risk:** Adding a server whose key sorts lexicographically before an existing server in the same `baseAlias` group silently transfers the existing server's bare alias and stored allow rules to the new server while the original owner is still connected (Finding 1), and a 4-tool literal-suffix collision still silently drops a tool by exhausting the finite ladder (Finding 2).
- **What a robust implementation would add:**
  1. Lazy unbounded salted-hash fallback after the 4 fixed rungs in `assignUniqueNames` / `assignGatewayToolNames` (and `assignGatewayAliases`), making injectivity and "no tool dropped" unconditional.
  2. Explicit resolution of Finding 1: retire contested bare server aliases when `keys.length > 1` (amending Decision 6 and the colliding-alias spec) so stored allow rules cannot silently migrate to a newly added smaller-key server.
  3. Key-level deduplication before grouping in `assignGatewayAliases`, structural alias validation in `assignGatewayToolNames`, and debug/warn logging for missing aliases in `buildGatewayToolList`.
  4. Missing tests covering multi-server alias-collision routing in `McpGateway`, final-rung collision, smaller-key server addition, and host+sibling compound collision.
