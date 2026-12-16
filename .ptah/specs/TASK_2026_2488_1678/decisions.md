# Decisions

1. **REST client in `scripts/store-submission.js`, spec in
   `scripts/store-submission.spec.ts`.**
   Options: inline PowerShell in the workflow vs a testable script. Evidence:
   `scripts/jest.config.ts` + `npm run test:scripts` already exist for
   `scripts/*.spec.ts`, and the repo keeps logic-heavy helpers (verify args,
   verify lock, observation drain) in `scripts/` with specs. A plain CommonJS
   `.js` file runs on the runner with `node` alone (no ts-node, no install);
   the spec imports it with `require`. Reversible: yes, it is a file move.

2. **The submission ID comes from `upload` and every later command receives
   it as `--submission-id`.**
   Options: keep product-scoped lookups vs pin. Evidence: issue #1678. The
   product-scoped endpoints that remain are only the application read and
   the draft creation, both before the ID exists. Reversible: no need.

3. **Reuse the msstore publish sequence: delete an existing pending draft
   when a published submission exists, then POST a fresh draft.**
   Options: reuse the pending draft vs reseed. Evidence: msstore-cli's
   `IStorePackagedAPIExtensions.PublishAsync` does exactly this, and the
   workflow's existing error text documents it; a stale draft from a failed
   run must not leak into the next release. Reversible: yes.

4. **Keep requiring the same store-submission modes and gates.** The
   `commit` / `no-commit` / `skip` modes, the "refuse unless publishing"
   guard, the appx min-version gate and the fail-closed package-list
   verification stay. The script ports the legacy package logic (version and
   architecture match, PendingDelete marking, re-read verification).

5. **Drop the `.appx` → `.msix` rename.**
   Options: keep the renamed copy vs upload the real `.appx`. Evidence: the
   rename existed only because msstore-cli's extension check rejected
   `.appx` (workflow comment, msstore-cli `MSIXProjectPublisher`). The
   Submission API takes whatever file name the submission lists and the
   Store reads the manifest. Legacy detection now compares against the
   extension of the current upload instead of hardcoding `.msix`.
   Reversible: yes.

6. **`MSSTORE_SELLER_ID` is no longer required by the job.**
   Evidence: it exists for `msstore reconfigure`; the Submission API only
   needs tenant/client/secret and the product ID. The variable can stay
   configured; the job no longer refuses to run without it.

7. **`scripts/tsconfig.json` gets `allowJs: true`.**
   Options: leave it and accept a ts-jest warning, or allow the JS import.
   Evidence: the spec imports the plain-JS helper; without `allowJs` ts-jest
   warns on every run. `include` stays `./**/*.ts`, so no JS file is added to
   the program. Reversible: yes.

8. **The Store API calls stay in one dependency-free CommonJS script.**
   Options: TypeScript via ts-node (needs checkout + install in the store
   job), ESM (the scripts Jest config is CommonJS), or plain CommonJS.
   Evidence: the store job has no workspace install; `node
scripts/store-submission.js` runs on the runner as-is, and the existing
   `scripts/jest.config.ts` (`testMatch **/*.spec.ts`, ts-jest CommonJS)
   can test it. Reversible: yes.
