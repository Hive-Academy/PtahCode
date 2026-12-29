# Context: Avoid full review runs for head changes without new reviewable code (TASK_2026_2666_2c17)

GitHub issue: #1708. Created by the issue and task sync (goal G7) on 2026-12-29.

## Problem

Heads change often without new reviewable code (merge commits from the base branch, task-spec commits). Each change starts a full run, so runs are superseded, wasted or queued.

## Where in the code

- libs/backend/review-core/src/ (no settle window, reuse or per-PR attempt cap today)

## Acceptance

1. A review starts only after the head is stable for a configurable settle window.
2. When a new head differs from the last reviewed head only by a merge from the base or by excluded paths, the previous result is carried forward and the status says so.
3. An in-flight attempt is cancelled as soon as a newer head is seen.
4. Specs cover the settle window, the carry-forward rule and the cancel.

## Priority

P2, high value.
