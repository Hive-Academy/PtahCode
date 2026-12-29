# Brief B9c: Settings controls a remote client cannot use

Task `TASK_2026_2628_bcd7`, child of `TASK_2026_2617_3e1b`. Work only in the current worktree.

## Problem

A paired phone is a remote client. The host refuses every method marked `HOST_ONLY` or
`DESKTOP_ADMIN` in `libs/backend/remote-access/src/lib/policy/remote-capability-registry.ts`,
for example `settings:set`, `settings:export`, `settings:import`, `auth:setApiKey`,
`voice:setConfig`. Settings still shows most of these controls as usable, so a tap fails.
Decision 18 of the epic (approved): hide or disable what the remote client cannot use, with a
short explanation.

## Objective

In Settings on a remote client, no control that only calls an unavailable method looks usable,
and the user learns why in one short sentence. On the desktop nothing changes at all.

## How

- Use the existing `VSCodeService.isAvailableRemotely(method)`
  (`libs/frontend/core/src/lib/services/vscode.service.ts`). It returns `true` on the desktop.
  Do not hard-code method lists that the snapshot already gives, and do not change the policy.
- See how `settings/providers/providers-settings.component.ts`, `settings/advanced-settings.component.ts`
  and `settings.component.ts` already do it. Extend that pattern. Do not invent a second one.
- First make the inventory: for each Settings section, list the controls, the method each one
  calls, whether the snapshot blocks it, and what the user sees today. Put this table in the report.
- Then apply the smallest consistent treatment:
  - a section where every write is blocked: one shared notice at its top ("Change this in the
    desktop app." plus what stays readable) and disabled write controls. Values stay readable.
  - a single blocked action (export, import, sign in, reveal): hide it when nothing is left to
    read, else disable it, with the reason in visible text. A `title` alone is not enough on touch.
  - navigation, disclosure, search and read-only actions stay enabled.
- One shared presentational notice component for all sections. Reuse one if it exists.
- If a control has a local optimistic state, a blocked write must not leave it flipped.

If the full inventory is too large for one pass, order the sections by how visible they are on a
phone (Providers, General, Agents and lanes, Voice, Advanced), finish whole sections, and list
the rest. Do not leave a section half done.

## Write set

- `libs/frontend/chat/src/lib/settings/**` and specs, except files that B9a changed
  (`settings/feedback/settings-toast.*`, `settings.component.*`): in `settings.component.*` add
  only what this brief needs and keep the B9a work.
- A new notice component beside the settings components, if none exists.
- Settings sections that live in other libs: do not edit them. List them with file and line.

`libs/frontend/ui`, `libs/frontend/notification-center` and the mobile guard hold finished,
uncommitted work of lanes B9a and B9b. Do not touch them.
`libs/frontend/chat/src/lib/services/**`, `molecules/chat-input/**`, `organisms/**` and
`molecules/turn/**` belong to another session. Do not touch them.

## Rules

- Desktop: same DOM, same behavior, same order. Add a spec that proves it for one section.
- `compact` = below 640 px, or height below 500 px when narrower than 1024 px. The notice and its
  controls work at 360 px. Raw buttons are at least 44 x 44 px in `compact`.
- Never put `compact:` and `sm:/md:/lg:/min-[...]/max-[...]` classes for one property on one
  element without `compact:!`.
- Signals, `OnPush`, standalone components, no `any`. Keep every `data-testid` and accessible name.
- Short, plain UI text. No blame, no jargon, no word such as "RPC" or "host-only".
- The repository is public: no home paths, account names or email addresses in any file.

## Checks (focused only)

Never run `npm run verify`, `nx`, a build, `serve` or e2e. From the worktree root:

- `node scripts/verify.mjs --exec --task b9c -- npx jest --config libs/frontend/chat/jest.config.ts --runInBand --coverage=false --runTestsByPath <specs>`
- `npx tsc --noEmit --project libs/frontend/chat/tsconfig.lib.json`
- `npx eslint <changed files>` and `npx prettier --check <changed files>`

## Forbidden

`git commit`, `git push`, `git stash`, `git restore`, `git checkout`, `git reset`, `git clean`,
branch changes and any `gh` command.

## Report

`b9c-report.md` in this folder, created early as a skeleton: inventory table, files changed,
checks with exit codes, decisions with evidence, what is left, visual check list.
Reply with `WROTE: <path>` and one line.
