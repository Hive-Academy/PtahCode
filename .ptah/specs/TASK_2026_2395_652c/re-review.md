# Code Logic Re-Review — `TASK_2026_2395_652c`

- **Verdict:** REVISE
- **Score:** 6/10

## Remaining Defects

### 1. Blocking — Infinite loop and OOM on unpaired UTF-16 surrogates in upstream tool names

- **Location:** `libs/backend/cli-agent-runtime/src/lib/mcp-directory/gateway/gateway-tool-naming.ts:55-57`, `157-175`, `275-298`
- **Concrete failing input:**
  - `assignGatewayToolNames('github', ['\uD800', '\uD801'], new Set())`
  - `assignGatewayToolNames('github', ['search_\uD800', 'search_\uFFFD'], new Set())`
- **Root cause:**
  1. `new Set(upstreamTools)` (`gateway-tool-naming.ts:275`) compares JavaScript strings by UTF-16 code units, so `'\uD800'`, `'\uD801'`, and `'\uFFFD'` remain distinct entries in `ladders`.
  2. `sha256Hex` (`gateway-tool-naming.ts:55-57`) encodes strings with `'utf8'`. Node's UTF-8 encoder is lossy on unpaired UTF-16 surrogates (`0xD800`–`0xDFFF`): every lone surrogate is replaced with `U+FFFD` (`0xEF 0xBF 0xBD`).
  3. Consequently, both tools produce identical sanitized strings, identical fixed ladders (positions `0..3`), and identical salted hashes `sha256Hex(`${tool}\u0000${position}`)` for **every** `position >= 4`.
  4. In `assignUniqueNames` (`gateway-tool-naming.ts:157-175`), both tools emit the exact same candidate on every round, `seen.has(name)` adds it to `retired`, both increment `position`, and the `while (true)` loop never terminates. Previously (with finite ladders), this input dropped both tools after 4 rounds; with unlimited salted rungs, it hangs the event loop at 100% CPU and grows `retired` until V8 OOM.
- **Reachability:** Standard RFC 8259 JSON-RPC `tools/list` responses from any remote HTTP/SSE or stdio MCP server can transmit `{"name":"\uD800"}` and `{"name":"\uD801"}` as plain ASCII JSON escapes. `Response.json()` / `JSON.parse()` decodes them to distinct JS strings (`0xD800`, `0xD801`), and `@modelcontextprotocol/sdk`'s `z.string()` accepts them straight into `buildGatewayToolList` -> `assignGatewayToolNames`.
- **Suggested fix:**
  - Hash salted candidates with UTF-16LE bytes (bijective on all JavaScript strings, unlike UTF-8), while keeping fixed rungs on UTF-8 for zero churn:
    ```ts
    createHash('sha256')
      .update(Buffer.from(`${tool}\u0000${position}`, 'utf16le'))
      .digest('hex')
      .slice(0, maxHashLength)
    ```
    Because `String(position)` consists only of ASCII digits (`0x0030`–`0x0039`, never `0x0000`), `Buffer.from(`${tool}\u0000${position}`, 'utf16le')` is strictly injective over all `(tool: string, position: number)` pairs, including strings containing `\u0000` or unpaired surrogates. (If preserving UTF-8 salted hashes for well-formed strings is preferred, use UTF-8 when `tool.isWellFormed()` and prefix ill-formed `'utf16le'` buffers with `0xff`.)
  - Add a regression test in `libs/backend/cli-agent-runtime/src/lib/mcp-directory/gateway/gateway-tool-naming.spec.ts` for `['\uD800', '\uD801', '\uFFFD']` verifying termination, 3 unique valid names `<= 53` chars, and order independence.

## Verification of Checked Items

1. **Finding 2 (unlimited salted rungs — `gateway-tool-naming.ts:271-298`):**
   - For all well-formed Unicode strings (including strings containing `\u0000`, since `String(position)` is pure ASCII digits), no finite upstream list or `hostToolNames` set drops a tool, every emitted name is valid (`[A-Za-z0-9_]`, `<= 53` chars), rounds terminate, and results are strictly independent of input order.
   - Fails only on the unpaired UTF-16 surrogate infinite loop above.
2. **Finding 4 (malformed alias rejection + missing-alias debug log — `gateway-tool-naming.ts:53,268-270`, `gateway-tool-list.ts:39-45`):**
   - `alias.length > GATEWAY_ALIAS_MAX + 5 || !VALID_GATEWAY_ALIAS.test(alias)` rejects empty, leading/trailing `_`, `__`, non-`[a-z0-9_]`, and `> 25`-char aliases while accepting every alias `assignGatewayAliases` can emit, ensuring `budget >= 26` and `maxHashLength >= 25`.
   - `buildGatewayToolList` skips `listed === undefined` silently and logs `debug('MCP gateway skipped a server without an alias', { server: endpoint.serverName })` when `alias === undefined` before calling `onMissing`. Verified clean.
3. **Finding 5 (new regression tests — `gateway-tool-naming.spec.ts:266-285,340-368`, `mcp-gateway.service.spec.ts:659-683`):**
   - All four requested scenarios (every fixed rung occupied by literals + second salted rung and over-budget tool, host name + literal 6-hex sibling, 3-server colliding-alias routing in both orders, malformed aliases) are meaningfully asserted and pass (`npx jest` on both specs: 2 suites, 106/106 tests passed).
4. **Findings 1 and 3 (decisions 11, 12):**
   - Confirmed untouched and not worsened by the fix round.
