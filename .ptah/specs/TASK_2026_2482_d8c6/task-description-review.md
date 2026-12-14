# Gate 1 — APPROVED

**Round 2 recheck (final)** — Owner evidence now controls sparse routing and the architecture handoff freezes the card contract. Only minor wording remains.

Lane-introduced constraints: none — in-process authors

## Findings since round 1

1. **Closed, former finding 1.** T:105–128,300–304,375–393 and P:18,21 distinguish genuine no-source owners from API connections, legacy spend and local usage before promotion. A requests-only owner retains 185 as primary with empty cells (provider-limit-card.view-model.spec.ts:182–199). The missing-key evidence now requires an existing owner. Optional actions and the no-source hit survive.
2. **Closed, former finding 5.** T:12–13,242–246,266–286,336–340,375–401 and P:18,24 agree on a frozen VM, presentation-only routing, correct builder locations and coverage of materially changed components. Earlier findings 2–4 remain closed on substance. T:169–172 leaves only the wholly unreadable summary policy to architecture. Real windows in mixed pools must count.
3. **Minor, follow-up only.** P:15 still groups Claude Official with the erroneous labels. C:1408 agrees with claude-plan-usage.reader.ts:359. Only Kimi is wrong at C:1336. T:175–184 already states the right rule. Read T:197–204 as referring to rail width. A wide application can contain the narrow inspector.

## Parity delta

P:10–25,27–33 proposes zero removals. P:11,18,23 defer card composition, sparse presentation and density implementation only. All card fields, provider classes, extra tiles, selection, stale evidence, actions and details remain required. Gate 1 has no Blocking or Serious finding. The separate Gate 1.7 design still risks suppressing real usage and changing a shared contract. This approval does not authorize either delta.

## Round 2 requirement trace

T = task-description.md, P = parity-inventory.md, D = design-spec.md. B and C refer to the supplied HTML variations. I checked all three current documents, both rationales (B:67, C:1119–1128), all four main-checkout theme images and the source below. The right column identifies the proposed implementation. Findings take precedence over coverage references.

| T acceptance criteria | Request or existing behavior | D coverage |
| --- | --- | --- |
| 1.1–2 | context.md:4–6, B:67,78–90, limits-view.ts:414–471,777–855 give one figure per measured ring, exceptions and named pools | §§0–2.2, 6.1 |
| 1.3–5 | B:67, C:1126–1128, provider-limit-card.view-model.ts:378–397,430–478,499–569,620–645,722–735 and plan-limits-panel.component.ts:170–202,284–288 distinguish promoted, unavailable, zero, bare and compact owners. plan-limits-panel.component.spec.ts:312–328 protects hit and notice | §§2.3–2.5 |
| 1.6–7 | provider-limit-card.view-model.ts:648–669 and plan-limit-card.component.ts:161–176 preserve last-known evidence and selection | §§0.1, 2.6–2.7 |
| 1.8–10 | context.md:19–24, B:67, plan-limits-panel.component.ts:67–72,105–130,157–167 and plan-limit-card.component.ts:130–135,204 support independent stretched rows, wrapping and unchanged loading/error/empty states | §§1, 2.1–2.2, 3.1. Host state branches stay outside the card change |
| 2.1–3 | C:1120–1122,1203–1233,1576,1628, limit-primary.ts:75–124,158–208 and limits-view.spec.ts:892–925 give active-pool priority, formatted fallback and a closed disclosure including the headline | §§2.8, 6.2 |
| 2.4–5 | context.md:16–19, C:1123,1224–1229,1336,1408 and shared evidence below govern trust, freshness and thresholds | §§0, 2.8, 6 |
| 2.6–8 | C:1124,1153,1220,1293 and context.md:18–19 require the exhausted edge, visible words, adjacent data and no clipping | §§2.2, 2.8, 5–6 |
| 2.9–11 | C:1126–1127,1469–1487 and provider-limit-card-vm.ts:165–187,219–238 cover slim sparse rows and previous readings. Rail selected is currently false | §§2.7–2.8 |
| 3.1–5 | context.md:22–24, B:67, C:1124–1127 and plan-limit-row.component.ts:157–168 support non-color cues, AA, tokens, wrapping and native keyboard disclosure with expanded state | §§0.1, 2, 5–6 |
| 3.6–8 | context.md:25–26, plan-limit-card.types.ts:51–90, plan-limits-panel.component.ts:256–264, plan-limit-row.component.ts:124–139,157–165,202–219 and P:22 preserve contracts, membership, order and window information | §§1–2, 4, 6 |
| 4.1–3 | context.md:27, limits-view.spec.ts:675–1017, plan-limits-panel.component.spec.ts:312–328 and provider-limit-card-vm.spec.ts:80–105,132–136 support direct selector/wrapper, changed component and host regressions | §5.1, D:843–853 |
| 5.1–3 | context.md:28–30 and CLAUDE.md:72–79 require isolated Electron before/after evidence at 1440/360, both themes, all five states and curated PR images | §5.1, D:855–864 |

