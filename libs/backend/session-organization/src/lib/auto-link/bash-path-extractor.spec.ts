import { extractBashPaths } from './bash-path-extractor';

describe('extractBashPaths', () => {
  it('only reads commands in command position', () => {
    expect(extractBashPaths('echo cd /wrong; git -C /right add .')).toEqual(['/right']);
  });
  it('keeps quoted paths and tracks cd for relative worktrees', () => {
    expect(extractBashPaths('cd "my folder" && git worktree add -b feat/x --detach ../next main')).toEqual(['my folder', 'my folder/../next']);
  });
  it.each([
    'log', 'show', 'diff', 'status', 'grep', 'rev-parse', 'ls-files', 'cat-file', 'blame',
    'branch', 'branch --list', 'branch -l feature/*', 'branch -a -r -v',
    'branch -avv', 'branch --show-current',
  ])('ignores git queries with %s', (query) => {
    expect(extractBashPaths(`git -C wt ${query}`)).toEqual([]);
    expect(extractBashPaths(`cd wt && git ${query}`)).toEqual([]);
    expect(extractBashPaths(`cd wt && git -C other ${query}`)).toEqual([]);
  });
  it('ignores bare cd and inspection commands', () => {
    expect(extractBashPaths('cd wt')).toEqual([]);
    expect(extractBashPaths('cd wt && ls')).toEqual([]);
  });
  it.each(['commit -m test', 'add .', 'branch feature', 'branch -d old'])(
    'keeps git changes with %s', (command) => {
      expect(extractBashPaths(`git -C wt ${command}`)).toEqual(['wt']);
      expect(extractBashPaths(`cd wt && git ${command}`)).toEqual(['wt']);
    },
  );
  it.each([
    'cd wt && git status && git commit -m x',
    'cd wt && ls && npm test',
    'cd wt; npm test',
    'cd wt\nnpm test',
    'cd wt; ls && git log\nnpm test',
  ])('claims work later in %s', (command) => {
    expect(extractBashPaths(command)).toEqual(['wt']);
  });
  it.each([
    'cd wt && cd sub && git log',
    'cd wt; git log',
    'cd wt\ngit status',
    'cd wt && ls || npm test',
    'cd wt && ls | npm test',
  ])('ignores neutral or disconnected segments in %s', (command) => {
    expect(extractBashPaths(command)).toEqual([]);
  });
  it.each([
    'cd wt && echo x >file',
    'cd wt && cat >> file',
    'cd wt && cat > f.txt <<EOF',
    'git -C wt status > out',
    'git -C wt log 2>err.txt',
    'cd wt && find . -delete',
    'cd wt && find . -exec rm {} +',
  ])('claims potential writes in %s', (command) => {
    expect(extractBashPaths(command)).toEqual(['wt']);
  });
  it.each([
    'cd wt && git status 2>&1',
    'git -C wt log 2>&1',
    'git -C wt diff --stat 2>/dev/null',
    'git -C wt diff --stat 2> /dev/null',
    'cd wt && ls >/dev/null 2>&1',
  ])('ignores harmless redirects in read-only %s', (command) => {
    expect(extractBashPaths(command)).toEqual([]);
  });
  it.each([
    'cd wt && git log --pretty=format:"%h <%an>"',
    "cd wt && rg '=>' src",
    'cd wt && git grep ">"',
    'git -C wt log --format="%h => %s"',
  ])('treats a quoted > as text in read-only %s', (command) => {
    expect(extractBashPaths(command)).toEqual([]);
  });
  it.each([
    ['cd wt && echo "a" >out.txt', ['wt']],
    ['git -C wt log --format="=>" > out.txt', ['wt']],
    ['cd wt && echo x \\> note && cat >> file', ['wt']],
  ])('still claims an unquoted redirect in %s', (command, expected) => {
    expect(extractBashPaths(command)).toEqual(expected);
  });
  it.each([
    ['cd /a/wt && git status && cd /b/wt && npm test', ['/b/wt']],
    ['cd /a/wt && git status; cd /b/wt && git commit -m x', ['/b/wt']],
    ['cd /a/wt && npm test && cd /b/wt && git status', ['/a/wt']],
    ['cd /a/wt && git status && cd ~/b && make', ['~/b']],
    ['cd /a/wt && npm test && cd /b/wt && make', ['/a/wt', '/b/wt']],
  ])('keeps work with the directory it ran in for %s', (command, expected) => {
    expect(extractBashPaths(command)).toEqual(expected);
  });
  it.each([
    'git --no-pager -C wt log',
    'git -C wt --no-pager log',
    'git -c core.x=1 -C wt status',
    'cd wt && FOO=1 git log',
    'cd wt && git -P log',
    'git -C wt --paginate -C sub status',
  ])('recognizes prefixed queries in %s', (command) => {
    expect(extractBashPaths(command)).toEqual([]);
  });
  it('claims the first -C directory for a prefixed mutation', () => {
    expect(extractBashPaths('FOO=1 git -P -c core.x=1 -C wt -C sub add .')).toEqual(['wt']);
  });
  it('keeps other working commands', () => {
    expect(extractBashPaths('cd wt && npm test')).toEqual(['wt']);
  });
  it('accepts multiple worktree flags', () => {
    expect(extractBashPaths('git worktree add --quiet --reason="task one" -b feature/x ./tree main')).toEqual(['./tree']);
  });
  it('rejects unparseable quotes', () => {
    expect(extractBashPaths('git worktree add "broken')).toEqual([]);
  });
  it('resets relative resolution after separators other than &&', () => {
    expect(extractBashPaths('cd /missing; git worktree add .claude-worktrees/x main')).toEqual(['/missing', '.claude-worktrees/x']);
    expect(extractBashPaths('cd a || git -C b commit')).toEqual(['b']);
    expect(extractBashPaths('cd a | git -C b commit')).toEqual(['b']);
    expect(extractBashPaths('cd a\ngit -C b commit')).toEqual(['a', 'b']);
  });
});
