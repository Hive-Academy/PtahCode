# F10 sessions root validation

The helper now rejects regular files after checking containment. Missing entries still return undefined. All 13 Electron tests passed, including complete coverage for missing sessions.

## Decisions

The existing test “allows a link within the home and rejects an escape on the next use” already verifies the resolved directory target. I kept it unchanged and omitted a duplicate test.

## Final diff

```diff
diff --git a/libs/backend/auth-providers/src/lib/providers/codex/codex-sessions-root.ts b/libs/backend/auth-providers/src/lib/providers/codex/codex-sessions-root.ts
--- a/libs/backend/auth-providers/src/lib/providers/codex/codex-sessions-root.ts
+++ b/libs/backend/auth-providers/src/lib/providers/codex/codex-sessions-root.ts
@@ -1,4 +1,4 @@
-import { lstatSync, realpathSync } from 'node:fs';
+import { lstatSync, realpathSync, statSync } from 'node:fs';
 import { join, sep } from 'node:path';
 
 /** Resolve on each use because the sessions entry can be retargeted independently of its home. */
@@ -17,5 +17,7 @@
   if (root === home || !root.startsWith(prefix)) {
     throw new Error('Codex sessions must be strictly inside their home.');
   }
+  // The rollout reader treats ENOTDIR as an empty scan, which would falsely imply complete coverage.
+  if (!statSync(root).isDirectory()) throw new Error('Codex sessions must be a directory.');
   return root;
 }
diff --git a/libs/backend/auth-providers/src/lib/providers/codex/codex-sessions-root.spec.ts b/libs/backend/auth-providers/src/lib/providers/codex/codex-sessions-root.spec.ts
--- a/libs/backend/auth-providers/src/lib/providers/codex/codex-sessions-root.spec.ts
+++ b/libs/backend/auth-providers/src/lib/providers/codex/codex-sessions-root.spec.ts
@@ -31,9 +31,9 @@
     expect(() => codexSessionsRootFor(home)).toThrow();
   });
 
-  it('returns the contained path for a regular file', () => {
+  it('throws when sessions is a regular file', () => {
     writeFileSync(sessions, '');
-    expect(codexSessionsRootFor(home)).toBe(sessions);
+    expect(() => codexSessionsRootFor(home)).toThrow(/must be a directory/);
   });
 
   it('returns the canonical sessions directory', () => {
```

## Verification

The Jest warning uses <worktree> to omit the local account path for privacy. All other output is verbatim.

~~~sh
npx jest --config libs/backend/auth-providers/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/auth-providers/src/lib/providers/codex/codex-sessions-root.spec.ts libs/backend/auth-providers/src/lib/providers/codex/codex-account-ref.service.spec.ts
~~~

Exit code 0

~~~text
(node:1242171) Warning: Failed to load the ES module: <worktree>/libs/backend/auth-providers/jest.config.ts. Make sure to set "type": "module" in the nearest package.json file or use the .mjs extension.
(Use `node --trace-warnings ...` to show where the warning was created)

Test Suites: 2 passed, 2 total
Tests:       17 passed, 17 total
Snapshots:   0 total
Time:        3.037 s
Ran all test suites within paths "libs/backend/auth-providers/src/lib/providers/codex/codex-sessions-root.spec.ts", "libs/backend/auth-providers/src/lib/providers/codex/codex-account-ref.service.spec.ts".
~~~

~~~sh
npx jest --config apps/ptah-electron/jest.config.ts --runInBand --coverage=false --runTestsByPath apps/ptah-electron/src/di/codex-usage-roots.spec.ts
~~~

Exit code 0

~~~text
Test Suites: 1 passed, 1 total
Tests:       13 passed, 13 total
Snapshots:   0 total
Time:        3.305 s
Ran all test suites within paths "apps/ptah-electron/src/di/codex-usage-roots.spec.ts".
~~~

~~~sh
npx tsc --noEmit --project libs/backend/auth-providers/tsconfig.lib.json
~~~

Exit code 0 with no output.

~~~sh
npx tsc --noEmit --project libs/backend/auth-providers/tsconfig.spec.json
~~~

Exit code 0 with no output.

~~~sh
npx eslint libs/backend/auth-providers/src/lib/providers/codex/codex-sessions-root.ts libs/backend/auth-providers/src/lib/providers/codex/codex-sessions-root.spec.ts
~~~

Exit code 0 with no output.

~~~sh
node scripts/check-home-paths.mjs libs/backend/auth-providers/src/lib/providers/codex/codex-sessions-root.ts libs/backend/auth-providers/src/lib/providers/codex/codex-sessions-root.spec.ts .ptah/specs/TASK_2026_2444_0645/impl/F10-report.md
~~~

Exit code 0 with no output.
