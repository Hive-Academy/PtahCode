Verdict: REVISE
Review family: gemini; implementer family: claude

Commit reviewed: `5e9a2dc103` ("feat(shared,electron): add Spaces contracts and CSP builder")
Scope: `libs/shared/src/mcp-apps-contracts/space-{path,csp,rate-limit,launch-meta.schemas,manifest.schemas,bridge.schemas}.ts` with specs, `libs/shared/src/mcp-apps-contracts/index.ts`, `apps/ptah-electron/src/spaces/space-public-suffix.ts` with spec, `package.json`, and `package-lock.json`.

## Findings

### 1. Percent-encoded characters in CSP origins bypass wildcard, public-suffix, and injection checks
- **Severity**: Blocking
- **Location**: `libs/shared/src/mcp-apps-contracts/space-csp.ts:141-199` (and lines `82`, `160-166`, `181-205`)
- **Failing input / scenario**: Passing percent-encoded characters in `connectDomains` or `resourceDomains` entries when calling `buildSpaceCsp`:
  - `'https://%2a.com'` -> accepted as `'https://*.com'` (0 rejections), widening all five resource directives (`script-src`, `style-src`, `img-src`, `font-src`, `media-src`) or `connect-src` to every `.com` domain.
  - `'https://%2a.co.uk'` -> accepted as `'https://*.co.uk'`; `'https://%2a.github.io'` -> accepted as `'https://*.github.io'`.
  - `'https://%2a.%2a.example.com'` -> accepted as `'https://*.*.example.com'`; `'https://a%2ab.example.com'` -> accepted as `'https://a*b.example.com'`.
  - `'https://a%3bb.example.com'` -> accepted as `'https://a;b.example.com'` (injects `;` CSP directive separator into the header).
  - `'https://a%2cb.example.com'` -> accepted as `'https://a,b.example.com'` (injects `,` CSP policy separator into the header).
  - `'https://a%27b.example.com'` and `'https://a%22b.example.com'` -> accepted as `"https://a'b.example.com"` and `'https://a"b.example.com'` (injects `'` and `"`).
- **Evidence**: `checkOrigin` checks `FORBIDDEN_CHARS` (line 141), `rest.startsWith('*.')` (line 160), and `rest.includes('*')` (line 162) on the raw input *before* calling `new URL(`${scheme}://${rest}`)` (line 166). In Node v26.15.0, WHATWG `new URL()` percent-decodes `%2a` -> `*`, `%3b` -> `;`, `%2c` -> `,`, `%27` -> `'`, and `%22` -> `"` in `url.hostname`. Because `wildcard` was evaluated as `false` before `new URL()`, `options.isPublicSuffix(host)` (line 195) is skipped, and `host` is never re-checked for `%`, `*`, or `FORBIDDEN_CHARS` before `writeHeader` emits it verbatim into the CSP header. Confirmed via a TypeScript-transpiled Node probe against `buildSpaceCsp`.
- **Fix**: Reject `%` in `rest` (e.g., add `%` to the authority reject check on line 158) before calling `new URL()`, and also validate `host` after `new URL()` (re-checking `!FORBIDDEN_CHARS.test(host)` and `!host.includes('*')`, or matching an explicit post-normalization ASCII host pattern such as LDH labels / `[ipv6]`).

### 2. ESLint fails on `space-csp.ts` due to misplaced `eslint-disable-next-line` comment
- **Severity**: Serious
- **Location**: `libs/shared/src/mcp-apps-contracts/space-csp.ts:106-108`
- **Failing input / scenario**: Running ESLint on the changed files (`npx eslint libs/shared/src/mcp-apps-contracts/space-csp.ts` or `npm run verify -- -t lint -p shared`).
- **Evidence**: Ran `npx eslint libs/shared/src/mcp-apps-contracts/space-*.ts libs/shared/src/mcp-apps-contracts/index.ts apps/ptah-electron/src/spaces/space-public-suffix*.ts`, which exited with code 1:
  - `106:3 warning Unused eslint-disable directive (no problems were reported from 'no-control-regex')`
  - `108:14 error Unexpected control character(s) in regular expression: \x00, \x1f no-control-regex`
  Line 106 places `// eslint-disable-next-line no-control-regex` above `return text` (line 107) rather than above `.replace(/[\u0000-\u001f\u007f-\u009f]/g, '?')` (line 108).
