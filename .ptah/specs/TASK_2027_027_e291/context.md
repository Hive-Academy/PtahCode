# Cache and retry the own start time read of the worktree lease

## Problem
The cause below is the leading hypothesis, not a proven fact: the readable error text was
never seen.

Every worktree mutation takes a lease (`withWorktreeMutationLease`). The lease needs the start
time of this process. On Windows the read starts `powershell.exe` with a 5 s limit, and any
failure returns `undefined`. The lease then throws "Cannot establish worktree lease owner
identity", and `addWorktree` returns `success: false`. The result was not cached, so every add
started PowerShell again.

## Evidence (CI, Windows, not proven by an error text)
The test "writes the exclude line once ..." in `git-info.service.worktrees.real-git.spec.ts`
failed twice with `first.success` false (two different pull requests). Both failures were the
first add of the file, which is the first use of PowerShell in the whole real-git job. The same
spec passed in the other runs, and the other adds of the same run passed. The two adds of that
test are sequential (`await` one after the other), so parallel adds are not the cause. The error
text was not printed at that time.

## Change
`readProcessStartTime(pid)` for this process:
- reads it once and keeps a successful value (it cannot change during the process);
- shares one read between calls that arrive together (two sessions that start at once);
- repeats a failed read one time, without a delay (so the worst case of one caller is about
  10 s), and keeps no failure.
The read of another process is unchanged.

## Proof
`process-start-time.spec.ts` (Windows branch with a mocked `execFile`): 4 of 9 cases fail on the
old code, all 9 pass now. The specs of the lease and of the managed worktree still pass.
A real Windows run is the proof of the fix itself.

## Limits
- If the failure does not come from a slow first PowerShell start (for example the probe output
  does not match), this change does nothing. The next failure of the spec prints the error text.
- On macOS `ps lstart` has a resolution of one second. The own value is now taken once at the
  first lease and kept, while other processes read it fresh. A clock jump between the two reads
  could make a live ticket look reused. This is untested and unlikely.
