# B08 acceptance fix

D23 limits the change to `libs/backend/remote-machines/src/lib/machines-service.spec.ts`. Added a type-only import and cast the two injected Jest mocks to `typeof runSshWorkerCommand` at the injection sites. The mock implementations, assertions, and production behavior are unchanged. The existing precondition and concurrent-pairing tests passed.

| Check | Result | Log |
| --- | --- | --- |
| Focused Jest run for `machines-service.spec.ts` and `ssh-worker-commands.spec.ts` | Pass, 2 suites and 52 tests. Node emitted a Jest config module-loading warning. | `.ptah/tmp/B08-fix-jest.log` |
| ESLint on `machines-service.spec.ts` | Pass | `.ptah/tmp/B08-fix-eslint.log` |
| Scoped Ptah diagnostics | Unavailable after 45 seconds | `.ptah/tmp/B08-fix-diagnostics.log` |

The production caller migration to pinned SSH remains assigned to B15. Token usage unavailable.