**Shared evidence.** evidence-precedence.ts:11 and evidence-precedence.spec.ts:159 set and check 90. Private toneForPercent at limits-view.ts:269–273 maps undefined to neutral, 71 to ok, 90–99 to warn and 100+ to err. Consume the resolved row tone at :434–456 to retain exceptions. limit-badges.ts:45–81,125–127 maps provider-api to Official and provider-unofficial to Unofficial, also retaining estimated, live and error sources. Checked codex-plan-usage.reader.ts:227, kimi-cli-usage.source.ts:246, claude-plan-usage.reader.ts:359 and antigravity-usage.parser.ts:89 respectively. Both adapters use actual evidence (provider-limit-card.view-model.ts:528–543, provider-limit-card-vm.ts:197–208,229–236).

C:1133–1153 belongs to the standalone desktop table. Analytics mounts B in plan-limits-panel.component.ts:157–167. The rail mounts a dense card and separate extra tiles in provider-lane-limit-tile.component.ts:24–45,81–89. inspector-dock-width.ts:7–25,40–48 bounds the dock to 300–560px even in a 1440px app window. The wide C failure is structurally excluded. Narrow clipping remains in scope.

Document review only. No build, test, lint or application capture ran.

## Round 1 archive

### Gate 1 — REVISE

**Round 1 recheck** — The criteria now protect the readings and settle the total window count. The inventory and architecture handoff still authorize incompatible ways to identify no-source owners.

Lane-introduced constraints: none — in-process authors

T = task-description.md, P = parity-inventory.md, D = design-spec.md. B and C denote the two supplied mockups. The archive retains the original findings and original line numbers. This section supersedes their dispositions. I reread T:1–379, P:1–33 and D:1–800 and checked the mockup rationales, all four main-checkout images and the source cited below. Document review only.

## Round 0 findings rechecked

