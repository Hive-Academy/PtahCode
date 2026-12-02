# Choose skills visual fixes

Reviewed the original Electron captures for D1–D6 and the approved `prototype/screenshots/wide-dark.png`. Source references below are relative to `libs/frontend/onboarding/src/lib/proposal/`.

| Defect | Change and source evidence |
| --- | --- |
| D1 · Reason column collapse | The nested grid uses fixed table layout. With Reason visible, Skill gets 30%, Source gets 16%, and Select, Installs, Outcome and Registry page get fixed widths. Reason takes the remaining space and wraps its prose. At the captured wide size this gives Reason roughly 350 px, with Skill and its checkbox together taking about a third of the table. See `skill-candidate-table.component.html:8` and `skill-candidate-table.component.ts:78`. |
| D2 · Main table overflow at 400 px | The expander column is 40 px with zero inline padding and a centered 32 px button. The 352 px judged layout allocates about 120 px to Stack item, 40 px to Details and the remainder to Skill. The inline Verdict column uses zero width at this breakpoint. The narrow unjudged Coverage column also shrinks. See `stack-skill-table.component.ts:146`, `stack-skill-table.component.ts:204` and `stack-skill-table.component.html:237`. |
| D3 · Narrow candidate overflow and clipped names | The primitive hides optional candidate columns below 640 px and the template puts their values into the Skill cell. Select, Outcome and Registry page use 168 px combined, leaving the remaining width to Skill. Candidate names and metadata can wrap, and the main table wraps long stack item and skill names at narrow widths. See `skill-candidate-table.component.html:7`, `skill-candidate-table.component.html:29`, `skill-candidate-table.component.ts:109`, `stack-skill-table.component.html:118` and `stack-skill-table.component.ts:211`. |
| D4 · Draft label hidden by the header | Removed the stack table's height cap, overflow, scrollbar gutter and inner scroll padding per decision 18. The header can follow page scroll when the shared wrapper has visible overflow. It stays in normal flow for the primitive's horizontal overflow fallback and while an inline draft is mounted, so it cannot cover the draft heading, label or Preview button. See `stack-skill-table.component.ts:96`. |
| D5 · Small draft editor in nested scroll areas | The native textarea now shows ten rows, approximately 12.5 rem of text at the current line height. The uncapped table keeps the draft and its actions in page flow. Removed the separate 16 rem cap in the Other candidates disclosure so its rows also follow page scroll. See `skill-draft-preview.component.ts:92`, `stack-skill-review.component.css:103` and `stack-skill-review.component.html:277`. |
| D6a · Clipped expander focus ring | Page scroll removes the stack scrollport's clipping edge. The centered 32 px expander leaves 4 px on either side inside its 40 px column, enough for the 2 px outline and 2 px offset. See `stack-skill-table.component.ts:146`. |
| D6b · Expander tooltip lingers after Escape | The review used the shared icon button's custom tooltip, which could reopen when Escape restored keyboard focus. The stack expander now uses the standard ghost button with the same accessible name, `aria-expanded`, `aria-controls` and controlled click emission. It has no tooltip overlay to reopen. Existing controlled-close and Escape tests exercise the replacement button. See `stack-skill-table.component.html:237` and `stack-skill-table.component.spec.ts:171`. |

## Decisions

- Retained page-sticky headers in normal column mode and returned the header to flow inside an overflow wrapper or while an inline draft is open. This preserves the approved sticky behavior where the table wrapper allows it and avoids covering the focused draft. The choice lives in one scoped CSS rule.
- Used an accessible-name-only stack expander after finding that the shared icon button couples its label to the custom tooltip. Retaining that overlay would require a separate dismissal and focus-restoration mechanism in onboarding or a shared primitive API change. The local button change is reversible and leaves the shared component available to its other consumers.

## Verification

```sh
npx jest --config libs/frontend/onboarding/jest.config.ts --runInBand --coverage=false --runTestsByPath \
  libs/frontend/onboarding/src/lib/proposal/skill-candidate-table.component.spec.ts \
  libs/frontend/onboarding/src/lib/proposal/stack-skill-table.component.spec.ts \
  libs/frontend/onboarding/src/lib/proposal/stack-skill-review.component.spec.ts \
  libs/frontend/onboarding/src/lib/proposal/skill-draft-preview.component.spec.ts
```

Pass, exit 0. Tail `Test Suites: 4 passed, 4 total` and `Tests: 43 passed, 43 total`.

```sh
npx ngc --noEmit --project libs/frontend/onboarding/tsconfig.lib.json
```

Pass, exit 0. The last warning was NG8113 at `team-builder-start.page.ts:72` for an unused `PtahCheckboxDirective` import. NG8107 and NG8113 warnings were confined to files outside this edit.

```sh
npx eslint \
  libs/frontend/onboarding/src/lib/proposal/skill-candidate-table.component.html \
  libs/frontend/onboarding/src/lib/proposal/skill-candidate-table.component.ts \
  libs/frontend/onboarding/src/lib/proposal/stack-skill-table.component.ts \
  libs/frontend/onboarding/src/lib/proposal/stack-skill-table.component.html \
  libs/frontend/onboarding/src/lib/proposal/stack-skill-table.component.spec.ts \
  libs/frontend/onboarding/src/lib/proposal/skill-draft-preview.component.ts \
  libs/frontend/onboarding/src/lib/proposal/stack-skill-review.component.css \
  libs/frontend/onboarding/src/lib/proposal/stack-skill-review.component.html
```

Pass, exit 0. Tail `1 problem (0 errors, 1 warning)`. ESLint has no matching configuration for `stack-skill-review.component.css`.

Ptah diagnostics reported zero issues in the requested TypeScript files and 12 in other files, including test typing errors and BigInt target errors. The D4, D5 and D6a layout effects were checked against the source and original screenshots. Updated geometry and appearance are pending the coordinator's Electron capture.

