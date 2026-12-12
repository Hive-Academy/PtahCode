# TASK_2026_2442_0ff3 — Align task-root admission with resolveGuardedTaskFile without visibility

Follow-up of the task-sources program (TASK_2026_2412_64ac), Phase 0. Source: finding F-3
(Minor) in `.ptah/specs/TASK_2026_2420_ca52/code-logic-review-r3.md`.

## Evidence (verified on main at 9dd5f545e1)

- `libs/backend/rpc-handlers/src/lib/handlers/task-root-admission.ts:70-71`: when the
  visibility port is absent or has no `verifyTaskRootRegistration`, admission uses the
  fallback `'ordinary'`. A root inside an open folder is then admitted with `scope: 'open'`
  (`:73`, `:84`).
- `libs/backend/rpc-handlers/src/lib/handlers/file-link-root-policy.ts:295-296`:
  `resolveGuardedTaskFile` rejects the same case with `root-not-open` before it calls
  admission.
- Impact: the guarded task read handlers and the guarded file-open path disagree on a host
  that registers no visibility service. Known worktrees stay denied on both paths (`:72`), so
  this is a consistency defect, not a bypass.

## Acceptance criteria

1. Guarded admission and `resolveGuardedTaskFile` give the same result when the visibility
   port, or its `verifyTaskRootRegistration` method, is missing. Prefer the fail-closed result.
2. If the fail-closed result breaks a legitimate host (for example a VS Code host with no
   visibility service), record that host and keep the difference documented in code instead.
3. Specs cover both paths with no visibility service.

## Suggested fix

In `admitGuardedTaskRoot`, call `denied()` when `visibility?.verifyTaskRootRegistration` is
undefined, and remove the `?? 'ordinary'` fallback. First check with `ptah_lsp_references`
which hosts call admission with `visibility` null, and confirm that each host registers the
service.

## Scope

`libs/backend/rpc-handlers` (`task-root-admission.ts`, specs).
