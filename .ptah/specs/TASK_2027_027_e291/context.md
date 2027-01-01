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
failed 4 times in 42 runs of the job `git-real-git (windows-latest)` in about 2.5 hours, in
three pull requests and once on `main`. Each time at line 130, `first.success` false: the
first add of the first test of the file. The other tests of the file, and the other adds in the
same run, passed. The two adds of that test are sequential, so parallel adds are not the cause.
The error text was not printed at that time.

Run time of that spec file (from the Jest `PASS` or `FAIL` line):

| Runs | Count | Median | Range |
| --- | --- | --- | --- |
| passed | 37 | 12.9 s | 9.3 to 19.4 s |
| failed | 4 | 20.8 s | 17.8 to 22.2 s |

A failed file takes about 8 s longer than a passed one, although the failing test stops early.
The wait sits in the failing add. The 5 s limit of the PowerShell read is the only wait of that
size on the path of the first add (the git calls of the add have limits of 10 s and 30 min, and
the repository is created by several git calls just before, so git itself is warm). This fits, but it
does not prove the cause: a failed file has 8 s extra, a limit of 5 s explains 5 s.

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
