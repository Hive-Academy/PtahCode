# Add the bundle size line to the preflight CI list

## Problem

`scripts/preflight.test.mjs` fails on `main`. It checks that each run line of the CI job
`checks` is in a preflight guard or in the `CI_ONLY` list. One merged change added this
test, and another merged change added the `report:bundle-size` step. Each passed alone.

## Fix

The line is in `CI_ONLY`: the step needs the webview build output, and it is not a gate.

## Check

`node --test scripts/preflight.test.mjs` and `npm run test:scripts`.
