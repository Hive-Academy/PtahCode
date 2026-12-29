# Safety gap 2

`ParentDeliveryDrainerService.activateParent` now checks the live session child registry before resolving the activation host. A stopped child bypasses the host and receives the existing non-retryable deferral with reason `stopped`. The existing bookkeeping and `Completion deferred` log remain in place. No state was added. The spec was unchanged.

- Jest passed all 66 tests in `parent-delivery-drainer.service.spec.ts`, including `declines activation of a stopped child recipient with reason stopped`. See `.ptah/tmp/gap2-jest.log`.
- ESLint exited 0 for `parent-delivery-drainer.service.ts` with zero errors and one `max-lines` warning (708 lines, limit 700). ESLint skipped `@nx/enforce-module-boundaries` because no cached project graph was available. See `.ptah/tmp/gap2-eslint.log`.
