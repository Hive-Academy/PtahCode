# Batch D review fixes

## Changes

- Cache pruning accepts a symlinked parent and skips a symlinked root. The ownership marker, directory and generation-name checks still apply. At week 10, the regression test checks that pruning through the parent deletes week 8 and keeps weeks 9 and 10. Pruning through the root symlink preserves all three.
- A deletion error affects only the failed generation. The test makes the first call to the public Node `fs.rmSync` method throw and checks that the other old generation is removed. It works independently of directory enumeration order and filesystem permissions.
- Reversed the holder-count change in `canTakeNow` and restored its caller to HEAD. With only slot 1 held, slot 0 stays available for the earlier one-slot ticket until the last holder exits. Letting later two-slot runs take slot 0 can keep the holder count above zero indefinitely. The reviewer’s simulation observed 351 runs passing the waiter in 2,000 ticks.
- The replacement test uses the same queue for two decisions. The later two-slot ticket waits behind the one-slot ticket while slot 1 is held. After slot 1 drains, the one-slot ticket takes slot 0.

## Verification

- With the holder-count condition still present, `node --test scripts/jest-cache.test.mjs scripts/verify-lock.test.mjs` exited 1. The replacement test failed at its first assertion because the later ticket had no wait reason. The other 27 tests passed.
- After restoring the queue behavior, the same command exited 0. All 28 tests passed, with none skipped.
- `npx eslint scripts/verify-lock.mjs scripts/verify-lock.test.mjs` exited 0 with zero errors and three existing warnings in `verify-lock.mjs`.
- `npx prettier --check scripts/verify-lock.mjs scripts/verify-lock.test.mjs .ptah/specs/TASK_2026_2593_c4d5/batch-d-report.md` passed for all three files.
