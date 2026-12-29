# Batch 1 · PR mention trigger

Implemented contracts, GitHub access and review UI only. No write-set extension needed. The contracts barrel already exports the port, and the optional capability leaves existing fakes compatible.

## Files changed

- `libs/backend/review-contracts/src/lib/review-run.schema.ts`
- `libs/backend/review-contracts/src/lib/review-config.schema.ts`
- `libs/backend/review-contracts/src/lib/github-review.port.ts`
- `libs/backend/review-contracts/src/lib/review-contracts.spec.ts`
- `libs/backend/review-github/src/lib/github-review.adapter.ts`
- `libs/backend/review-github/src/lib/github-review.adapter.spec.ts`
- `libs/frontend/review-runs-ui/src/lib/components/review-trigger-label.ts`
- `libs/frontend/review-runs-ui/src/lib/components/review-runs-list.component.ts`
- `libs/frontend/review-runs-ui/src/lib/components/detail/review-run-header.component.ts`
- `libs/frontend/review-runs-ui/src/lib/components/review-settings-drawer.component.ts`
- `libs/frontend/review-runs-ui/src/lib/components/review-settings-drawer.component.html`
- `libs/frontend/review-runs-ui/src/lib/components/review-settings-drawer.component.spec.ts`
- `libs/frontend/review-runs-ui/src/lib/components/review-runs-list.component.spec.ts`
- `libs/frontend/review-runs-ui/src/lib/components/review-run-detail.component.spec.ts`
- `.ptah/specs/TASK_2026_2531_ca19/batch-1-report.md`

## Integration contract

`ReviewRun['trigger']` accepts `'poll' | 'manual' | 'mention'`. `OperatorSettings.mentionReviewsEnabled?: boolean` is opt-in. Check for literal true.

```ts
export interface GitHubMentionComment {
  id: number;
  body: string;
  authorLogin: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface IGitHubMentionPort {
  getBotLogin(signal: AbortSignal): Promise<string>;
  listIssueCommentsSince(
    repo: RepoIdentity,
    number: number,
    since: string,
    page: number,
    signal: AbortSignal,
  ): Promise<GitHubPage<GitHubMentionComment>>;
  /** A definitive decision only. Unresolved lookups reject with a typed error. */
  getCollaboratorPermission(
    repo: RepoIdentity,
    login: string,
    signal: AbortSignal,
  ): Promise<'allowed' | 'denied'>;
  addEyesReaction(repo: RepoIdentity, commentId: number, signal: AbortSignal): Promise<void>;
}

export interface IGitHubReviewPort {
  readonly mentions?: IGitHubMentionPort;
  // Existing review operations remain unchanged.
}
```

Use `GithubReviewAdapter.mentions` through the optional port. Resolve the login once per scan. Supply a UTC ISO timestamp for since and start at page 1. Follow nextPage until null. The scanner must compare createdAt against the activation floor because GitHub filters by update time. Ignore null authors and keep bodies transient.

Only write, maintain and admin return allowed. Other nonblank strings and a validated login's permission 404 return denied. Unresolved requests reject with GitHubReviewError. Distinguish permission (bot 403) from rate-limit (including rate-limited 403 and 429, with retryAt). Reaction POST accepts 200 and 201 and makes one transport attempt.

The list, accessible name and header share REVIEW_TRIGGER_LABEL. The drawer uses one global checkbox immediately after the repository editor because the polling checkboxes repeat inside that child component.

## Focused checks

Final results from the worktree root, one command at a time. All 149 tests passed across five suites. All three library type checks passed.

- 21 passed, 0 failed — `npx jest --config libs/backend/review-contracts/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/review-contracts/src/lib/review-contracts.spec.ts`
- 69 passed, 0 failed — `npx jest --config libs/backend/review-github/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/review-github/src/lib/github-review.adapter.spec.ts`
- 59 passed, 0 failed — `npx jest --config libs/frontend/review-runs-ui/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/frontend/review-runs-ui/src/lib/components/review-settings-drawer.component.spec.ts libs/frontend/review-runs-ui/src/lib/components/review-runs-list.component.spec.ts libs/frontend/review-runs-ui/src/lib/components/review-run-detail.component.spec.ts`
- Passed, 0 errors — `npx tsc --noEmit --project libs/backend/review-contracts/tsconfig.lib.json`
- Passed, 0 errors — `npx tsc --noEmit --project libs/backend/review-github/tsconfig.lib.json`
- Passed, 0 errors — `npx tsc --noEmit --project libs/frontend/review-runs-ui/tsconfig.lib.json`
- Passed, 0 errors and 52 warnings — `npx eslint libs/backend/review-contracts/src/lib/review-run.schema.ts libs/backend/review-contracts/src/lib/review-config.schema.ts libs/backend/review-contracts/src/lib/github-review.port.ts libs/backend/review-contracts/src/lib/review-contracts.spec.ts libs/backend/review-github/src/lib/github-review.adapter.ts libs/backend/review-github/src/lib/github-review.adapter.spec.ts libs/frontend/review-runs-ui/src/lib/components/review-trigger-label.ts libs/frontend/review-runs-ui/src/lib/components/review-runs-list.component.ts libs/frontend/review-runs-ui/src/lib/components/detail/review-run-header.component.ts libs/frontend/review-runs-ui/src/lib/components/review-settings-drawer.component.ts libs/frontend/review-runs-ui/src/lib/components/review-settings-drawer.component.html libs/frontend/review-runs-ui/src/lib/components/review-settings-drawer.component.spec.ts libs/frontend/review-runs-ui/src/lib/components/review-runs-list.component.spec.ts libs/frontend/review-runs-ui/src/lib/components/review-run-detail.component.spec.ts`

The initial drawer run exposed a switch selector collision. Using the polling checkbox directive fixed both failures. The first GitHub test compilation required an explicit type for the header cases. Both suites passed on rerun.

## Open risks and handoff

- ESLint reported accessibility modifier warnings and skipped graph-dependent checks because no cached ProjectGraph was available. Backend Jest warned about loading TypeScript config as an ES module but completed successfully.
- GitHub tests use mocked HTTP. The coordinator owns rendered Electron and keyboard verification.
- Scheduled scanning, activation floors, persistence and queue handling remain in batches 2 and 3. The checkbox alone does not start scanning.