1. **PARTIALLY RESOLVED** — T:104–127 now distinguishes promoted local usage, spend, unavailable, zero, no-source hits and compact actions. The Grok case is real (plan-limits-panel.component.spec.ts:311–328). The compact list needs an owner and forwards an optional action (plan-limits-panel.component.ts:184–197,284–288 and provider-limit-card.view-model.ts:722–735). Remove P:18’s proposed empty-cells/no-spend test and T:335–337’s “implicit” signal. The adapter removes the promoted cell, returns empty cells for unavailable and zero spend, and creates a placeholder even without a cell (provider-limit-card.view-model.ts:378–397,430–450,499–525). Use the existing owner evidence at :545–569,620–645, including API connection and legacy spend, before promotion. T:299 should say missing key on an existing owner without readings. Absence of an owner cannot exercise the chip.
2. **RESOLVED** — T:93–100,154–160,184–193,249–254 and P:22 protect measured and exceptional states and equivalent access to per-window information. Verified limits-view.ts:269–273,434–471,506–530, limit-primary.ts:158–191 and plan-limit-row.component.ts:124–139,157–165,202–219. The 60% reached example at limits-view.spec.ts:892–916 is particularly important. The design still has to implement this.
3. **RESOLVED** — T:161–173,204–214,341–360 requires all real windows including the headline, default collapse and visible adjacent labels. C:1203–1233,1576,1628 supports the count. T:154–160 continues to govern a single readable window. Architecture may decide how to represent wholly unreadable groups. Distinguish generated placeholders from real unreadable rows (limits-view.ts:621–644,680–704).
4. **RESOLVED** — T:133–142,174–203,361–366 now specifies independent grid tracks, inner wrapping, source-based trust and the dock width. C:1336 is wrong about Kimi and C:1408 already agrees with Claude’s reader. P:15 should drop the residual suggestion that Claude Official is wrong. Read T:199 as referring to the width of the rail itself. A 1440px app viewport can contain a narrow rail. C:1133–1153’s desktop table is structurally excluded by the two hosts.
5. **PARTIALLY RESOLVED** — P:16–17,23,25,29–33 now matches the two adapters, selected-first order, density, model type and three flags. Confirmed provider-limit-card-vm.ts:210–236, plan-limits-panel.component.ts:256–264, plan-limit-row.component.ts:226 and stats-limit-view-model.types.ts:320–335. T:58–60,258–284 cites context.md:27 and regressions. Keep “materially changed” explicit in AC 4.1 as well. T:34–36,70–75,241–245 freezes the VM but T:335–337,376–378 and P:18 still permit adding a discriminator to it. Close that option and defer only presentation routing. T:12 and P:24 should cite :561–569 for isUsageOnlyOwner, outside :616–735.

## Current requirement trace

| T criteria | Basis |
|---|---|
| 1.1–1.2 | User B, B:67,78–90, P:12–13,20. Measured centers, reset and named groups. |
| 1.3–1.5 | B:67, C:1126–1128, P:18–21 and finding 1. Preserve local evidence, no billing lookup and actual actions. |
| 1.6–1.7 | P:16–17, provider-limit-card.view-model.ts:648–669 and plan-limit-card.component.ts:161–164. |
| 1.8–1.10 | User defect 5, context.md:19–24, B:67 and plan-limits-panel.component.ts:67–72,104–135,157–168. |
| 2.1–2.3 | User C, C:1120–1122,1203–1233 and limit-primary.ts:75–115,158–208. |
| 2.4–2.5 | User defects 1–2, context.md:16–18, P:13–15. Reconfirmed all four reader lines and threshold in shared evidence below. |
| 2.6–2.8 | C:1124,1220,1293, user defects 3–4 and inspector-dock-width.ts:7–25. |
| 2.9–2.11 | C:1126–1127,1469–1487, P:16–18,25 and provider-limit-card-vm.ts:225,233–236. Selection is conditional. |
| 3.1–3.5 | context.md:22–24, B:67 and C:1123–1129. Non-color cues, AA, tokens, wrapping and keyboard operation. |
| 3.6–3.8 | context.md:25–26, P:10,22–25 and findings 2 and 5. |
| 4.1–4.3 | context.md:27, P:10–25 test column and limits-view.spec.ts:675–1017. |
| 5.1–5.3 | context.md:28–30 and CLAUDE.md:79–87. Later isolated Electron before/after, both themes, 1440/360, five states, curated PR comment. |

## Current parity delta

P:27–33 proposes zero removals. P:11,18,23 defer anatomy, usage styling and density routing. These are presentation decisions provided the VM and all data survive. D restores promoted values and sibling tracks. D:59–66,343–354,587–615,687–693 still risks losing independent row state, reset and P:22 detail. No such loss is approved.

---

## Round 0 archive

### Gate 1 — REVISE

The surface choices and real data sources are sound, but the criteria can hide readings and miscount disclosed windows.

Lane-introduced constraints: none — in-process authors

