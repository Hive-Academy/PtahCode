# B9d eligibility diagnosis
Decision: (b), the spec does not await the background refresh; no service change.
Paths below are relative to libs/frontend/core/src/lib/services/.
- providers-settings-state.service.ts:385-387: open awaits refresh.
- providers-settings-state.service.ts:399-402,449-450: refresh starts eligibility through a void-returning helper, deliberately excluding its promise.
- providers-settings-state.service.ts:445-447: advisory eligibility must not hold open/save/check controls busy.
- providers-settings-state.service.ts:453-485: eligibility has its own asynchronous read and queued-refresh lifecycle.
- providers-settings-state.service.ts:1403-1405: commits use the same nonblocking refresh hook.
- providers-settings-state.service.ts:1120,1237: remote guards affect CLI model reads only; redetectClis is not on the eligibility path.
The first test asserted ready immediately after open; the second began its failure refresh before the initial data settled.
Change: providers-settings-state.service.spec.ts:332-337,366-367,372-379 spies on the real refresh method and awaits the promises from open/save.
Call-count assertions ensure those refreshes actually occur; all existing state/data/error/saved-pin assertions remain.
No extra refresh is triggered by the waits. Production service and desktop behavior are unchanged.
Verification output: .ptah/tmp/b9d-eligibility.log.
Command: node scripts/verify.mjs --exec --task b9d-eligibility -- npx jest --config libs/frontend/chat/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/frontend/core/src/lib/services/providers-settings-state.service.spec.ts --roots ../core --testNamePattern 'loads workspace eligibility on open|clears outdated eligibility on refresh failure'
- Before edit: exit 1; 0 passed, 2 failed, 169 skipped.
- After edit: exit 0; 2 passed, 0 failed, 169 skipped; 1 suite passed.
Command: npx tsc --noEmit --project libs/frontend/core/tsconfig.lib.json — exit 0.
Command: npx eslint libs/frontend/core/src/lib/services/providers-settings-state.service.spec.ts — exit 0.
Ptah scoped diagnostics: no errors in changed spec; 115 sibling-file errors outside scope.
Open points: lint skipped module-boundary rule without cached ProjectGraph; dependency graph remained building.
Full suite was not run; no historical pre-guard execution claim is made.
Skills: angular-frontend-patterns available and loaded; ui-ux-designer available, not needed for this non-UI diagnosis.
Only source edit: the permitted spec (9 added lines); other uncommitted work retained.
