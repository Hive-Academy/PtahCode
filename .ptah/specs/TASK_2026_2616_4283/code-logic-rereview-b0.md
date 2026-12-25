Verdict: APPROVED
Review family: gemini; implementer family: claude

Re-review of commit `7641dfb9a1` ("fix(shared): refuse percent-encoded Space CSP hosts") against `.ptah/specs/TASK_2026_2616_4283/code-logic-review-b0.md`.

## Original findings
1. Percent-encoded characters in CSP origins (`space-csp.ts:83,87,188`): **fixed** — `'https://%2a.com'`, `'https://%2a.co.uk'`, `'https://%2a.github.io'`, `'https://%2a.%2a.example.com'`, `'https://a%2ab.example.com'`, `'https://a%3bb.example.com'`, `'https://a%2cb.example.com'`, `'https://a%27b.example.com'`, and `'https://a%22b.example.com'` are all rejected with `'forbidden-character'`, and non-LDH parsed hosts such as `'https://a_b.example.com'` and `'https://a!b.example.com'` are rejected with `'invalid-origin'` via `PARSED_HOST_PATTERN`.
2. Misplaced `eslint-disable-next-line` in `space-csp.ts` (`space-csp.ts:84-85,114`): **fixed** — `CONTROL_CHARS` was extracted with the directive directly above it; `npx eslint libs/shared/src/mcp-apps-contracts/space-*.ts libs/shared/src/mcp-apps-contracts/index.ts apps/ptah-electron/src/spaces/space-public-suffix*.ts` exited with code 0.
3. `_meta.ui: []` visibility fallback (`space-launch-meta.schemas.ts:64`): **fixed** — `toolVisibility({ name: 't', _meta: { ui: [] } })` returns `[]` and `isAppVisibleTool({ name: 't', _meta: { ui: [] } })` returns `false`.
4. `classifySpaceServer` trailing-dot `localhost.` (`space-csp.ts:106-109`): **fixed** — `classifySpaceServer('http://localhost.:3000/mcp')` returns `'development'`.
5. Empty authority rejection reason (`space-csp.ts:163`): **fixed** — `buildSpaceCsp({ connectDomains: ['https://'] }, ...)` and `'https:///'` reject with `'invalid-origin'`.

## New findings
None.

## Additional checks
- **Bypass probes** (via temporary Node probe under `.ptah/tmp/`, deleted after run): uppercase percent-encoding (`'https://%2A.com'`, `'https://a%3Bb.example.com'`, `'https://a%00b.example.com'`) and IPv6 zone IDs (`'https://[fe80::1%eth0]'`, `'https://[fe80::1%25eth0]'`) reject as `'forbidden-character'`; full-width punctuation (`'https://＊.com'`, `'https://a；b.example.com'`, `'https://a，b.example.com'`, `'https://a＇b.example.com'`, `'https://a＂b.example.com'`, `'https://a／b.example.com'`) rejects as `'invalid-origin'`; full-width `'https://ｌｏｃａｌｈｏｓｔ'` and `'https://１２７.０.０.１'` normalize via `new URL()` and reject on public servers as `'local-name'` and `'ip-literal'`; IDN/Punycode `'https://*.xn--p1ai'` and trailing-dot wildcards `'https://*.com.'`, `'https://*.co.uk.'`, `'https://*.github.io.'` reject as `'public-suffix-wildcard'`; `'https://*.localhost.'` rejects as `'local-name'`; `'https://example.com..'`, `'https://*..example.com'`, and `'https://[::1.]'` reject as `'invalid-origin'`.
- **Focused Jest suites**:
  - `node scripts/verify.mjs --exec --task b0-review -- npx jest --config libs/shared/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/shared/src/mcp-apps-contracts/space-path.spec.ts libs/shared/src/mcp-apps-contracts/space-csp.spec.ts libs/shared/src/mcp-apps-contracts/space-rate-limit.spec.ts libs/shared/src/mcp-apps-contracts/space-launch-meta.schemas.spec.ts libs/shared/src/mcp-apps-contracts/space-manifest.schemas.spec.ts libs/shared/src/mcp-apps-contracts/space-bridge.schemas.spec.ts` -> 6 suites, 258 tests passed.
  - `node scripts/verify.mjs --exec --task b0-review -- npx jest --config apps/ptah-electron/jest.config.ts --runInBand --coverage=false --runTestsByPath apps/ptah-electron/src/spaces/space-public-suffix.spec.ts` -> 1 suite, 12 tests passed.
- **Diagnostics**: `ptah_get_diagnostics` on the 4 changed files -> 0 errors, 0 warnings.
