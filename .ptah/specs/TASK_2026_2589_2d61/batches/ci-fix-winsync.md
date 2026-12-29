# Directory sync compatibility

The worker runtime now uses one shared directory sync helper for legacy projection, turn capacity, and the work journal. It tolerates EINVAL, EISDIR, EBADF, and EPERM while propagating other errors, and closes opened directory handles.

The session event log regression injects EPERM into directory handle sync and verifies that opening succeeds; a separate EIO case verifies propagation. Before the fix, the EPERM case failed against the original implementation. After the fix, the three affected Jest suites passed (59 tests).

Focused library and spec TypeScript checks passed. ESLint passed with the existing work-journal max-lines warning (0 errors, 1 warning). The degradation audit reported 0 unsuppressed sites. The dependency graph service remained in its building state; directory sync call sites were checked by scoped source search.
