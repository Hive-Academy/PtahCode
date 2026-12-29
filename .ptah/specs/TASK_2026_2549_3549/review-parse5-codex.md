# Review of 7e3fac4a06

**Verdict — Approve with one non-blocking follow-up.** The one-line change fixes the main-process dependency gate. With the current lock and installation, electron-builder's production collector includes both parse5 8.0.1 and entities 8.1.0. I verified collection against existing dist output. I did not build, inspect a fresh ASAR or launch a packaged app.

## Findings

1. **Low risk — Declare parse5 directly at the root for reliable installs.** The root install runs before the Electron build (.github/workflows/publish-electron.yml:288,338). Without npm workspaces, apps/ptah-electron/package.json:49 cannot cause that install to fetch parse5. The current tree supplies it through other dependencies, including Angular CDK directly and Angular build through parse5-html-rewriting-stream (package-lock.json:420,1134,29793). A dependency update could remove or relocate the hoisted copy. Add `"parse5": "^8.0.1"` to root package.json:72 under dependencies and update the root package-lock.json:7 entry `packages[""].dependencies` together. Existing package records already satisfy that range. No root lock edit is needed for this app-only commit. Keep entities transitive.
2. **The wildcard matches the app convention.** 48 of 51 app dependencies use `*`, including the adjacent entries (apps/ptah-electron/package.json:46-52). The generated dist manifest retains the wildcard. The lock and installed tree supply the concrete versions.
3. **Main owns the import.** apps/ptah-electron/src/di/pi/pi-fetch.ts:5 imports only a type. Line 95 loads parse5 dynamically for HTML. pi-tools.ts:22,229 resolves the operation. The main target externalizes third-party modules (apps/ptah-electron/project.json:27-37). The existing dist/apps/ptah-electron/main.mjs:9211 contains parse5 and pi-worker.mjs has zero matches. The worker has a separate entry (project.json:273-281). No worker change is needed.

## Packaging evidence

- Nx generates both dist files (apps/ptah-electron/project.json:35-37). It reads the app manifest and prefers project versions (node_modules/nx/dist/src/plugins/js/package-json/create-package-json.js:38-63). The build runs the override patch then pruning in sequence (project.json:528-540). scripts/patch-dist-overrides.js:63-80 sets the onnxruntime-node override. scripts/prune-dist-deps.js:87-106,119-145 rejects missing declarations and removes extras from the generated dependencies and lock root. Release CI repeats pruning before invoking builder against dist (.github/workflows/publish-electron.yml:391,451).
- Under dist/apps/ptah-electron, package.json:49 and package-lock.json:65 both declare parse5. The lock records parse5 8.0.1 requiring entities ^8.0.0 at lines 10368-10375 and entities 8.1.0 at lines 7315-7317. In the repository lock, parse5 uses its nested entities 8.1.0 (package-lock.json:29773-29780,29826-29827). The top-level entities 4.5.0 at line 21804 is a separate copy.
- apps/ptah-electron/electron-builder.yml:14,23,28-38,55 enables ASAR, disables npm rebuilds and includes JS and package metadata. The unpack patterns control file placement. Neither package needs an explicit inclusion rule. Builder 26.16.1 tries npm then filesystem traversal and checks the result against the app dependencies (node_modules/app-builder-lib/out/util/appFileCopier.js:214-230,290-300). The dist-only npm listing failed because dist lacks its own installed tree. The traversal check below confirmed both packages from the shared install.

## Focused checks

`git show --format=%h 7e3fac4a06` showed one added line in apps/ptah-electron/package.json.

`node apps/ptah-electron/scripts/validate-deps.js` exited 0. Selected exact lines follow. This compares the bundle with source declarations (apps/ptah-electron/scripts/validate-deps.js:24,32,173-197).

```text
External imports found in bundle: 47
Dependencies in package.json:     51
  ✅ parse5
✅ All external imports are covered by package.json dependencies.
```

`npm --prefix dist/apps/ptah-electron list -a --include prod --include optional --omit dev --json --long --silent --loglevel=error` reported missing direct dependencies, including these exact lines.

```text
npm error code ELSPROBLEMS
npm error missing: parse5@*, required by ptah-desktop@2.1.4
```

Read-only Node probes called app-builder-lib's `getCollectorByPackageManager(PM.TRAVERSAL, dir).getNodeModules({packageName: dep.name})` with the absolute dist app directory and its manifest. They printed matching module versions and counted absent direct names. A separate local ESM import parsed `<p>A&amp;B`. Exact output lines follow.

```text
entities@8.1.0
parse5@8.0.1
Missing direct dependencies: 0
Decoded text: A&B
```