- **Fix**: Move `// eslint-disable-next-line no-control-regex` immediately above line 108 (or extract the control-character regex to a constant with the directive directly above it).

### 3. `toolVisibility` treats `_meta.ui: []` as default visibility (`['model', 'app']`) instead of malformed (`[]`)
- **Severity**: Moderate
- **Location**: `libs/shared/src/mcp-apps-contracts/space-launch-meta.schemas.ts:64`
- **Failing input / scenario**: `toolVisibility({ name: 't', _meta: { ui: [] } })` returns `['model', 'app']`, and `isAppVisibleTool({ name: 't', _meta: { ui: [] } })` returns `true`.
- **Evidence**: Line 64 checks `if (ui === null || typeof ui !== 'object') return [];` without `!Array.isArray(ui)` (contrast `metaRecord` on line 46, which checks `!Array.isArray(meta)`). An array satisfies `typeof ui === 'object'`, has `ui['visibility'] === undefined`, and falls through to `return DEFAULT_VISIBILITY` on line 66 instead of failing closed with `[]` like `ui: null` or `ui: 'app'`. Confirmed via Node probe.
- **Fix**: Update line 64 to `if (ui === null || typeof ui !== 'object' || Array.isArray(ui)) return [];` and add a unit test covering `_meta: { ui: [] }`.

### 4. `classifySpaceServer` does not normalize a trailing dot on `localhost.`
- **Severity**: Minor
- **Location**: `libs/shared/src/mcp-apps-contracts/space-csp.ts:101`
- **Failing input / scenario**: `classifySpaceServer('http://localhost.:3000/mcp')` returns `'public'`, whereas `checkOrigin` (`space-csp.ts:182`) strips a single trailing dot from `url.hostname` and accepts `'http://localhost.:4000'` as a `'development'` loopback origin.
- **Evidence**: `space-csp.ts:101` checks `LOOPBACK_HOSTS.has(url.hostname)` directly without stripping a trailing dot (`new URL('http://localhost.:3000/mcp').hostname === 'localhost.'`). Confirmed via Node probe.
- **Fix**: Normalize a single trailing dot in `classifySpaceServer` before checking `LOOPBACK_HOSTS` (or explicitly document/reject trailing-dot loopback server URLs consistently in both functions).

### 5. Empty authority origins report `'wildcard-position'` instead of `'invalid-origin'`
- **Severity**: Minor
- **Location**: `libs/shared/src/mcp-apps-contracts/space-csp.ts:162`
- **Failing input / scenario**: `buildSpaceCsp({ connectDomains: ['https://'] }, publicServer)` and `buildSpaceCsp({ connectDomains: ['https:///'] }, publicServer)` reject with `reason: 'wildcard-position'` even though the input contains no `*`.
- **Evidence**: On line 162, `if (rest.includes('*') || rest === '') return reject('wildcard-position');` runs when `rest === ''` regardless of whether `wildcard` was true. Confirmed via Node probe.
- **Fix**: Return `'invalid-origin'` when `rest === ''` and `wildcard` is false (e.g., check `if (rest === '') return reject(wildcard ? 'wildcard-position' : 'invalid-origin');` before `rest.includes('*')`).

## Five logic questions

### 1. How does this fail silently?
- Malformed `_meta.ui` as an empty array (`_meta: { ui: [] }`) silently grants default `['model', 'app']` visibility in `space-launch-meta.schemas.ts:64` instead of failing closed (`[]`).
- Misplaced `eslint-disable-next-line` in `space-csp.ts:106` causes the lint check to fail on `shared` even though unit tests and `tsc` pass.

### 2. What user action produces unexpected behaviour?
- None directly in B0 (pure contracts and `tldts` adapter), though an app declaring `https://localhost.:3000` has `classifySpaceServer` return `'public'` while `buildSpaceCsp` treats `localhost.` as `localhost`.

