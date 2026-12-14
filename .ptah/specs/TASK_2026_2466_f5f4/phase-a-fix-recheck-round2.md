VERDICT: REVISE (1 defect)

## Defect 1 (B3 rollback order) — PASS

## Defect 2 (S1 TOCTOU residual) — PASS

## Defect 3 (S2/A3-1 URL userinfo) — FAIL

`libs/backend/remote-access/src/lib/policy/secret-shape.ts:15-25` consumes an entire non-whitespace span in one match, skipping later URL starts. All five requested Node checks passed, but the comma-separated list `https://example.test/r,ssh://user:pass@host/r` returned true with the old detector and false with the new one. Node parses the second URL as part of the first URL’s path, leaving both credential fields empty. No other string rule catches this input, so `libs/backend/remote-access/src/lib/policy/remote-redactions.ts:31-33` returns the credentials unchanged. Check each scheme start independently and add this case to the detector and masked-display tests.
