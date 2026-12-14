# TASK_2026_2438_f56a Context

## Overview

Harden worktree provenance and task-root admission edge cases.

## Related Finding

This follow-up task comes from review findings in [TASK_2026_2420_ca52](../TASK_2026_2420_ca52/).

## Issues

The review identified several edge cases:
- Spec for pinned inspector surviving 65 lookups
- Seed provenance for startup folders
- Prune owners map
- Align admission with resolveGuardedTaskFile when no visibility service

## Scope

Hardening worktree provenance tracking and task-root admission logic to handle edge cases identified in the review.