### 3. What input data produces a wrong answer?
- Percent-encoded hostnames in `buildSpaceCsp` (`'https://%2a.com'`, `'https://%2a.co.uk'`, `'https://a%3bb.example.com'`, `'https://a%2cb.example.com'`, `'https://a%27b.example.com'`) bypass `FORBIDDEN_CHARS`, `wildcard-position`, and `public-suffix-wildcard` checks (`space-csp.ts:141-199`).
- `_meta: { ui: [] }` produces `['model', 'app']` from `toolVisibility` (`space-launch-meta.schemas.ts:64`).
- `'https://'` and `'https:///'` produce reject reason `'wildcard-position'` instead of `'invalid-origin'` (`space-csp.ts:162`).

### 4. What happens when a dependency fails?
- `new URL(...)` failures in `classifySpaceServer` (`space-csp.ts:96`) and `checkOrigin` (`space-csp.ts:167`) fail closed (`null` and `'invalid-origin'`, respectively).
- `tldts.parse` returning `domain: null` (e.g., unknown TLDs or IP-like strings) causes `isPublicSuffixHost` (`apps/ptah-electron/src/spaces/space-public-suffix.ts:17`) to return `true`, failing closed for wildcard entries.
- Notice `SpaceTokenBucket` (`space-rate-limit.ts:42,50-56`) defaults to wall-clock `Date.now`; if the system clock steps backwards by a large interval, `now > this.last` stays false until `Date.now()` catches up to `this.last` (intentional no-refill-on-backwards-clock behavior tested in `space-rate-limit.spec.ts:38-48`).

### 5. What is missing that the requirements never mentioned?
- Post-URL-parse validation of `url.hostname` in `space-csp.ts` (because WHATWG `new URL` percent-decodes hostname characters like `%2a`, `%3b`, `%2c`, `%27`, `%22`).
- Consistent `!Array.isArray(...)` guard on `_meta.ui` in `space-launch-meta.schemas.ts:64`.

## Checked and fine

- **Focused unit tests**:
  - `node scripts/verify.mjs --exec --task b0-review -- npx jest --config libs/shared/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/shared/src/mcp-apps-contracts/space-path.spec.ts libs/shared/src/mcp-apps-contracts/space-csp.spec.ts libs/shared/src/mcp-apps-contracts/space-rate-limit.spec.ts libs/shared/src/mcp-apps-contracts/space-launch-meta.schemas.spec.ts libs/shared/src/mcp-apps-contracts/space-manifest.schemas.spec.ts libs/shared/src/mcp-apps-contracts/space-bridge.schemas.spec.ts` -> 6 suites, 243 tests passed.
  - `node scripts/verify.mjs --exec --task b0-review -- npx jest --config apps/ptah-electron/jest.config.ts --runInBand --coverage=false --runTestsByPath apps/ptah-electron/src/spaces/space-public-suffix.spec.ts` -> 1 suite, 12 tests passed.
- **Focused TypeScript checks** (shared, electron, and downstream backend consumers of `@ptah-extension/shared/mcp-apps-contracts`):
  - `npx tsc --noEmit --project libs/shared/tsconfig.spec.json` -> passed (exit 0).
  - `npx tsc --noEmit --project libs/shared/tsconfig.lib.json` -> passed (exit 0).
  - `npx tsc --noEmit --project apps/ptah-electron/tsconfig.spec.json` -> passed (exit 0).
  - `npx tsc --noEmit --project apps/ptah-electron/tsconfig.app.json` -> passed (exit 0).
  - `npx tsc --noEmit --project libs/backend/platform-electron/tsconfig.lib.json` -> passed (exit 0).
  - `npx tsc --noEmit --project libs/backend/rpc-handlers/tsconfig.lib.json` -> passed (exit 0).
  - All new `space-*.ts` contracts are pure TypeScript/Zod without Node-only or Electron-only imports, and `apps/ptah-electron/project.json` bundles `tldts` (not marked external).
