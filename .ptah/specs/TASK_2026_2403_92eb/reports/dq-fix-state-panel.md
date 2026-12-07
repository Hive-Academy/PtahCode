# dq-fix-state-panel: icon and compact density on `ptah-state-panel`

Scope: `libs/frontend/ui` only. This change closes the two gaps listed in
`reports/dq-fix-A.md` under "Deviations from the prototype", and supplies the empty-state
primitive that `visual-review.md` B3 calls for.

## Files

- MODIFIED `libs/frontend/ui/src/lib/foundation/state-panel.component.ts`
- MODIFIED `libs/frontend/ui/src/lib/foundation/state-panel.component.spec.ts`
- No index change. `foundation/index.ts` already has `export * from './state-panel.component'`,
  so the new `PtahStatePanelDensity` type is exported from `@ptah-extension/ui`.

## New inputs

| Input | Type | Default | Effect |
|---|---|---|---|
| `icon` | `LucideIconData \| null` (from `lucide-angular`, the type `[img]` takes) | `null` | Renders a decorative `<lucide-angular>` at `size-[var(--ptah-icon-lg)]` (20 px) with `text-base-content-muted`, `aria-hidden="true"` and `data-testid="state-panel-icon"`. It keeps lucide's default stroke (2), as the other icons in the app do. In default density it sits centred above the title. In compact density it sits beside the text, top-aligned with the first line. It is not rendered while `state='loading'` or in the `partial` alert. |
| `density` | `PtahStatePanelDensity` = `'default' \| 'compact'` | `'default'` | The naming matches `PtahButtonDensity` in `button.types.ts`. |

What compact density does on the non-partial `<section>`:
- It has no card: no `surface-1`, no radius, no `px-4 py-10`, no `min-h-32`, no `max-w-sm`/`mx-auto`.
- It is left-aligned (`text-left`, `flex items-start`), so the parent's padding sets the
  gutter. The rail's `.rail-panel` gives 12 px.
- The body uses the 14 px body role through the lib's type tokens:
  `text-[length:var(--ptah-text-body-size)] leading-[var(--ptah-text-body-leading)]
  font-[number:var(--ptah-text-body-weight)]`. The body sentence is muted.
- An optional title uses the group-title role tokens.
- The action sits below the text in a column, spaced by `gap-[var(--ptah-space-3)]`, as a
  `ptahButton variant="ghost"` (B3: "optional ghost ptahButton").
- The `data-density="compact"` attribute is set as a styling and test hook.
- Role and aria semantics are the same as default: `role="alert"` for error,
  `aria-busy="true"` plus an `sr-only` h2 for loading.
- `partial` ignores density. It stays the warning alert with projected content.

Token note: the brief referred to `--ptah-type-*` tokens. No token with that prefix exists. The
type-role tokens in `libs/frontend/ui/src/lib/tokens/ptah-tokens.css` are named
`--ptah-text-<role>-size/-leading/-weight`, and the change uses those.

## Rail usage example

```ts
import { PtahStatePanelComponent } from '@ptah-extension/ui';
import { Radio } from 'lucide-angular';
// imports: [PtahStatePanelComponent]
protected readonly liveEmptyIcon = Radio;
```

```html
<div class="rail-panel">
  <ptah-state-panel
    state="empty"
    density="compact"
    [icon]="liveEmptyIcon"
    body="Explore has no conversation yet. It appears here when the agent sends its first message."
    actionLabel="Show orchestrator"
    (action)="showOrchestrator()" />
</div>
```

To get the prototype's single sentence with no icon, leave out `[icon]` and `actionLabel`.

## Callers confirmed unchanged

When `icon` and `density` are omitted, the default branch renders the same markup as before:
the same `section` class string, child order and `h2`/`p`/`button` classes. A spec pins this.
None of these callers passes `icon` or `density`:

