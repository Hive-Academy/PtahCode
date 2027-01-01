# Show the error text when a worktree add fails in the real-git spec

## Problem
The test "writes the exclude line once and keeps agent worktrees out of status and add"
failed once on a Windows CI runner with `first.success` false. The assertion printed only
"expected true, received false". The returned `error` text was not in the log, so the
cause could not be read.

## Change
Every add that must succeed in `git-info.service.worktrees.real-git.spec.ts` now goes
through `expectAdded`, which compares `success` together with `error`. A failed add now
prints the error text. No product code changes.

## Candidate causes found in the product code (not confirmed, needs the error text)
1. `readProcessStartTime` runs `powershell.exe` with a 5 s timeout on Windows. It returns
   `undefined` on timeout, and `withWorktreeMutationLease` then throws
   "Cannot establish worktree lease owner identity". The result is not cached, so each add
   starts PowerShell again.
2. The lease ticket file is created, renamed and unlinked (`fs.rename`, `fs.unlink` in
   `worktree-mutation.ts`). A Windows scanner that holds a fresh file can make these fail
   with EPERM or EBUSY. The `finally` unlink can also turn a finished add into a failure.

Ruled out by reading: the git timeout (30 minutes), the lease wait loop (no deadline, so it
would hit the 120 s test timeout, and the whole spec file took 22 s), a stale lease (fresh
temporary repository), the path length (about 100 characters).

## Other paths that return success false with an error text (from review, not checked)
- The pending-checkout journal write before git starts can fail on Windows (EPERM). The
  service then returns only "Checkout requires reconciliation", and the `cause` with the
  real error code is not in the text.
- `fs` calls after git has created the worktree (`clearPendingWorktreeCheckout`, the
  `node_modules` link check) report failure for an add that already happened. A path
  spelling difference on Windows (8.3 name, drive-letter case) would fail the link check.
- The `finally` unlink of the lease ticket can replace a finished add with a failure.

## Follow-ups (not in this change)
- Cache the start time of the own process, and give the PowerShell probe a retry.
- Return the `cause` text in the add error. Harden the `finally` unlink.

## Second item: the capability matrix store spec depends on the real date
`capability-matrix.store.spec.ts` dates its fixtures to 2026-10-15, but
`readMergedView()` reads the real `Date.now()`. Local derivation keeps only runs of the last
90 days, so the two tests "shows learned cells on a fresh read ..." and "reads a typed merged
view ..." fail on every run from 2027-01-13. Fix: each describe pins `Date.now()` to its own
fixture date. Proof: with the clock shifted to 2027-02-01 the file had 2 failures before the
fix; after the fix it passes with the clock at 2027-02-01, at 2030-01-01 and on the real clock.
