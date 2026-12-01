# Decisions — TASK_2026_2375_c649

| # | Decision | Evidence | Source |
|---|----------|----------|--------|
| 1 | Type BUGFIX, depth Partial | Four known bugs with code pointers; no new surface | pre-flight rules |
| 2 | Scope = #1586, #1587, #1588 + CDK overlay glass regression; other open issues stay separate | User asked "specially the last 3"; #1577/#1580 are backend offline-parent races in another area | evidence |
| 3 | Lanes `enabled`, approval `lane-review` | No stored preference; codex has confirmed room | Gate 0.1 default |
| 4 | Drawer full-width suspected cause: CDK `Dialog` default config sets inline `max-width: 80vw` (and width) on the pane; inline style beats the `max-w-*` panel classes, while the panel has `w-full` | `native-drawer.component.ts:159-167` passes no `maxWidth`/`width`; CDK DialogConfig default `maxWidth: '80vw'` | code read, to be confirmed by B1 |
| 5 | Glass modal suspected cause: glass scrim and stacking rules select DaisyUI `.modal[open]` / `.modal-open` wrappers that the CDK dialog no longer renders; CDK backdrop gets no glass scrim | `styles.css:3278-3312` | code read, to be confirmed by B1 |
| 7 | #1587: keep tier mapping OFF for `kimi-cli`; fix the Claude-specific note and the drawer subtitle/credential text only; file a follow-up for real Kimi tier mapping | `kimi-acp-profile.ts:17-20` has no `sessionConfig` (Ptah cannot set Kimi's model); `cli-matrix-rows.ts:211`; a mapping UI would be a no-op | evidence (diverges from issue's expected; reported to user) |
| 8 | #1586: stored `kimi-code` is the retired id (registry drops it on purpose); message must name the replacement `kimi-cli`; provider-session connections stay unsupported for Curator/Setup but show as disabled options with a reason | `provider-session-provider-entries.ts:51-73`; backend refuses provider-session for background jobs (handoff notes) | evidence |
| 9 | B2 successor split into S1 (#1586) and S2 (#1587+#1588), file-disjoint; successors run only focused jest/eslint, orchestrator runs `npm run verify` inner loop after | budget handoff of first subagent; avoid concurrent checks on `chat` | orchestrator |
| 10 | Decision #4 corrected: CDK sets no inline 80vw; cause is CDK `.cdk-overlay-pane { max-width: 100% }` competing with the Tailwind `max-w-*` class on the same pane. Width classes moved to the visible panel; pane full-width + click-through | batch-1-overlay-report.md (CDK source refs) | Codex lane, reviewed by Claude (REVISE -> fixed) |
| 11 | B1 review (Claude, cross-family): Serious toast selector defect + Minor pane height -> fixed in round 1 (batch-1-fix-round-report.md); fix read by orchestrator, final PR review covers it | code-logic-review-batch-1.md | review |
| 12 | #1587 implemented in the parent (subagent lineage hit budget twice): `cliLoginName`/`nativeModelsNote` in connection-kind.ts, used by drawer subtitle/credential, Models tab note, wizard note; 52 focused tests pass | handoff toolu_01SqEmZUwQ1WAhqrC4ZnDDAn | parent completion |
| 13 | #1588 moved to a Codex lane (agent 530643ab) — bug source not yet located by subagents | handoff notes | orchestrator |
| 6 | No visual Electron run without user consent (CLAUDE.md forbids `serve`/`dev` unless asked); verify with unit tests + CSS review, offer a visual review to the user | CLAUDE.md | project rule |
