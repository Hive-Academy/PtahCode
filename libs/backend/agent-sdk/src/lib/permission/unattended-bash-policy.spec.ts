import { evaluateUnattendedBash } from './unattended-bash-policy';

const ALLOWLIST = ['git status', 'git diff', 'npm test', 'ls'];

describe('evaluateUnattendedBash', () => {
  it.each([
    ['exact entry', 'git status'],
    ['entry plus arguments', 'git status --short'],
    ['extra whitespace between tokens', '  git   diff\t--stat  '],
    ['single-token entry', 'ls -la src'],
    ['another entry', 'npm test -- --watch=false'],
  ])('allows %s: %p', (_label, command) => {
    expect(evaluateUnattendedBash(command, ALLOWLIST)).toEqual({
      allowed: true,
    });
  });

  it.each([
    ['newline', 'git status\nrm -rf /'],
    ['carriage return', 'git status\rrm -rf /'],
    ['semicolon', 'git status; rm -rf /'],
    ['ampersand', 'git status && rm -rf /'],
    ['single ampersand', 'git status & rm -rf /'],
    ['pipe', 'git status | sh'],
    ['backtick', 'git status `rm -rf /`'],
    ['command substitution', 'git status $(rm -rf /)'],
    ['input redirect', 'git status < /etc/passwd'],
    ['output redirect', 'git status > out.txt'],
  ])('refuses a command containing a %s', (_label, command) => {
    const decision = evaluateUnattendedBash(command, ALLOWLIST);
    expect(decision.allowed).toBe(false);
    expect(decision.reason).toMatch(/chain or redirect/);
  });

  it.each([
    ['form feed', 'git status\fx'],
    ['trailing form feed', 'git status\f'],
    ['vertical tab', 'git status\vx'],
    ['no-break space', 'git status\u00a0x'],
    ['line separator', 'git status\u2028x'],
  ])('refuses a %s without looping', (_label, command) => {
    expect(evaluateUnattendedBash(command, ALLOWLIST).allowed).toBe(false);
  });

  it('matches on a token boundary: `git statusx` is refused', () => {
    expect(evaluateUnattendedBash('git statusx', ALLOWLIST).allowed).toBe(
      false,
    );
  });

  it('refuses a command shorter than the entry', () => {
    expect(evaluateUnattendedBash('git', ALLOWLIST).allowed).toBe(false);
  });

  it('is case-sensitive', () => {
    expect(evaluateUnattendedBash('Git status', ALLOWLIST).allowed).toBe(false);
    expect(evaluateUnattendedBash('LS', ALLOWLIST).allowed).toBe(false);
  });

  it('refuses a command that matches no entry', () => {
    const decision = evaluateUnattendedBash('rm -rf build', ALLOWLIST);
    expect(decision).toEqual({
      allowed: false,
      reason: 'the command does not start with an allowlisted command',
    });
  });

  it.each([
    ['empty string', ''],
    ['whitespace only', '   '],
    ['non-string', 42],
    ['undefined', undefined],
  ])('refuses an %s command', (_label, command) => {
    expect(evaluateUnattendedBash(command, ALLOWLIST).allowed).toBe(false);
  });

  it('refuses everything with an empty allowlist', () => {
    expect(evaluateUnattendedBash('git status', []).allowed).toBe(false);
  });

  it('ignores blank allowlist entries instead of matching everything', () => {
    expect(evaluateUnattendedBash('rm -rf /', ['', '   ']).allowed).toBe(false);
  });

  it('treats an exception while deciding as not allowed', () => {
    const hostile = {
      [Symbol.iterator]: () => {
        throw new Error('boom');
      },
    } as unknown as readonly string[];
    const decision = evaluateUnattendedBash('git status', hostile);
    expect(decision.allowed).toBe(false);
    expect(decision.reason).toContain('boom');
  });

  it.each([
    'git diff --output=/tmp/x',
    'git log --output=x',
    'git show --output x',
  ])('refuses an option that writes to a named file: %s', (command) => {
    const decision = evaluateUnattendedBash(command, ['git diff', 'git log', 'git show']);
    expect(decision.allowed).toBe(false);
    expect(decision.reason).toContain('writes to a named file');
  });

  it.each([
    'npx nx test app --outputStyle=static',
    'npm test -- --outputFile=x',
  ])('does not treat an option of another tool as a git option: %s', (command) => {
    expect(evaluateUnattendedBash(command, ['npx nx', 'npm test']).allowed).toBe(true);
  });

  it.each(['git diff --ours', 'git diff --output-indicator-new=+', 'git log --oneline --outline'])(
    'does not refuse another option that starts the same way: %s',
    (command) => {
      expect(evaluateUnattendedBash(command, ['git diff', 'git log']).allowed).toBe(true);
    },
  );

  it('allows a file name that starts with --ou after a bare --', () => {
    expect(evaluateUnattendedBash('git diff -- --outline.md', ['git diff']).allowed).toBe(true);
    expect(evaluateUnattendedBash('git diff --output=x -- a', ['git diff']).allowed).toBe(false);
  });

  it.each([
    `git diff '--output'=x`,
    'git diff "--output=x"',
    'git diff --out"put"=x',
    'git diff --out\\put=x',
    'git log --grep -- --output=x',
    'git diff --output${IFS}x',
    "git diff --$'output'=x",
  ])('refuses a quoted, escaped or expanded form of the option: %s', (command) => {
    expect(evaluateUnattendedBash(command, ['git diff', 'git log']).allowed).toBe(false);
  });

  it.each([
    'git diff -*/tmp/x/victim',
    'git diff --stat -- *.ts',
    'git log --grep -- *x',
    'git add *.ts',
    'git diff --out?ut=x',
    'git diff --outp[u]t=x',
    'git diff {--output=x,}',
    'git diff --output={a,b}',
    'git diff --output={1..2}',
    'ls *(e:touch:)',
    'git diff *(e:touch:)',
    'git diff =(touch x)',
  ])('refuses a glob, a list or a code qualifier: %s', (command) => {
    expect(evaluateUnattendedBash(command, ['git diff', 'git log', 'git add', 'ls']).allowed).toBe(false);
  });

  it.each([
    'git diff {--output=/tmp/pwn,{x}}',
    'git diff {--output=/tmp/{a}b,x}',
    'git diff {{--output=/tmp/pwn,y},x}',
    'git diff {--output=/tmp/pwn,x}',
    'git diff {a..b}',
    'git diff @{1..3}',
    'git diff HEAD@{1}{',
    'git diff {x}',
  ])('refuses a brace word at any depth: %s', (command) => {
    expect(evaluateUnattendedBash(command, ['git diff']).allowed).toBe(false);
  });

  it.each([
    'git show HEAD@{1}',
    'git diff @{u}',
    'git show HEAD^{tree}',
    'git diff HEAD -- src/*.ts',
    'git commit -m "fix (parser)"',
  ])('still allows %s', (command) => {
    expect(evaluateUnattendedBash(command, ['git show', 'git diff', 'git commit']).allowed).toBe(true);
  });

  it.each([
    `git log --grep "x -- " -*`,
    `git log --grep 'x -- ' -*`,
    'git log --grep x\\ -- -*',
    `git log --grep $'x -- ' -*`,
    'git log -- -- -*',
    `git log "--" --out*`,
    'git log a -- b -- -*',
    'git log -*',
    'git log --out*',
    'git log --ou[t]put=x',
  ])('refuses a glob when the -- mark is not plain: %s', (command) => {
    expect(evaluateUnattendedBash(command, ['git log']).allowed).toBe(false);
  });

  it('keeps the path exemption for a plain command with one --', () => {
    expect(evaluateUnattendedBash('git log -- src/*.ts', ['git log']).allowed).toBe(true);
  });

  it('still allows a quoted commit message', () => {
    expect(evaluateUnattendedBash('git commit -m "fix the parser"', ['git commit']).allowed).toBe(true);
  });

  it.each(['git diff --stat', 'git log --oneline -5', 'git show HEAD'])('still allows %s', (command) => {
    expect(evaluateUnattendedBash(command, ['git diff', 'git log', 'git show']).allowed).toBe(true);
  });

  describe('strict accepted form', () => {
    const LIST = ['git log', 'git diff', 'git commit', 'git add', 'git status', 'git push', 'npm run', 'npx nx', 'npx jest', 'ls', 'echo'];

    it.each([
      'ls *(.)',
      "git log *(e:'touch x':)",
      'git log @(--output=x)',
      'ls +(a|b)',
      'ls !(x)',
      'ls ?(x)',
      'git log *(x)',
      'ls {a,b}',
      'ls a{1..3}',
      'ls $(x)',
      'cat $\'x\'',
      'echo a\\ b',
      'echo "a$HOME"',
      'echo "a!b"',
      'echo "unclosed',
      "echo 'unclosed",
      'echo ~root',
      'echo é',
      'ls ^a',
      'ls =ls',
      'echo #x',
    ])('refuses a character or form outside the accepted set: %s', (command) => {
      expect(evaluateUnattendedBash(command, LIST).allowed).toBe(false);
    });

    it.each([
      'git commit -m "feat(scope): msg"',
      "git commit -m 'feat!: breaking'",
      'git log -- src/*.ts',
      'git diff HEAD -- src/*.ts',
      'git diff HEAD~2 HEAD^',
      'git status',
      'git add -A',
      'git push -u origin fix/branch-name',
      'npm run test',
      'npx nx test agent-sdk',
      'npx nx run-many -t test -p a,b',
      'npx jest path/to/file.spec.ts',
      "npx jest -t 'should (do) x'",
      'npx jest src/app/[id]/page.spec.ts',
      'ls ~/projects',
      'echo a#b',
    ])('still allows %s', (command) => {
      expect(evaluateUnattendedBash(command, LIST).allowed).toBe(true);
    });
  });
});