I checked branch `feat/plan-limits-ring-gauge-redesign`. References below use unique source basenames. T, D and P denote task-description.md, design-spec.md and parity-inventory.md in this folder. B and C denote the supplied variation HTML files. The rationales are at B:67 and C:1119–1129. I inspected both images for each variation in the main checkout’s .ptah/tmp/design-shots. This was a read-only document review apart from the two reports. No build, tests or lint ran.

## Shared evidence

- **Tone** — evidence-precedence.ts:11 and evidence-precedence.spec.ts:159 set and assert 90. limits-view.ts:269–273 gives neutral for undefined, err at ≥100, warn at ≥90 and ok otherwise. At 71 a current ordinary reading is ok. Lines 435–471 give provider exhaustion and unknown state precedence and only fall back to that function. Keep row.tone, including neutral. No independent cutoff.
- **Trust** — quota/readers/codex-plan-usage.reader.ts:227, kimi-cli-usage.source.ts:246 and claude-plan-usage.reader.ts:359 set provider-api. antigravity-usage.parser.ts:89 sets provider-unofficial. limits-view.ts:202–219 counts usedSource. provider-limit-card.view-model.ts:528–543,701 and provider-limit-card-vm.ts:198,229 use the source. limit-badges.ts:45–81,125–127 maps those to Official and Unofficial and also supports estimated, stream-event and error-derived. Claude Official is correct for API evidence.
- **Selection** — limit-primary.ts:75–115,158–208 prefers an active pool’s measured candidate, then measured candidates across pools, then exhaustion fallbacks. A reached window with an absent or contradictory measure can headline as “— · At limit”. limits-view.spec.ts:675–1017 covers this, including :892–925. Preserve pool identity and owner hits separately from the selected figure.
- **Widths** — C:1133–1153 puts “Active” in the desktop Analytics summary. C:316,876 and :1576,1628 show a separate narrow rail. plan-limits-panel.component.ts:67–72,157–168 hosts B. inspector-limits-lanes.component.ts:23 and provider-lane-limit-tile.component.ts:26–27 host C as dense cards. inspector-dock-width.ts:7–25,38–48 bounds the dock at 300–560px with responsive defaults. A 1440px page does not create a 1440px C table. That defect is structurally avoided. Keep all real rail content readable at supported widths including the requested 360px capture.

## Requirement trace

| T acceptance criteria | Source and disposition |
|---|---|
| 1.1, 1.2 | User B, B:67,74–100 and P:20. One centered value and reset per measured window, named pools alongside. Qualify unavailable values below. |
| 1.3, 1.4 | B:67 and the quiet API/Grok tiles in both B images, C:1469–1487, P:18–19. Keep spend, calm no-source text and no endpoint. Incomplete predicates below. |
| 1.5 | C:1128 and P:21. Preserve compact actions according to the snapshot. |
| 1.6, 1.7 | B:101–106, P:16–17, provider-limit-card.view-model.ts:648–669 and plan-limit-card.component.ts:162–164. Preserve stale state and visible selection. |
| 1.8, 1.9, 1.10 | User defect 5, B:67, context.md:19–24. plan-limits-panel.component.ts:67–72,105–135 and its spec:330–361 support grid stretch and existing loading, retry, refresh and empty states. |
| 2.1–2.3 | User C, C:1120–1122,1203–1233,1576,1628 and P:12,20,24. Default collapse is a presentation choice supported by the collapsed examples. Count differs below. |
| 2.4, 2.5 | User defects 2 and 1, context.md:16–19, C:1123 and shared evidence above. |
| 2.6–2.8 | C:1124, user defects 3 and 4, context.md:18–19. Keep edge, icon, literal status, adjacency and no clipping. |
| 2.9–2.11 | C:1126–1127,1469–1487 and P:16–18,24. Sparse usage/no-source rows supported. Single-window rule needs justification. Existing rail sets selected false at provider-limit-card-vm.ts:225, so 2.11 is conditional. |
| 3.1–3.5 | context.md:22–24, B:67, C:1124–1129. Non-color signals, AA, existing tokens, wrapping and keyboard/expanded state. |
| 3.6, 3.7 | context.md:25–26,32–35 and P:10,23–24. Preserve contracts, IDs, order, providers and PR boundary. |
| 4.1–4.3 | context.md:27, P:10–15,23–24 and limits-view.spec.ts:675–1017. Direct selection and new component Jest tests are requested. Preserving equivalent host/adapter tests follows parity. |
| 5.1–5.3 | context.md:28–30 and CLAUDE.md:79–87. Later isolated Electron captures at 1440/360 in both themes, all five states, curated before/after PR comment. |