- apps/ptah-extension-webview/src/app/ui-gallery/gallery-components.component.ts
- libs/frontend/bots-ui/src/lib/bots-page.component.ts
- libs/frontend/chat/src/lib/components/molecules/setup-plugins/chat-empty-state.component.ts
- libs/frontend/chat/src/lib/settings/providers/providers-settings.component.ts
- libs/frontend/chat/src/lib/settings/settings.component.html
- libs/frontend/chat/src/lib/settings/shared/settings-section-state.component.ts
- libs/frontend/command-center/src/lib/components/command-center-page.component.html
- libs/frontend/command-center/src/lib/components/command-node-stats.component.ts
- libs/frontend/command-center/src/lib/components/command-rail-display.component.ts
- libs/frontend/command-center/src/lib/components/command-work-list.component.ts
- libs/frontend/cron-scheduler-ui/src/lib/components/cron-job-list.component.ts
- libs/frontend/dashboard/src/lib/components/plan-limits/plan-limits-panel.component.ts
- libs/frontend/dashboard/src/lib/components/usage-dashboard/usage-dashboard.component.html
- libs/frontend/git-ui/src/lib/spot-editor/spot-editor.component.ts
- libs/frontend/machines-ui/src/lib/components/add-machine-pane/machine-workspaces-step.component.ts.
  It projects content. As before, that content shows only in the `partial` branch.
- libs/frontend/memory-curator-ui/src/lib/components/memory-entry-list.component.ts
- libs/frontend/memory-curator-ui/src/lib/components/memory-indexed-code.component.ts
- libs/frontend/onboarding/src/lib/proposal/new-project-intake.page.ts
- libs/frontend/onboarding/src/lib/proposal/stack-skill-review.component.html
- libs/frontend/onboarding/src/lib/ready/connection-choice.component.ts
- libs/frontend/review-runs-ui/src/lib/components/review-runs-page.component.ts
- libs/frontend/review-runs-ui/src/lib/components/review-settings-drawer.component.html
- libs/frontend/review-runs-ui/src/lib/findings/review-findings-panel.component.ts
- libs/frontend/setup-wizard/src/lib/components/analysis-transcript.component.ts
- libs/frontend/tasks-ui/src/lib/components/detail/task-document-reader.component.ts
- libs/frontend/workspace-indexing/src/lib/workspace-indexing.component.html

## Specs added

- The default rendering is unchanged: exact section class list, no `data-density`, no icon,
  child order, and h2/p/button classes.
- The icon renders in both densities: SVG present, `aria-hidden="true"`, 20 px token class,
  muted.
- No icon renders while loading. `aria-busy` is kept.
- Compact has none of the card classes, and has `text-left` and the body-role token classes.
- Compact error keeps `role="alert"`, and its action sits below the text in the same column
  and emits.

## Decisions

- **Density naming.** Options were `density` and `size`. The change uses
  `density: 'default' | 'compact'` to match `PtahButtonDensity`
  (`libs/frontend/ui/src/lib/button/button.types.ts`). `size` on `ptah-section-header` and
  `ptahBadge` means scale, not layout. The choice is reversible.
- **Compact block padding.** Options were 0 and the 24 px that `visual-review.md` B3 lists. The
  change uses 0, following the brief ("no extra vertical padding"). The rail container sets the
  spacing. The choice is reversible: adopters can wrap the panel with
  `py-[var(--ptah-space-6)]` if review asks for it.
- **Icon placement.** In compact density the icon sits beside the text, because a rail sentence
  in a 520 px rail reads better with it inline. In default density it sits centred above the
  text, which matches the card layout. The choice is reversible.

## Checks (focused, all exit 0)

- `npx jest --config libs/frontend/ui/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/frontend/ui/src/lib/foundation/state-panel.component.spec.ts`
  gave 1 suite passed and 12 tests passed. 6 of those tests are new.
- `npx eslint` on both changed files: clean.
- `npx tsc --noEmit --project libs/frontend/ui/tsconfig.lib.json`: no errors.
- Not run, per the brief: `typecheck-templates` (ngc) and any `nx` or `npm run verify` target.
  `tsc` does not compile Angular templates, so the coordinator should run
  `npm run verify -- -t typecheck-templates -p ptah-extension-webview` once the rail adopts the
  inputs.
