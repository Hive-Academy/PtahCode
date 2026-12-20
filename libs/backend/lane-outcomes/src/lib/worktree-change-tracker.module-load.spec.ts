// A consumer spec can mock 'node:child_process' with only the export it
// needs (e.g. `spawn`), never `execFile`. Importing this module must not
// throw in that case: promisify(execFile) must be built at the git() call
// site, not at module load (regression for a real CI failure where an
// unrelated spec's child_process mock broke on require()).
jest.mock('node:child_process', () => ({ spawn: jest.fn() }));

describe('WorktreeChangeTracker module load', () => {
  it('imports without calling execFile', () => {
    expect(() => require('./worktree-change-tracker')).not.toThrow();
  });
});
