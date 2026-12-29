# Context: Deny git write commands to unattended lanes even with a broad allowlist entry (TASK_2026_2663_ad29)

GitHub issue: #1768. Created by the issue and task sync (goal G7) on 2026-12-29.

## Problem

`claudeLaneBashAllowlist` strips only entries that start with `git add`, `git commit` or `git push`. A broad user entry such as bare `git` still authorizes those subcommands for an ownerless Claude `auto-edit` lane. The issue also lists three follow-ups of #1765: no unattended policy for ownerless Ptah CLI `auto-edit` lanes, the skipped raise to yolo for Codex when its network is `deny`, and no live run of the unattended path.

## Where in the code

- libs/backend/cli-agent-runtime/src/lib/cli-agents/cli-adapters/claude-cli.adapter.ts:74 (allowlist filter)

## Acceptance

1. A lane with a bare `git` (or `git:*`) allowlist entry cannot run `git add`, `git commit` or `git push`; the check uses the parsed subcommand, not the entry prefix.
2. Specs cover bare `git`, wildcard and chained commands (`git status && git push`).
3. Ownerless Ptah CLI `auto-edit` lanes get the same unattended policy as Claude lanes, or the task records why not.
4. The Codex network-deny case under a yolo parent has a recorded decision.
5. One live Electron run covers the unattended path.

## Priority

P1, highest. Lanes must never commit or push.
