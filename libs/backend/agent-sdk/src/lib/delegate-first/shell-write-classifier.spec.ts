import * as fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  classifyShellCommand,
  type ShellClassification,
} from './shell-write-classifier';
import {
  countFileLines,
  resolveWriteTarget,
  type WriteExemption,
} from './write-target';

describe('classifyShellCommand', () => {
  const cwd = '/repo';

  describe('section 4 command table (21 commands)', () => {
    let tmpRoot: string;
    let draftFile: string;

    interface TableCase {
      readonly num: number;
      readonly name: string;
      readonly command: string;
      readonly commandCwd?: string;
      readonly expected: ShellClassification;
      readonly expectedExemption?: WriteExemption | null;
      readonly expectedResolvedFileLines?: number;
    }

    let cases: readonly TableCase[];

    function linesBlock(count: number, bodyLine = 'line'): string {
      return Array.from({ length: count }, () => bodyLine).join('\n');
    }

    beforeAll(async () => {
      tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'df-shell-table-'));
      await fs.mkdir(path.join(tmpRoot, '.git'));
      await fs.mkdir(path.join(tmpRoot, '.ptah', 'tmp'), { recursive: true });
      await fs.mkdir(path.join(tmpRoot, '.ptah', 'specs', 'T'), {
        recursive: true,
      });
      await fs.mkdir(path.join(tmpRoot, 'libs', 'x'), { recursive: true });
      draftFile = path.join(tmpRoot, 'external-draft.ts');
      const lines = Array.from(
        { length: 300 },
        (_, i) => `const x${i} = ${i};`,
      ).join('\n');
      await fs.writeFile(draftFile, `${lines}\n`, 'utf8');

      cases = [
        {
          num: 1,
          name: 'git fetch && git merge --ff-only',
          command: 'git fetch origin && git merge --ff-only origin/main',
          expected: {
            writes: [],
            uncounted: null,
            finishesConflict: false,
            commit: 'none',
          },
        },
        {
          num: 2,
          name: 'git worktree add',
          command: 'git worktree add -b feat/x .claude-worktrees/x main',
          expected: {
            writes: [],
            uncounted: null,
            finishesConflict: false,
            commit: 'none',
          },
        },
        {
          num: 3,
          name: 'redirect to .ptah/tmp with 2>&1',
          command: 'npm run verify -- --related -p A,B > .ptah/tmp/a.log 2>&1',
          expected: {
            writes: [{ target: '.ptah/tmp/a.log', cwd, lines: 20 }],
            uncounted: null,
            finishesConflict: false,
            commit: 'none',
          },
          expectedExemption: 'scratch',
        },
        {
          num: 4,
          name: 'verify.mjs jest run',
          command:
            'node scripts/verify.mjs --exec --task t -- npx jest --config libs/x/jest.config.ts --runInBand --coverage=false --runTestsByPath a.spec.ts',
          expected: {
            writes: [],
            uncounted: null,
            finishesConflict: false,
            commit: 'none',
          },
        },
        {
          num: 5,
          name: '2>&1 piped to tee .ptah/tmp/t.log',
          command:
            'npx tsc --noEmit --project libs/x/tsconfig.lib.json 2>&1 | tee .ptah/tmp/t.log',
          expected: {
            writes: [{ target: '.ptah/tmp/t.log', cwd, lines: 20 }],
            uncounted: null,
            finishesConflict: false,
            commit: 'none',
          },
          expectedExemption: 'scratch',
        },
        {
          num: 6,
          name: 'cat heredoc (90 lines) to outside-repo /tmp/pr.md then gh pr create',
          command: `cat > /tmp/pr.md <<'EOF'\n${linesBlock(90)}\nEOF\ngh pr create --body-file /tmp/pr.md`,
          expected: {
            writes: [{ target: '/tmp/pr.md', cwd, lines: 90 }],
            uncounted: null,
            finishesConflict: false,
            commit: 'none',
          },
          expectedExemption: 'outside-repository',
        },
        {
          num: 7,
          name: 'cd worktree && git commit with > inside message',
          command: 'cd .claude-worktrees/x && git commit -m "fix: patch a > b"',
          expected: {
            writes: [],
            uncounted: null,
            finishesConflict: false,
            commit: 'plain',
          },
        },
        {
          num: 8,
          name: 'git push && gh pr create with > inside title',
          command: 'git push -u origin HEAD && gh pr create --title "a > b"',
          expected: {
            writes: [],
            uncounted: null,
            finishesConflict: false,
            commit: 'none',
          },
        },
        {
          num: 9,
          name: 'cat heredoc (200 lines) to .ptah/specs/T/notes.md',
          command: `cat > .ptah/specs/T/notes.md <<'EOF'\n${linesBlock(200)}\nEOF`,
          expected: {
            writes: [{ target: '.ptah/specs/T/notes.md', cwd, lines: 200 }],
            uncounted: null,
            finishesConflict: false,
            commit: 'none',
          },
          expectedExemption: 'task-docs',
        },
        {
          num: 10,
          name: 'cat heredoc (60 lines) to libs/x/a.ts',
          command: `cat > libs/x/a.ts <<'EOF'\n${linesBlock(60)}\nEOF`,
          expected: {
            writes: [{ target: 'libs/x/a.ts', cwd, lines: 60 }],
            uncounted: null,
            finishesConflict: false,
            commit: 'none',
          },
          expectedExemption: null,
        },
        {
          num: 11,
          name: 'sed -i single file',
          command: "sed -i 's/a/b/' libs/x/a.ts",
          expected: {
            writes: [{ target: 'libs/x/a.ts', cwd, lines: 1 }],
            uncounted: null,
            finishesConflict: false,
            commit: 'none',
          },
          expectedExemption: null,
        },
        {
          num: 12,
          name: 'sed -i two files',
          command: "sed -i 's/a/b/' libs/x/a.ts libs/x/b.ts",
          expected: {
            writes: [
              { target: 'libs/x/a.ts', cwd, lines: 1 },
              { target: 'libs/x/b.ts', cwd, lines: 1 },
            ],
            uncounted: null,
            finishesConflict: false,
            commit: 'none',
          },
          expectedExemption: null,
        },
        {
          num: 13,
          name: 'python3 heredoc with open(libs/x/a.ts, w) and 80 lines',
          command: `python3 - <<'EOF'\nwith open('libs/x/a.ts', 'w') as f:\n    f.write('ok')\n${linesBlock(78, '# pad')}\nEOF`,
          expected: {
            writes: [{ target: 'libs/x/a.ts', cwd, lines: 80 }],
            uncounted: null,
            finishesConflict: false,
            commit: 'none',
          },
          expectedExemption: null,
        },
        {
          num: 14,
          name: 'cp source file to libs/x/a.ts',
          command: `cp ${draftFile} libs/x/a.ts`,
          commandCwd: tmpRoot,
          expected: {
            writes: [
              {
                target: 'libs/x/a.ts',
                cwd: tmpRoot,
                lines: { linesOfFile: draftFile },
              },
            ],
            uncounted: null,
            finishesConflict: false,
            commit: 'none',
          },
          expectedExemption: null,
          expectedResolvedFileLines: 300,
        },
        {
          num: 15,
          name: 'git show redirect to libs/x/a.ts',
          command: 'git show HEAD:libs/x/a.ts > libs/x/a.ts',
          expected: {
            writes: [{ target: 'libs/x/a.ts', cwd, lines: 20 }],
            uncounted: null,
            finishesConflict: false,
            commit: 'none',
          },
          expectedExemption: null,
        },
        {
          num: 16,
          name: 'git apply patch',
          command: 'git apply /tmp/x.patch',
          expected: {
            writes: [],
            uncounted: 'unparsed',
            finishesConflict: false,
            commit: 'none',
          },
        },
        {
          num: 17,
          name: 'redirect to variable "$LOG" with 2>&1',
          command: 'npm test > "$LOG" 2>&1',
          expected: {
            writes: [],
            uncounted: 'unparsed',
            finishesConflict: false,
            commit: 'none',
          },
        },
        {
          num: 18,
          name: 'npx prettier --write',
          command: 'npx prettier --write libs/x/a.ts libs/x/b.ts',
          expected: {
            writes: [],
            uncounted: 'formatter',
            finishesConflict: false,
            commit: 'none',
          },
        },
        {
          num: 19,
          name: 'grep with > in quotes and 2>/dev/null',
          command: 'grep -rn "x > y" libs 2>/dev/null',
          expected: {
            writes: [],
            uncounted: null,
            finishesConflict: false,
            commit: 'none',
          },
        },
        {
          num: 20,
          name: 'git add && git commit with heredoc in quoted substitution',
          command:
            'git add a.ts && git commit -m "$(cat <<\'EOF\'\nfeat: something\n\nCo-Authored-By: X <a@b.c>\nEOF\n)"',
          expected: {
            writes: [],
            uncounted: null,
            finishesConflict: false,
            commit: 'plain',
          },
        },
        {
          num: 21,
          name: 'git -C worktree commit',
          command: 'git -C .claude-worktrees/x commit -m "fix: x"',
          expected: {
            writes: [],
            uncounted: null,
            finishesConflict: false,
            commit: 'plain',
          },
        },
      ];
    });

    afterAll(async () => {
      await fs.rm(tmpRoot, { recursive: true, force: true });
    });

    it('matches all 21 commands of section 4 including exemptions and resolved file line counts', async () => {
      expect(cases).toHaveLength(21);
      for (const testCase of cases) {
        const effectiveCwd = testCase.commandCwd ?? cwd;
        const actual = classifyShellCommand(testCase.command, effectiveCwd);
        expect(actual).toEqual(testCase.expected);

        if (
          testCase.expectedExemption !== undefined &&
          actual.writes.length > 0
        ) {
          for (const write of actual.writes) {
            const resolved = await resolveWriteTarget(
              write.target,
              tmpRoot,
              tmpRoot,
            );
            expect(resolved.exemption).toBe(testCase.expectedExemption);
          }
        }

        if (testCase.expectedResolvedFileLines !== undefined) {
          const lineSpec = actual.writes[0]?.lines;
          expect(typeof lineSpec).toBe('object');
          if (typeof lineSpec === 'object' && lineSpec !== null) {
            const count = await countFileLines(lineSpec.linesOfFile);
            expect(count).toBe(testCase.expectedResolvedFileLines);
          }
        }
      }
    });
  });

  describe('quoting, heredocs and substitutions', () => {
    it('ignores > inside single quotes, double quotes, and backslash escapes', () => {
      const res = classifyShellCommand(`echo 'a > b' "c >> d" e \\> f`, cwd);
      expect(res.writes).toEqual([]);
      expect(res.uncounted).toBeNull();
    });

    it('treats > and git commit inside a heredoc body as content', () => {
      const cmd = [
        "cat <<'EOF'",
        'echo hello > should_not_write.ts',
        'sed -i "s/a/b/" should_not_write.ts',
        'git commit -m "not a commit"',
        'EOF',
      ].join('\n');
      const res = classifyShellCommand(cmd, cwd);
      expect(res).toEqual({
        writes: [],
        uncounted: null,
        finishesConflict: false,
        commit: 'none',
      });
    });

    it('supports <<-EOF with leading tabs on body and delimiter', () => {
      const cmd = [
        'cat > out.ts <<-EOF',
        '\tline 1 > ignored',
        '\tline 2',
        '\tEOF',
      ].join('\n');
      const res = classifyShellCommand(cmd, cwd);
      expect(res.writes).toEqual([{ target: 'out.ts', cwd, lines: 2 }]);
    });

    it('handles heredoc inside quoted substitution when EOF) closes directly', () => {
      const cmd =
        'git commit -m "$(cat <<\'EOF\'\nmsg\nCo-Authored-By: A <a@b.c>\nEOF)"';
      const res = classifyShellCommand(cmd, cwd);
      expect(res.writes).toEqual([]);
      expect(res.commit).toBe('plain');
    });

    it('detects writes inside $(...) and backtick substitutions', () => {
      const subRes = classifyShellCommand('x=$(touch a.ts)', cwd);
      expect(subRes.writes).toEqual([{ target: 'a.ts', cwd, lines: 1 }]);

      const tickRes = classifyShellCommand('x=`touch b.ts`', cwd);
      expect(tickRes.writes).toEqual([{ target: 'b.ts', cwd, lines: 1 }]);
    });

    it('supports multiple heredocs on the same line', () => {
      const cmd = [
        "cat > a.ts <<'A'; cat > b.ts <<'B'",
        'one',
        'A',
        'two',
        'three',
        'B',
      ].join('\n');
      const res = classifyShellCommand(cmd, cwd);
      expect(res.writes).toEqual([
        { target: 'a.ts', cwd, lines: 1 },
        { target: 'b.ts', cwd, lines: 2 },
      ]);
    });

    it('propagates heredoc line count across pipes to tee and resets at other connectors', () => {
      const body = Array.from({ length: 200 }, (_, i) => `line ${i}`).join(
        '\n',
      );
      const piped = `cat <<'EOF' | tee libs/a.ts && echo x | tee libs/b.ts\n${body}\nEOF`;
      expect(classifyShellCommand(piped, cwd).writes).toEqual([
        { target: 'libs/a.ts', cwd, lines: 200 },
        { target: 'libs/b.ts', cwd, lines: 20 },
      ]);
    });
  });

  describe('cd tracking, tilde expansion and relative targets', () => {
    it('joins consecutive relative cd commands', () => {
      const res = classifyShellCommand('cd a && cd b && touch c.ts', '/repo');
      expect(res.uncounted).toBeNull();
      expect(res.writes).toMatchObject([{ target: 'c.ts', cwd: '/repo/a/b' }]);
    });

    it('tracks cd <literal> for later relative targets and cp sources', () => {
      const res = classifyShellCommand(
        'cd packages/app && cp src.ts dst.ts && echo hi > out.txt',
        '/repo',
      );
      expect(res.writes).toEqual([
        {
          target: 'dst.ts',
          cwd: '/repo/packages/app',
          lines: { linesOfFile: '/repo/packages/app/src.ts' },
        },
        {
          target: 'out.txt',
          cwd: '/repo/packages/app',
          lines: 20,
        },
      ]);
    });

    it('makes later relative targets unparsed after cd to a variable, while keeping absolute targets parsed', () => {
      const res = classifyShellCommand(
        'cd "$TARGET_DIR" && touch rel.ts && touch /abs/file.ts',
        '/repo',
      );
      expect(res.uncounted).toBe('unparsed');
      expect(res.writes).toEqual([
        { target: '/abs/file.ts', cwd: '/repo', lines: 1 },
      ]);
    });

    it('does not leak cd out of subshells or command substitutions', () => {
      const res = classifyShellCommand(
        '(cd sub && touch inner.ts) && touch outer.ts',
        '/repo',
      );
      expect(res.writes).toEqual([
        { target: 'inner.ts', cwd: '/repo/sub', lines: 1 },
        { target: 'outer.ts', cwd: '/repo', lines: 1 },
      ]);
    });

    it('expands unquoted ~ and ~/... in targets, tee, cp sources, and cd, and marks ~user as unparsed', () => {
      const home = os.homedir();
      const body60 = Array.from({ length: 60 }, () => 'x').join('\n');
      expect(
        classifyShellCommand(`cat > ~/notes.md <<'EOF'\n${body60}\nEOF`, cwd)
          .writes,
      ).toEqual([{ target: path.join(home, 'notes.md'), cwd, lines: 60 }]);

      expect(
        classifyShellCommand('npm test 2>&1 | tee ~/x.log', cwd).writes,
      ).toEqual([{ target: path.join(home, 'x.log'), cwd, lines: 20 }]);

      expect(
        classifyShellCommand('cd ~/sub && cp ~/draft.ts a.ts', cwd).writes,
      ).toEqual([
        {
          target: 'a.ts',
          cwd: path.join(home, 'sub'),
          lines: { linesOfFile: path.join(home, 'draft.ts') },
        },
      ]);

      expect(classifyShellCommand('cat > ~otheruser/a.ts', cwd).uncounted).toBe(
        'unparsed',
      );
      expect(
        classifyShellCommand('cd ~otheruser && touch a.ts', cwd).uncounted,
      ).toBe('unparsed');
      expect(classifyShellCommand('cat > "~/notes.md"', cwd).writes).toEqual([
        { target: '~/notes.md', cwd, lines: 20 },
      ]);
    });
  });

  describe('redirects, write commands, conflict finish and commit masking', () => {
    it('ignores 2>&1, >&2, 2>&-, /dev/null, NUL, and <<< here-strings', () => {
      const res = classifyShellCommand(
        'cmd 2>&1 >&2 2>&- > /dev/null 2> nul <<< "a > b"',
        cwd,
      );
      expect(res.writes).toEqual([]);
      expect(res.uncounted).toBeNull();
    });

    it('counts >|, &>, &>>, >> as writes', () => {
      const res = classifyShellCommand(
        'a >| f1.ts && b &> f2.ts && c &>> f3.ts && d >> f4.ts',
        cwd,
      );
      expect(res.writes.map((w) => w.target)).toEqual([
        'f1.ts',
        'f2.ts',
        'f3.ts',
        'f4.ts',
      ]);
    });

    it('handles sed -i variants, perl -i, mv, install, touch, truncate, dd of=, PowerShell writes', () => {
      expect(
        classifyShellCommand("sed -i '' 's/a/b/' a.ts", cwd).writes,
      ).toEqual([{ target: 'a.ts', cwd, lines: 1 }]);
      expect(
        classifyShellCommand("sed -i.bak -e 's/a/b/' a.ts", cwd).writes,
      ).toEqual([{ target: 'a.ts', cwd, lines: 1 }]);
      expect(
        classifyShellCommand("perl -pi -e 's/a/b/' a.ts", cwd).writes,
      ).toEqual([{ target: 'a.ts', cwd, lines: 20 }]);
      expect(classifyShellCommand('mv a.ts b.ts', cwd).writes).toEqual([
        { target: 'b.ts', cwd, lines: 1 },
      ]);
      expect(
        classifyShellCommand('install -m 644 src.ts dst.ts', cwd).writes,
      ).toEqual([
        { target: 'dst.ts', cwd, lines: { linesOfFile: '/repo/src.ts' } },
      ]);
      expect(classifyShellCommand('install -d dir1 dir2', cwd).writes).toEqual(
        [],
      );
      expect(classifyShellCommand('touch a.ts b.ts', cwd).writes).toEqual([
        { target: 'a.ts', cwd, lines: 1 },
        { target: 'b.ts', cwd, lines: 1 },
      ]);
      expect(classifyShellCommand('truncate -s 0 a.ts', cwd).writes).toEqual([
        { target: 'a.ts', cwd, lines: 20 },
      ]);
      expect(
        classifyShellCommand('dd if=/dev/zero of=out.bin bs=1 count=1', cwd)
          .writes,
      ).toEqual([{ target: 'out.bin', cwd, lines: 20 }]);
      expect(
        classifyShellCommand('Set-Content -Path a.ts -Value "hi"', cwd).writes,
      ).toEqual([{ target: 'a.ts', cwd, lines: 20 }]);
      expect(classifyShellCommand('Add-Content a.ts "hi"', cwd).writes).toEqual(
        [{ target: 'a.ts', cwd, lines: 20 }],
      );
      expect(
        classifyShellCommand('echo hi | Out-File -FilePath a.ts', cwd).writes,
      ).toEqual([{ target: 'a.ts', cwd, lines: 20 }]);
      expect(
        classifyShellCommand('cp --preserve /tmp/a.ts libs/a.ts', cwd).writes,
      ).toEqual([
        {
          target: 'libs/a.ts',
          cwd,
          lines: { linesOfFile: '/tmp/a.ts' },
        },
      ]);
    });

    it('handles Perl -M/-m/-I options and -i -pe / -i -0pe clusters accurately', () => {
      expect(
        classifyShellCommand(
          "perl -MList::Util=sum -ne 'print sum(1)' libs/a.ts",
          cwd,
        ),
      ).toEqual({
        writes: [],
        uncounted: null,
        finishesConflict: false,
        commit: 'none',
      });
      expect(
        classifyShellCommand("perl -Mstrict -ne 'print' a.ts b.ts", cwd),
      ).toEqual({
        writes: [],
        uncounted: null,
        finishesConflict: false,
        commit: 'none',
      });
      expect(
        classifyShellCommand("perl -i -pe 's/a/b/' libs/a.ts", cwd).writes,
      ).toEqual([{ target: 'libs/a.ts', cwd, lines: 20 }]);
      expect(
        classifyShellCommand("perl -i -0pe 's/a/b/' libs/a.ts", cwd).writes,
      ).toEqual([{ target: 'libs/a.ts', cwd, lines: 20 }]);
      expect(classifyShellCommand('perl tool.pl -i in.txt', cwd)).toEqual({
        writes: [],
        uncounted: null,
        finishesConflict: false,
        commit: 'none',
      });
    });

    it('parses PowerShell mode with backslash as path separator and backtick as escape', () => {
      expect(
        classifyShellCommand(
          'npm run verify > .ptah\\tmp\\a.log',
          cwd,
          'powershell',
        ).writes,
      ).toEqual([{ target: '.ptah\\tmp\\a.log', cwd, lines: 20 }]);
      expect(
        classifyShellCommand(
          'npm run verify | Out-File -FilePath .ptah\\tmp\\v.log',
          cwd,
          'powershell',
        ).writes,
      ).toEqual([{ target: '.ptah\\tmp\\v.log', cwd, lines: 20 }]);
      expect(
        classifyShellCommand('Set-Content libs\\a.ts "hi"', cwd, 'powershell')
          .writes,
      ).toEqual([{ target: 'libs\\a.ts', cwd, lines: 20 }]);
      expect(
        classifyShellCommand(
          'Set-Content -Path "libs\\`"a`".ts" -Value "hi"',
          cwd,
          'powershell',
        ).writes,
      ).toEqual([{ target: 'libs\\"a".ts', cwd, lines: 20 }]);
      expect(
        classifyShellCommand('echo hi > $null', cwd, 'powershell'),
      ).toEqual({
        writes: [],
        uncounted: null,
        finishesConflict: false,
        commit: 'none',
      });
      expect(
        classifyShellCommand('Set-Content "unclosed', cwd, 'powershell')
          .uncounted,
      ).toBe('unparsed');
    });

    it('parses PowerShell here-strings without misreading body quotes or redirects', () => {
      expect(
        classifyShellCommand(
          "git commit -m @'\nfix: don't > b can't\n'@",
          cwd,
          'powershell',
        ),
      ).toEqual({
        writes: [],
        uncounted: null,
        finishesConflict: false,
        commit: 'plain',
      });
      expect(
        classifyShellCommand(
          "gh pr create --body @'\n- it's a > b, isn't it\n'@",
          cwd,
          'powershell',
        ),
      ).toEqual({
        writes: [],
        uncounted: null,
        finishesConflict: false,
        commit: 'none',
      });
      expect(
        classifyShellCommand(
          "git commit -m @'\nfix: don't stop\n'@",
          cwd,
          'powershell',
        ),
      ).toEqual({
        writes: [],
        uncounted: null,
        finishesConflict: false,
        commit: 'plain',
      });
      expect(
        classifyShellCommand(
          'git commit -m @"\nfix: "quoted" $var > b\n"@',
          cwd,
          'powershell',
        ),
      ).toEqual({
        writes: [],
        uncounted: null,
        finishesConflict: false,
        commit: 'plain',
      });
      expect(
        classifyShellCommand(
          'Set-Content -Path @"\n$file\n"@ -Value "x"',
          cwd,
          'powershell',
        ).uncounted,
      ).toBe('unparsed');
      expect(
        classifyShellCommand("git commit -m @'\nunclosed", cwd, 'powershell'),
      ).toEqual({
        writes: [],
        uncounted: 'unparsed',
        finishesConflict: false,
        commit: 'none',
      });
    });

    it('handles interpreter -c/-e literal writes, reads, Python Path patterns, and dynamic targets', () => {
      expect(
        classifyShellCommand(
          `python3 -c "from pathlib import Path; Path('a.py').write_text('x')"`,
          cwd,
        ).writes,
      ).toEqual([{ target: 'a.py', cwd, lines: 20 }]);

      expect(
        classifyShellCommand(
          `node -e "require('fs').writeFileSync('a.js', 'hi')"`,
          cwd,
        ).writes,
      ).toEqual([{ target: 'a.js', cwd, lines: 20 }]);

      expect(
        classifyShellCommand(
          `node -e "db.open(() => { fs.writeFileSync('libs/a.ts', x) })"`,
          cwd,
        ),
      ).toEqual({
        writes: [{ target: 'libs/a.ts', cwd, lines: 20 }],
        uncounted: null,
        finishesConflict: false,
        commit: 'none',
      });

      expect(
        classifyShellCommand(`python3 -c "${'open(1); '.repeat(1005)}"`, cwd)
          .uncounted,
      ).toBe('unparsed');

      expect(
        classifyShellCommand(
          `python3 -c "print(open('a.py', encoding='utf8').read())"`,
          cwd,
        ),
      ).toEqual({
        writes: [],
        uncounted: null,
        finishesConflict: false,
        commit: 'none',
      });

      expect(
        classifyShellCommand(
          `python3 -c "import io; io.open('libs/a.ts', 'w').write('x')"`,
          cwd,
        ).writes,
      ).toEqual([{ target: 'libs/a.ts', cwd, lines: 20 }]);

      expect(
        classifyShellCommand(
          `python3 -c "import codecs; codecs.open('libs/a.ts', 'w').write('x')"`,
          cwd,
        ).writes,
      ).toEqual([{ target: 'libs/a.ts', cwd, lines: 20 }]);

      expect(
        classifyShellCommand(
          `python3 -c "import io; print(io.open('w.txt', 'r').read())"`,
          cwd,
        ),
      ).toEqual({
        writes: [],
        uncounted: null,
        finishesConflict: false,
        commit: 'none',
      });

      expect(
        classifyShellCommand(
          `python3 - <<'EOF'\np = Path('libs/a.ts')\ns = p.read_text()\np.write_text(s.replace('a', 'b'))\nEOF`,
          cwd,
        ).uncounted,
      ).toBe('unparsed');

      expect(
        classifyShellCommand(
          `python3 - <<'EOF'\np = Path('libs/a.ts')\nwith p.open('w') as f:\n    f.write('x')\nEOF`,
          cwd,
        ).uncounted,
      ).toBe('unparsed');

      expect(
        classifyShellCommand(
          `python3 - <<'EOF'\n(Path('libs')/'a.ts').write_text('x')\nEOF`,
          cwd,
        ).uncounted,
      ).toBe('unparsed');

      expect(
        classifyShellCommand(
          `python3 -c "open(f'{d}/a.py', 'w').write('x')"`,
          cwd,
        ).uncounted,
      ).toBe('unparsed');

      expect(
        classifyShellCommand(`ruby -e "File.write('libs/a.ts','x')"`, cwd)
          .uncounted,
      ).toBe('unparsed');
    });

    it('detects eval, curl/wget/rsync/awk writes, and git am as writes or unparsed', () => {
      expect(
        classifyShellCommand("eval 'cat > libs/a.ts'", cwd).writes,
      ).toEqual([{ target: 'libs/a.ts', cwd, lines: 20 }]);
      expect(classifyShellCommand('eval "$CMD"', cwd).uncounted).toBe(
        'unparsed',
      );
      expect(
        classifyShellCommand('curl -o libs/a.ts https://example.com', cwd)
          .uncounted,
      ).toBe('unparsed');
      expect(
        classifyShellCommand('curl -o /dev/null https://example.com', cwd),
      ).toEqual({
        writes: [],
        uncounted: null,
        finishesConflict: false,
        commit: 'none',
      });
      expect(
        classifyShellCommand('curl -s https://example.com', cwd).uncounted,
      ).toBeNull();
      expect(
        classifyShellCommand('wget -O libs/a.ts https://example.com', cwd)
          .uncounted,
      ).toBe('unparsed');
      expect(
        classifyShellCommand('wget -qO- https://example.com', cwd).uncounted,
      ).toBeNull();
      expect(
        classifyShellCommand('rsync -a /tmp/a.ts libs/a.ts', cwd).uncounted,
      ).toBe('unparsed');
      expect(
        classifyShellCommand("awk -i inplace '{print}' libs/a.ts", cwd)
          .uncounted,
      ).toBe('unparsed');
      expect(
        classifyShellCommand("awk '{print}' libs/a.ts", cwd).uncounted,
      ).toBeNull();
      expect(classifyShellCommand('git am x.patch', cwd).uncounted).toBe(
        'unparsed',
      );
    });

    it('recognizes eslint --fix and ignores eslint without --fix or prettier --check', () => {
      expect(classifyShellCommand('npx eslint --fix a.ts', cwd).uncounted).toBe(
        'formatter',
      );
      expect(
        classifyShellCommand('npx prettier --check a.ts', cwd).uncounted,
      ).toBeNull();
    });

    it('detects finishesConflict for merge/rebase/cherry-pick/revert --continue and --abort', () => {
      expect(
        classifyShellCommand('git rebase --continue', cwd).finishesConflict,
      ).toBe(true);
      expect(
        classifyShellCommand('git -C .claude-worktrees/x merge --abort', cwd)
          .finishesConflict,
      ).toBe(true);
      expect(
        classifyShellCommand('git cherry-pick --continue', cwd)
          .finishesConflict,
      ).toBe(true);
      expect(
        classifyShellCommand('git revert --abort', cwd).finishesConflict,
      ).toBe(true);
      expect(classifyShellCommand('git status', cwd).finishesConflict).toBe(
        false,
      );
    });

    it('distinguishes plain vs masked commits, || chains, and --dry-run', () => {
      expect(classifyShellCommand('git commit -m "ok"', cwd).commit).toBe(
        'plain',
      );
      expect(
        classifyShellCommand('git commit -m "ok" && git status', cwd).commit,
      ).toBe('plain');
      expect(classifyShellCommand('git commit -m "ok" | cat', cwd).commit).toBe(
        'masked',
      );
      expect(
        classifyShellCommand('git commit -m "ok"; echo done', cwd).commit,
      ).toBe('masked');
      expect(
        classifyShellCommand('git commit -m "ok" || true', cwd).commit,
      ).toBe('masked');
      expect(
        classifyShellCommand('git diff --quiet || git commit -m x', cwd).commit,
      ).toBe('masked');
      expect(
        classifyShellCommand(
          'git diff --quiet || git add a && git commit -m x',
          cwd,
        ).commit,
      ).toBe('masked');
      expect(
        classifyShellCommand('false || true; git commit -m x', cwd).commit,
      ).toBe('plain');
      expect(
        classifyShellCommand('git commit --dry-run -m x', cwd).commit,
      ).toBe('none');
      for (const flag of [
        '--short',
        '--porcelain',
        '--porcelain=v2',
        '--long',
      ]) {
        expect(classifyShellCommand(`git commit ${flag}`, cwd).commit).toBe(
          'none',
        );
      }
      expect(
        classifyShellCommand('git commit -m "--dry-run"', cwd).commit,
      ).toBe('plain');
      expect(classifyShellCommand('git commit -m "ok" &', cwd).commit).toBe(
        'masked',
      );
      expect(classifyShellCommand('! git commit -m "ok"', cwd).commit).toBe(
        'masked',
      );
    });
  });

  describe('malformed input, limits and linear-time safety', () => {
    it.each([
      "echo 'unclosed",
      'echo "unclosed',
      'echo $(unclosed',
      'echo `unclosed',
      'cat <<EOF\nhello',
      'echo hi >',
      'echo hi \\',
      'unbalanced )',
    ])('does not throw and returns unparsed for %s', (badCmd) => {
      const res = classifyShellCommand(badCmd, cwd);
      expect(res.uncounted).toBe('unparsed');
      expect(res.writes).toEqual([]);
    });

    it('handles > 1 MB commands and deep nesting without throwing', () => {
      const huge = `git commit -m "${'a'.repeat(1_050_000)}"`;
      const hugeRes = classifyShellCommand(huge, cwd);
      expect(hugeRes.uncounted).toBe('unparsed');
      expect(hugeRes.commit).not.toBe('plain');

      const deepNested = `${'$('.repeat(60)}echo 1${')'.repeat(60)}`;
      const deepRes = classifyShellCommand(deepNested, cwd);
      expect(deepRes.uncounted).toBe('unparsed');
      expect(deepRes.writes).toEqual([]);

      for (const deep of [
        '$(('.repeat(2000),
        '${'.repeat(5000),
        'xargs '.repeat(5000),
        `find . ${'-exec find . '.repeat(10)}echo {} ;`,
      ]) {
        const res = classifyShellCommand(deep, cwd);
        expect(res.uncounted).toBe('unparsed');
        expect(res.commit).toBe('none');
      }
    });

    it.each([
      { name: '1MB { ', cmd: '{ '.repeat(524_288) },
      { name: '1MB $((', cmd: '$(('.repeat(349_525) },
      { name: '1MB ${', cmd: '${'.repeat(524_288) },
      { name: '1MB (', cmd: '('.repeat(1_048_576) },
      { name: "1MB '", cmd: "'".repeat(1_048_576) },
      { name: '1MB a|', cmd: 'a|'.repeat(524_288) },
      { name: '1MB xargs ', cmd: 'xargs '.repeat(174_762) },
      {
        name: '1MB nested balanced open(',
        cmd: `python3 - <<'EOF'\n${'open('.repeat(160_000)}${')'.repeat(160_000)}\nEOF`,
      },
      {
        name: '20k git commit && ... ; false',
        cmd: `${'git commit -m x && '.repeat(20_000)}echo ok; false`,
      },
      { name: '1MB cd a;', cmd: 'cd a;'.repeat(209_715) },
      { name: '1MB cd a;>b;', cmd: 'cd a;>b;'.repeat(131_072) },
      {
        name: 'a 100 KB absolute cd before many copies',
        cmd: `cd /${'a'.repeat(100_000)};${'cp a b;'.repeat(130_000)}`,
      },
      {
        name: '1MB cd with repeated /b/..',
        cmd: `cd /${'a'.repeat(500_000)}${'/b/..'.repeat(100_000)}; touch c`,
      },
      {
        name: 'a copy of many files to a 200 KB folder',
        cmd: `cp ${'a '.repeat(400_000)}/${'b'.repeat(200_000)}`,
      },
    ])('finishes $name in linear time without throwing', ({ cmd }) => {
      const start = Date.now();
      const res = classifyShellCommand(cmd, cwd);
      const elapsedMs = Date.now() - start;

      // Quadratic time needs minutes for 1 MB; a slow CI runner with coverage needed 5.1 s.
      expect(elapsedMs).toBeLessThan(20_000);
      expect(res.commit).not.toBe('plain');
    });

    it('charges each copy source that resolves against a long folder', () => {
      const folder = `/${'a'.repeat(4_000)}`;
      const few = classifyShellCommand(`cd ${folder};cp a b`, cwd);
      expect(few.uncounted).toBeNull();
      expect(few.writes).toEqual([
        { target: 'b', cwd: folder, lines: { linesOfFile: `${folder}/a` } },
      ]);

      const many = classifyShellCommand(
        `cd ${folder};${'cp a b;'.repeat(5_000)}`,
        cwd,
      );
      expect(many.uncounted).toBe('unparsed');
      expect(many.writes).toEqual([]);
    });

    it.each([
      { name: 'absolute', cmd: `cd /${'a'.repeat(4_096)}` },
      { name: 'relative', cmd: `cd ${'a'.repeat(4_096)}` },
    ])('does not track a folder over 4096 characters: $name', ({ cmd }) => {
      const res = classifyShellCommand(`${cmd} && touch c.ts`, '/repo');
      expect(res.uncounted).toBe('unparsed');
      expect(res.writes).toEqual([]);

      const back = classifyShellCommand(`${cmd}; cd /ok; touch c.ts`, '/repo');
      expect(back.writes).toMatchObject([{ target: 'c.ts', cwd: '/ok' }]);
    });

    it('returns unparsed and masked commit when shared work budget is exhausted after a commit', () => {
      const cmd = `git commit -m x && python3 - <<'EOF'\n${'open('.repeat(160_000)}${')'.repeat(160_000)}\nEOF`;
      const res = classifyShellCommand(cmd, cwd);
      expect(res).toEqual({
        writes: [],
        uncounted: 'unparsed',
        finishesConflict: false,
        commit: 'masked',
      });
    });

    it.each([
      { name: '200k $(', cmd: '$('.repeat(100_000) },
      { name: '200k "', cmd: '"'.repeat(200_000) },
      { name: '200k <<E ', cmd: '<<E '.repeat(50_000) },
      { name: '200k ((', cmd: '(('.repeat(100_000) },
      { name: '200k [[ ', cmd: '[[ '.repeat(66_667) },
      { name: '200k backtick', cmd: '`'.repeat(200_000) },
      { name: '200k <(', cmd: '<('.repeat(100_000) },
      {
        name: '200k open( heredoc',
        cmd: `python3 - <<'EOF'\n${'open('.repeat(40_000)}\nEOF`,
      },
      {
        name: '200k segments in $(...)',
        cmd: `echo $(${'a;'.repeat(100_000)})`,
      },
    ])('finishes $name in linear time without throwing', ({ cmd }) => {
      const start = Date.now();
      const res = classifyShellCommand(cmd, cwd);
      const elapsedMs = Date.now() - start;

      // A slow CI runner needed 1.3 s for the slowest row.
      expect(elapsedMs).toBeLessThan(5000);
      expect(res.commit).not.toBe('plain');
    });

    it('classifies a 200,000-character valid command quickly without backtracking', () => {
      const longArg = 'a'.repeat(200_000);
      const cmd = `echo "${longArg}" > libs/x/out.ts`;
      const start = Date.now();
      const res = classifyShellCommand(cmd, cwd);
      const elapsedMs = Date.now() - start;

      expect(res.writes).toEqual([{ target: 'libs/x/out.ts', cwd, lines: 20 }]);
      expect(res.uncounted).toBeNull();
      expect(elapsedMs).toBeLessThan(5000);
    });
  });

  describe('conditionals, nested shells, arrays/case, command prefixes, xargs/find, process sub', () => {
    it('treats < and > inside [[ ... ]] and (( ... )) as comparisons, while keeping [ ... ] redirects', () => {
      expect(classifyShellCommand('[[ a > b ]] && echo y', cwd)).toEqual({
        writes: [],
        uncounted: null,
        finishesConflict: false,
        commit: 'none',
      });
      expect(
        classifyShellCommand(
          '(( a > b )) && for (( i = 0; i < 10; i++ )); do echo $i; done',
          cwd,
        ),
      ).toEqual({
        writes: [],
        uncounted: null,
        finishesConflict: false,
        commit: 'none',
      });
      expect(classifyShellCommand('[ a > b ]', cwd).writes).toEqual([
        { target: 'b', cwd, lines: 20 },
      ]);
      expect(
        classifyShellCommand('[[ $(touch inner.ts) == ok ]]', cwd).writes,
      ).toEqual([{ target: 'inner.ts', cwd, lines: 1 }]);
    });

    it('parses bash array assignments and case ... in ... esac statements', () => {
      expect(classifyShellCommand('F=(a b); git commit -m x', cwd)).toEqual({
        writes: [],
        uncounted: null,
        finishesConflict: false,
        commit: 'plain',
      });
      expect(
        classifyShellCommand(
          'case "$x" in a) touch a.ts ;; b) git commit -m ok ;; esac',
          cwd,
        ),
      ).toEqual({
        writes: [{ target: 'a.ts', cwd, lines: 1 }],
        uncounted: null,
        finishesConflict: false,
        commit: 'masked',
      });
      expect(
        classifyShellCommand(
          'case "$x" in a) echo hi ;; esac; git commit -m x',
          cwd,
        ),
      ).toEqual({
        writes: [],
        uncounted: null,
        finishesConflict: false,
        commit: 'plain',
      });
      expect(
        classifyShellCommand('case a in (a) (cd w && git push) ;; esac', cwd),
      ).toEqual({
        writes: [],
        uncounted: null,
        finishesConflict: false,
        commit: 'none',
      });
    });

    it('recursively classifies bash|sh|zsh|dash -c, -lc, and heredoc stdin scripts', () => {
      expect(
        classifyShellCommand('bash -c "echo hi > libs/a.ts"', cwd),
      ).toEqual({
        writes: [{ target: 'libs/a.ts', cwd, lines: 20 }],
        uncounted: null,
        finishesConflict: false,
        commit: 'none',
      });
      expect(
        classifyShellCommand("bash <<'EOF'\ncat > libs/a.ts\nEOF", cwd).writes,
      ).toEqual([{ target: 'libs/a.ts', cwd, lines: 20 }]);
      expect(
        classifyShellCommand("bash -s arg1 <<'EOF'\ncat > libs/a.ts\nEOF", cwd)
          .writes,
      ).toEqual([{ target: 'libs/a.ts', cwd, lines: 20 }]);
      expect(
        classifyShellCommand("cat <<'EOF' | bash\ncat > libs/a.ts\nEOF", cwd)
          .writes,
      ).toEqual([{ target: 'libs/a.ts', cwd, lines: 20 }]);
      expect(
        classifyShellCommand(
          `sh -lc "cd sub && sed -i 's/a/b/' a.ts" && touch outer.ts`,
          cwd,
        ).writes,
      ).toEqual([
        { target: 'a.ts', cwd: '/repo/sub', lines: 1 },
        { target: 'outer.ts', cwd: '/repo', lines: 1 },
      ]);
      expect(classifyShellCommand('zsh -ec "touch z.ts"', cwd).writes).toEqual([
        { target: 'z.ts', cwd, lines: 1 },
      ]);
      expect(classifyShellCommand('dash -c "touch d.ts"', cwd).writes).toEqual([
        { target: 'd.ts', cwd, lines: 1 },
      ]);
      expect(classifyShellCommand('bash -c "$CMD"', cwd).uncounted).toBe(
        'unparsed',
      );
      expect(
        classifyShellCommand('bash -c "echo $FOO > libs/a.ts"', cwd).uncounted,
      ).toBe('unparsed');
      expect(classifyShellCommand("bash -c 'echo $FOO'", cwd)).toEqual({
        writes: [],
        uncounted: null,
        finishesConflict: false,
        commit: 'none',
      });

      const deepCmd =
        'bash -c \'sh -c "zsh -c \\"dash -c \\\\\\"bash -c \\\\\\\\\\\\\\"sh -c \\\\\\\\\\\\\\\\\\\\\\\\\\\\\\"echo hi > a.ts\\\\\\\\\\\\\\\\\\\\\\\\\\\\\\"\\\\\\\\\\\\\\"\\\\\\"\\""\'';
      expect(classifyShellCommand(deepCmd, cwd).uncounted).toBe('unparsed');
    });

    it('skips sudo, env, command, nohup, time, nice, and timeout prefixes', () => {
      expect(classifyShellCommand('sudo tee libs/a.ts <<< "x"', cwd)).toEqual({
        writes: [{ target: 'libs/a.ts', cwd, lines: 20 }],
        uncounted: null,
        finishesConflict: false,
        commit: 'none',
      });
      expect(
        classifyShellCommand(
          'sudo -u root env FOO=1 timeout -s TERM 10 nice -n 5 nohup time -p command tee libs/b.ts',
          cwd,
        ).writes,
      ).toEqual([{ target: 'libs/b.ts', cwd, lines: 20 }]);
      expect(
        classifyShellCommand("timeout 30 sed -i 's/a/b/' libs/c.ts", cwd)
          .writes,
      ).toEqual([{ target: 'libs/c.ts', cwd, lines: 1 }]);
    });

    it('marks write commands fed by xargs or find -exec as unparsed while keeping grep as no write', () => {
      expect(
        classifyShellCommand('ls *.ts | xargs sed -i s/a/b/', cwd),
      ).toEqual({
        writes: [],
        uncounted: 'unparsed',
        finishesConflict: false,
        commit: 'none',
      });
      expect(
        classifyShellCommand(
          "find . -name '*.ts' -exec sed -i 's/a/b/' {} +",
          cwd,
        ),
      ).toEqual({
        writes: [],
        uncounted: 'unparsed',
        finishesConflict: false,
        commit: 'none',
      });
      expect(
        classifyShellCommand('xargs -I{} cp {} /tmp/bak/', cwd).uncounted,
      ).toBe('unparsed');
      expect(classifyShellCommand('xargs grep x', cwd)).toEqual({
        writes: [],
        uncounted: null,
        finishesConflict: false,
        commit: 'none',
      });
      expect(
        classifyShellCommand("find . -name '*.ts' -exec grep x {} +", cwd),
      ).toEqual({
        writes: [],
        uncounted: null,
        finishesConflict: false,
        commit: 'none',
      });
    });

    it('classifies process substitution contents without treating <(...) as a write', () => {
      expect(classifyShellCommand('diff <(ls a) <(ls b)', cwd)).toEqual({
        writes: [],
        uncounted: null,
        finishesConflict: false,
        commit: 'none',
      });
      expect(classifyShellCommand('diff <(touch a.ts) <(ls b)', cwd)).toEqual({
        writes: [{ target: 'a.ts', cwd, lines: 1 }],
        uncounted: null,
        finishesConflict: false,
        commit: 'none',
      });
      expect(classifyShellCommand('echo hi | tee >(cat > a.ts)', cwd)).toEqual({
        writes: [{ target: 'a.ts', cwd, lines: 20 }],
        uncounted: null,
        finishesConflict: false,
        commit: 'none',
      });
    });
  });
});