- **CSP baseline & non-percent-encoded attacks (`space-csp.ts`)**:
  - Baseline directives match `implementation-plan.md` 3.2; `worker-src`, `unsafe-eval`, and bare `*` are absent.
  - Non-array `connectDomains`/`resourceDomains`, oversized arrays (>64 entries), >32 accepted origins, and >8 KiB total header byte size (accounting for 5x expansion of `resourceDomains`) are capped without widening the baseline.
  - IP literals in short, decimal, octal, hex, IPv6, and IPv4-mapped IPv6 forms (`127.1`, `0177.0.0.1`, `0x7f.1`, `3232235777`, `[::1]`, `[0:0:0:0:0:0:0:1]`, `[::ffff:7f00:1]`, `[0:0:0:0:0:ffff:127.0.0.1]`, `[fc00::1]`, `[fe80::1]`) are normalized by `new URL()` and rejected as `'ip-literal'` for public servers.
  - Development server loopback exception (`127.0.0.1`, `[::1]`, `localhost`) enforces `RESOURCE_SCHEMES` (`ws:`/`wss:` still rejected in `resourceDomains`) and still rejects wildcards (`http://*.localhost:4000`), `127.0.0.2`, `app.localhost`, and non-loopback `http:`.
  - `frameDomains` and `baseUriDomains` are ignored and reported in `ignored` when non-empty or non-array.
- **Public suffix adapter (`apps/ptah-electron/src/spaces/space-public-suffix.ts`)**:
  - Uses `tldts` with `allowPrivateDomains: true, extractHostname: false`; verified against ICANN suffixes (`com`, `co.uk`, `xn--p1ai`), PSL private domains (`github.io`, `workers.dev`, `pages.dev`, `s3.amazonaws.com`, `herokuapp.com`, `cloudfront.net`, `blogspot.com`, `appspot.com`), PSL wildcard rules (`a.kawasaki.jp`, `us-east-1.elb.amazonaws.com`, `ec2.compute-1.amazonaws.com`, `a.ck`), and unknown TLDs (`unknowntld`).
- **Document URL & app path (`space-path.ts`)**:
  - `encodeBase32Lower` matches RFC 4648 vectors; `spaceHostFromDigest` and `spaceKeyFromDigest` check minimum digest byte lengths and produce `[a-z2-7]{26}` / `[a-z2-7]{16}`.
  - `parseSpaceDocumentUrl` rejects uppercase schemes/hosts, ports, userinfo, query strings, fragments, trailing slashes, trailing newlines (`\n`), percent-encoded segments, and dot segments.
  - `isValidSpacePath` enforces leading `/`, rejects `//`, `\`, length > 2048, and C0/DEL/C1 control characters (`\u0000-\u001f`, `\u007f-\u009f`).
- **Bridge inbound parser (`space-bridge.schemas.ts`)**:
  - `parseSpaceInbound` never produces a reply for notifications (missing `id`), including unknown notification methods, invalid notification params, and request methods sent without `id`.
  - Uses `hasOwn` (`Object.prototype.hasOwnProperty.call`) so `'toString'` / `'constructor'` / `'__proto__'` do not match prototype keys.
  - Distinguishes `id: 0` (valid request/response id via `'id' in message`) from missing `id`, rejects `id: null`, `id: NaN`, `id: Infinity`, non-integer numbers, and non-plain/non-`2.0` envelopes without crashing.
  - Returns `-32601` for unknown request methods (including notification-only methods sent with `id`) and `-32602` for invalid params.
- **Rate limiter & flood meter (`space-rate-limit.ts`)**:
  - `SpaceTokenBucket` and `SpaceFloodMeter` reject non-positive / non-finite options, cap tokens at `burst`, cap stored drop timestamps at `maxDrops + 1`, and trip only after `> maxDrops` within `windowMs`.
- **Manifest schema & locale resolution (`space-manifest.schemas.ts`)**:
  - Enforces item/group/locale/label/count limits, rejects negative/fractional/string `count`, keeps omitted `count` as `undefined`, and resolves locales in order: exact -> language -> `'en'` -> first key (case-insensitive).

## Decisions

None.

## Clarifications Needed

None.