## Findings

1. **Preserve every owner state.** T:95–107,262–270 and P:18 treat empty cells as evidence of no source. provider-limit-card.view-model.ts:378–397 promotes the first cell out of the list. Lines 430–450 return empty cells for unavailable and zero API spend, and :457–474 promote today’s spend. Require those API cases and local-only metrics explicitly. Keep no-source owners distinct using actual evidence. A no-source owner can still carry a live hit and notice (plan-limits-panel.component.spec.ts:311–328). T:102–104 and P:21 also conflate no owner with an existing owner without readings. plan-limits-panel.component.ts:284–288 and provider-limit-card.view-model.ts:722–735 need an owner and forward an optional action. Require Add key for a missing-key action, retain retry or no action where supplied.
2. **Qualify percentage rules and preserve detail.** T:89–91,129–132,144–148 require figures and ok unconditionally. Apply numeric rules to measured, non-overridden usage. Preserve neutral, reset-passed, no-reading and provider exhaustion semantics in the shared evidence, including a measured 60% with a confirmed hit. Require equivalent access to row details, history, pace and estimate/age cues (plan-limit-row.component.ts:124–139,157–165,202–219), missing from P:20. Do not let a ring-only replacement silently lose these.
3. **Resolve the disclosure contract.** T:133–137 counts only remaining windows. C:1203–1233 counts two including the headline and C:1576,1628 uses totals in the rail. Use the reference total and define treatment of unreadable groups (limits-view.ts:151–166), or document an approved deviation. T:159–161 extends C:1126’s slim treatment to one measured window without evidence. Preserve label, bar, status and reset even when wrapping is necessary. T:156–158 must require visible adjacent status for applicable rows, since “when a row shows” allows omission.
4. **Clear contradictory instructions.** T:138–143 calls Claude Official both correct and incorrect. Keep the data-driven mapping above. T:151–155 should refer to the actual rail inside a wide viewport. T:110–115 should specify wrapping rings inside the card as available width runs out and letting the grid track grow to the tallest card, independent of sibling height. B:67 supports this.
5. **Repair evidence citations and coverage scope.** P:28 says two flags but P:11,18,22 contains three. P:24’s ProviderLaneLimitModel is at stats-limit-view-model.types.ts:320–335, not :215–231. P:22’s row density is at plan-limit-row.component.ts:226. P:16 overgeneralizes the dashboard rewrite. Rail uses notice/status and “Previous reading” at provider-limit-card-vm.ts:210–236. P:17’s selected records precede the byRank sort at plan-limits-panel.component.ts:256–264. T:56–58,197–205 should align changed-component coverage with the actual AC and cite context.md:27 plus P’s existing regression tests. T:34 and :68–71 should consistently distinguish unchanged contracts from optional presentation inputs.

## Parity delta

P:10–24,26–28 proposes zero removals. The three flags cover anatomy, usage presentation and density routing. Each can be resolved in architecture without loss. D:60,109–133,154–159,257–261 would suppress promoted metrics and row detail, stack groups and repeat a single-window row. Only eliminating redundant window figures is justified by B:67. The other changes lack approval. Preserve the dense empty exception and non-window tiles at provider-lane-limit-tile.component.ts:26–27,85–89.

WROTE: /home/abdo/projects/PtahCode/.claude-worktrees/feat-plan-limits-ring-gauge-redesign-7c75e9ef5efb/.ptah/specs/TASK_2026_2482_d8c6/task-description-review.md
