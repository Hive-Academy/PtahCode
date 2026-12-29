# B9d: "Agents and lanes" matrix on a remote client

Read `b9c-report.md` in this folder first: it holds the pattern, the decisions and the "Left" list. Follow the same pattern.

## Goal

On a phone (a remote browser client) no control in Settings > Providers > Agents and lanes fails on use. A control that calls a method the remote client cannot use is hidden or disabled, with a short visible reason. Values stay readable. The desktop does not change.

- Reason text: the shared component `libs/frontend/chat/src/lib/settings/shared/desktop-only-notice.component.ts`. One notice for the matrix, not one per row.
- Availability: `VSCodeService.isAvailableRemotely(method)`. Use `isRemoteClient` only where a method is refused per field, with a comment.
- Known blocked: `ptahCli:create|update|delete`, `agent:installCli`, `agent:openCliSignIn`, `provider:setAccountSelection`, the field `cursorApiKey`. Confirm each one, and check every other method that these components call, in the host allow list. Do not change the host.
- The "CLI models" read uses `settings:get`, which the host refuses. Do not send the read on a remote client, and show no load error with Retry there (`providers/agents-routing-settings.component.ts`).
- 44 px targets and 16 px inputs in compact for controls in these files that miss them. Never put `compact:` and `sm:/md:/lg:/min-[...]` for the same property on one element without `compact:!`.

## Write set

`libs/frontend/chat/src/lib/settings/ptah-ai/`: `cli-orchestration-matrix*`, `lanes-*`, `cli-lane-default-cell*`, `claude-lane-account-cell*`, `cursor-credential-popover*`, `cli-tier-mapping-modal*`, `cli-setup/*`; `libs/frontend/chat/src/lib/settings/providers/`: `add-cli-instance-modal*`, `agents-routing-settings*`; their specs.
Also add the specs that `b9c-report.md` lists as missing: remote state of the Main agent popover, the drawer notices, the Accounts list and the background roles. Extend existing spec files where one exists.
Edit nothing else. Another agent does not work in this worktree, but the tree holds uncommitted work from three earlier batches: leave it alone.

## Rules

- No git commit, push, stash, restore, reset or checkout. No `gh`, `npm run verify`, `nx`, build or e2e.
- Tests: `node scripts/verify.mjs --exec --task b9d -- npx jest --config libs/frontend/chat/<jest config> --runInBand --coverage=false --runTestsByPath <specs>`. Write the output to `.ptah/tmp/b9d.log` and read the tail.
- Then `npx tsc --noEmit --project libs/frontend/chat/tsconfig.lib.json`, `npx eslint <changed files>`, and `npx prettier --check` for files that were formatted at HEAD.
- Test behavior: with a mocked remote client, assert that the control is absent or disabled, that the notice is shown and that no blocked call is sent; with a desktop client, assert that nothing changed.

## Deliverable

`b9d-report.md` in this folder, at most 80 lines: inventory table (control, method, blocked, now on a phone), files changed, exact commands with exit codes and counts, decisions, what is left.
