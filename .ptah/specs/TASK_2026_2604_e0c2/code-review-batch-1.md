# Code review: batches 1.1, 1.2, 1.3, 1.6

Reviewed-Run: 43a3fd3e-ea14-4e22-bcde-0e2eeaa4be0b
Reviewed-Run: 76b5682a-cbb6-43b9-a430-ac0f7f0b95db
Reviewed-Run: fe9d38ec-7ce2-43dd-abee-e480af721b57
Reviewed-Run: 82bb8b65-879f-46b4-94f1-a28c23eff47a
Reviewed-Run: aa687960-b6dc-46c4-9764-21faa9df74e0
Reviewed-Run: 4123df85-ec3d-423a-9f4b-89c33e659e80

Verdict: REVISE (round 2: 0 Blocking, 1 Serious, 7 Minor open; round 1 was 2 Blocking, 8 Serious, 12 Minor)

Method: all source files read in full; about 80 commands run through `classifyShellCommand`; a temporary repository for `resolveWriteTarget`; the state machine and the service (with stubbed DI tokens) run on `npx tsx`. Results marked "read" were not run. No jest, `tsc` or lint was run. Windows behaviour was checked only with `path.win32` on Linux.

Files: SWC = `libs/backend/agent-sdk/src/lib/delegate-first/shell-write-classifier.ts`; WT = `write-target.ts`; ST = `delegate-first-state.ts`; SVC = `delegate-first.service.ts` (same folder).

## Blocking

### 1. Copy into `.ptah/specs/` or `.ptah/tmp/` is a counted write

- WT:26-28 (`rel === ''` returns `false`), WT:196, WT:216-224; SWC:1143-1146.
- Input: `cp -r .ptah/specs/T .claude-worktrees/x/.ptah/specs/` or `cp /tmp/a.log .ptah/tmp/`. The classifier emits the directory as target. `resolveWriteTarget('.ptah/tmp/')` gives `exemption: null`.
- Result: a task-document copy uses the budget and is refused when the small edit is used. CLAUDE.md prescribes this copy ("Recovery only").
- Same cause, opposite result: `cp /tmp/draft.ts .` in the root of a main checkout gives `outside-repository`, because the walk starts at the parent of the root. The write is not counted.
- Fix: (a) for the specs and tmp checks, also accept the directory itself (`path.relative(...) === ''`). (b) Call `findGitContext(resolvedTarget)`, not `findGitContext(path.dirname(resolvedTarget))`; for a file, `<file>/.git` fails and the walk goes up. Add tests for `.ptah/tmp/`, `.ptah/specs/`, `.`, and a worktree root.

### 2. `~` is not expanded, so a write in the home folder is a write in the repository

- SWC:861-883 (`addTargetWord`), SWC:1104-1118 (`linesForSource`). Only `handleCd` (SWC:979) knows `~`.
- Input: `cat > ~/notes.md <<'EOF'` (60 lines); `npm test 2>&1 | tee ~/x.log`. Result: targets `~/notes.md` and `~/x.log`, resolved to `<repo>/~/notes.md`, `exemption: null`. The first is refused, the second uses 20 lines.
- Fix: one helper used by `addTargetWord`, `linesForSource` and `handleCd`. For a word that starts with an unquoted `~`: `~` or `~/...` becomes `path.join(os.homedir(), rest)`; `~user` becomes unparsed. Do not mark all of `~` as unparsed: repositories are often below the home folder.

## Serious

### 3. Perl options are misread: read commands are writes, and a one-file edit is two files

- SWC:1337-1356.
- `perl -MList::Util=sum -ne 'print sum(1)' libs/a.ts` and `perl -Mstrict -ne 'print' a.ts b.ts` (reads only): writes to `print` and to each file, because `-MList::Util` contains `i`.
- `perl -i -pe 's/a/b/' libs/a.ts` (a usual form): writes `["s/a/b/", "libs/a.ts"]`. This is two files, so it is refused as `second-file`. `-i -0pe` is the same.
- Fix: test in-place only on option clusters that do not start with `-M`, `-m` or `-I`. When a cluster ends with `e` or `E`, consume the next word as script so that it does not enter `positional`. The callback of `collectPositional` can return `true` for "skip the next word". Tests: the three commands above.

### 4. PowerShell commands are parsed as bash

- SWC:404-408 (backslash is an escape). Plan section 2 counts `PowerShell` with this classifier.
- Input: `npm run verify > .ptah\tmp\a.log` or `... | Out-File -FilePath .ptah\tmp\v.log`. Result: targets `.ptahtmpa.log` and `.ptahtmpv.log`, `exemption: null`. An exempt log is counted. `Set-Content libs\a.ts` counts a wrong file name.
- Fix: add an optional parameter `shell: 'bash' | 'powershell' = 'bash'`, which the batch 1.4 hook sets from the tool name. In PowerShell mode a backslash is a literal character. Parsing errors stay `unparsed`.

### 5. The usual Python read-and-replace edit is missed completely

- SWC:1279-1290.
- Input: `python3 - <<'EOF'` with `p = Path('libs/a.ts')`, `s = p.read_text()`, `p.write_text(s.replace('a','b'))`. Result: `writes: []`, `uncounted: null`. The same for `with p.open('w')`, `(Path('libs')/'a.ts').write_text(...)` and `io.open('libs/a.ts','w')`.
- Contract: "other interpreter writes" are `unparsed`.
- Fix: after the loop, when the script matches `/\.(?:write_text|write_bytes)\s*\(/` or `/\.open\s*\(\s*['"][wax]/` and no literal `Path(...)` target explains the match, set `hasUncounted`. Accept `io.open` and `codecs.open` as `open`.

### 6. Other common authored writes are missed completely

All give `writes: []`, `uncounted: null`:

| Input | Place | Fix |
| --- | --- | --- |
| `ruby -e "File.write('libs/a.ts','x')"` | SWC:1367: Ruby gets `-c`; Ruby uses `-e` | Use `-c` only for Python |
| `bash <<'EOF'` with `cat > libs/a.ts`; also `bash -s <<'EOF'` | SWC:1442: only `-c` is read | Without `-c` and script file, parse each heredoc body as a script |
| `eval 'cat > libs/a.ts'` | no handler | `unparsed`, or parse a literal argument |
| `curl -o libs/a.ts URL`, `wget -O`, `rsync -a /tmp/a.ts libs/a.ts`, `awk -i inplace`, `git am x.patch` | no handler | `unparsed`; `git am` beside `git apply` (SWC:1001) |
| `cp --preserve /tmp/a.ts libs/a.ts` | SWC:94-96: the flag consumes the source | Remove `--preserve --sparse --reflink --backup`; GNU accepts values only with `=` |

### 7. `cat <<'EOF' | tee file` counts 20 lines for any content

- SWC:1549-1579. `heredocLines` is only for the same segment.
- Input: `cat <<'EOF' | tee libs/a.ts` with 200 lines. Result: 20 lines, allowed. The same content with `cat >` is refused (table row 10). `{ cat <<'EOF' ... } > libs/a.ts` also gives 20.
- Fix: in `classifySegments`, when the previous connector is `|` or `|&` and the segment has no heredoc, use the heredoc line count of the previous segment. Reset it at every other connector.

### 8. Git Bash paths on Windows are never in the repository

- WT:190; SWC:985 (`handleCd`).
- Input on Windows: `cat > /c/repo/libs/a.ts` or `cd /c/repo && cat > libs/a.ts`. `path.win32.resolve('C:\\repo', '/c/repo/libs/a.ts')` is `C:\c\repo\libs\a.ts`, so the result is `outside-repository` and the write is not counted.
- Fix: on `win32`, change `/^\/([a-zA-Z])(?=\/|$)/` to `$1:` before `path.resolve` and `path.isAbsolute`, for targets, `cd` and `cp` sources. Put the platform in a parameter of a small pure function, so a Linux test can cover it.

### 9. Deleting the saved record of the previous session id is wrong

- SVC:322 (`this.ensurePersistedLoaded().delete(oldSessionId)`).
- A rebind also occurs when a query reports a new id after a fork (`session-registry.service.ts`, comment in `bindRealSessionId`: "A resume with `forkSession` does exactly this"). The old id stays a real session that the user can resume.
- Input (run): `begin('t','child')`; resolve `s1`; resolve `s2` with `previousSessionId: 's1'`; later resume `s1`. Result: storage has only `s2`, and `isActive({ sessionId: 's1' })` is `false`. The child is no longer gated. Its `override` would also be lost.
- The plan says "keep the tab record and move the alias"; it asks for no deletion. The cap of 300 already limits growth.
- Fix: delete line 322. Change `delegate-first.service.spec.ts:253` and `:268`, which assert the defect, to expect `true`.

### 10. `classifyShellCommand` throws on deep or very wide input and is quadratic on interpreter text

- Throw: SWC:303 and SWC:800 (recursion), SWC:305 (`push(...inner.segments)`). `'$('.repeat(20000) + ')'.repeat(20000)` and `echo $(a;a;...)` with 200,000 segments give `RangeError: Maximum call stack size exceeded`.
- Quadratic: SWC:1266-1275. Each unbalanced `open(` scans to the end. A heredoc of 125 KB of `open(` takes 4.1 s, 250 KB takes 16.3 s. The host main process is blocked.
- Fix: pass a depth to `parseShellFrom` and return `ok: false` above 50. Use loops, not spread, for `subCommands`. In `analyzeInterpreterScript`, `break` after the first unbalanced call (`hasUncounted` is already set). Return `unparsed` for a command over 1 MB.

## Minor

11. SWC:1516-1531: `git diff --quiet || git commit -m x` is `plain`. When the left side succeeds, no commit ran, but COMMIT_OK resets the small edit. Fix: `masked` when an earlier connector in the same `&&`/`||` list is `||`. Also treat `git commit --dry-run` as `none`.
12. SWC:810 and 822-825: `case ... in a) ...;; esac` and `F=(a b)` make the full command `unparsed` with `commit: 'none'`. `F=(a b); git commit -m x` loses COMMIT_OK, and a write in such a command uses no budget. Fix: read `name=(...)` with `skipBalanced`; for `case`, accept a `)` after a pattern.
13. WT:148: `fs.open` on a FIFO in the repository does not return (confirmed: the call and process exit hang). Fix: `stat` first, return `false` when it is not a regular file.
14. WT:209-214: when the session root has no git but contains repository `a`, `a/.ptah/specs/x.md` is not exempt. Section 2 uses the git root of the target. Fix: `repoRoot = targetGit?.root ?? resolvedSessionRoot`.
15. ST:285-297 with ST:460: `settledWindows` is in the order of settlement, not of id. Two parallel repair edits in windows 1 and 2 that settle in the order 2, 1 give `[2, 1]`; USER_MESSAGE then keeps window 1 and drops window 2 (confirmed). Fix: in `keepOpenRepairWindows`, select the highest id, as `currentRepairWindow` does.
16. ST:123 and ST:222: COMMIT_OK and LANE_ENDED drop pending small-edit reservations. A 40-line edit that is in flight at COMMIT_OK settles with no use, and a second 40-line edit is allowed (confirmed). The plan releases reservations only at USER_MESSAGE and TURN_ENDED. Fix: keep them; remove `withoutSmallEditReservations`.
17. SVC:430-455: with 300 tab records in memory, a session restored from storage has no tab, so `findEvictionVictim` removes the new record immediately. `noteSpawnFailure('z', 'at-limit')` is then lost: `openReason` is `null` (confirmed). Fix: never select the record that was just added.
18. SVC:408-411, 531-541: `at` stays the creation time after a restore, and an equal record is not saved again. After 300 newer sessions, an old child that is still used loses its record. Fix: use `Date.now()` when a restored session resolves, and save when the stored `at` is more than one day old.
19. Simplicity, SVC (about 110 lines): remove `isValidGateEvent`, `isValidLaneEndedEvent`, `isValidLaneChangesEvent`, `hasValidLaneFacts`, `isValidEditRequest`, `VALID_VERDICTS`, `VALID_LANE_END_RESULTS`, `VALID_SPAWN_CAUSES`, the checks in `begin`, `inherit`, `connectAvailability` and `availabilityWhenFresh`, and `isNonNullObject` (same body as `isObject`). All callers are typed host code, and the hook catches errors. These checks also hide defects: a wrong `EditRequest` is allowed with no log. Keep only the parser of stored data (`parsePersistedEntries`, `parsePersistedEntry`, `isValidKind`, `isValidMode`). `Object.fromEntries(persisted)` in `buildPersistedPayload` is safe for `__proto__`, so `FORBIDDEN_KEYS` can go. Remove the test "never throws on malformed inputs", except the event with `tabId: undefined`.
20. Simplicity, SWC (1,662 lines): split without change of behaviour. Lines 20-61 and 130-845 to `shell-parser.ts` (export `parseShell` and the node types); lines 1177-1328 to `interpreter-write-scan.ts`; the handlers stay. Then remove duplicates:
    - `classifyIndirectCommand` (1457-1502) and `DIRECT_WRITE_COMMANDS` repeat the dispatch of `classifySegments` (1559-1614). Extract one `classifyCommand(words, heredocs, contentLines, ctx)`. The indirect path calls it with a temporary context and changes any write to `hasUncounted`.
    - `skipArithExpr` repeats the balance scan of `skipBalanced`, except for substitutions inside `(( ))`.
    - `UNKNOWN_CONTENT_LINES` (SWC:16) is also in `delegate-first.types.ts:8`. Import it.
    - `wordsSet(...)` at 1023, 1031, 1318 and 1339 builds a set on each call. Make them constants.
21. Tests that do not test their name:
    - `write-target.spec.ts:209` "normalizes mixed forward/backslash separators": the test replaces the backslashes before the call, so it tests nothing. Remove it, or test the Windows function of finding 8.
    - `shell-write-classifier.spec.ts:322-325` (row 14): counts `draftFile`, not the `linesOfFile` path from the classifier. Use `cp ${draftFile} libs/x/a.ts` and count the returned path.
    - `shell-write-classifier.spec.ts:594` "linear-time safety": one quoted string only. Add the inputs of finding 10.
    - `shell-write-classifier.spec.ts:310-320`: only `writes[0]` is resolved, and rows 11 to 15 have no exemption check.
22. SWC:1291-1297: `open('a', encoding='utf8')` (a read) gives `unparsed`, because the second argument is taken as the mode. It is only a wrong number for pull request 3. Fix: ignore a second argument that matches `/^\s*\w+\s*=/`.

## Checked, no finding

- The 21 commands of section 4 give the contract result in the classifier. `git commit` and `gh pr create` with heredoc bodies that contain `>`, apostrophes, backticks and `$(` give no write.
- WT: new files, symlink loops, dangling links, `commondir`, `.ptah/tmpx/a` and `.ptah/tmp/../a` give the correct result.
- Batch 1.6: one callback per completion on each path (no run, failed capture, drain fallback, overlap); a callback that throws does not stop the row (read).
- Setting key, default and DI token agree with the plan (read).
- Identity rules 1 to 4 of section 1 agree with the plan, except finding 9.

## Round 2

Verdict: REVISE. No Blocking item is open. One Serious item is open (R2-1). The seven Minor items do not block.

Method: the earlier inputs and about 40 new commands ran through the classifier; state, service (stubbed DI tokens) and `resolveWriteTarget` ran on `npx tsx`. No jest, `tsc` or lint. SP = `shell-parser.ts`, IWS = `interpreter-write-scan.ts`.

| # | State | Result |
| --- | --- | --- |
| 1 | Closed | `.ptah/tmp/` is `scratch`, `.ptah/specs/` is `task-docs`, `.` in the root is counted |
| 2 | Closed | `~/x` is in the home folder; `'~/x'` is literal; `~root/x` is unparsed |
| 3 | Closed | All six Perl commands are correct |
| 4 | Partly | Backslash paths are correct; here-strings are not (R2-1) |
| 5 | Closed | `p.write_text`, `p.open('w')` and `(Path(..)/'a').write_text` are unparsed; `io.open` is counted |
| 6 | Closed | All rows are counted or unparsed |
| 7 | Closed | `cat <<EOF \| tee` gives 200 lines. `{ ...; } > file` stays at 20 (R2-8) |
| 8 | Closed | `/c/repo/a` becomes `c:/repo/a` on `win32` (function test only, not on Windows) |
| 9 | Closed | `s1` and `s2` are both saved; `s1` is active after a resume in the same tab and after a restart. Correction: my round 1 sequence had an extra `begin('t','chat')`, which hides the result; the lost record in storage was real |
| 10 | Partly | The first inputs are correct (1.25 MB `open(` in 0 ms). Other inputs remain (R2-2, R2-3) |
| 11 | Closed | `\|\| git commit` is `masked`; `--dry-run` is `none` |
| 12 | Closed | `F=(a b)` and `case` are parsed. Remainder in R2-8 |
| 13 | Closed | The FIFO returns `null` immediately |
| 14 | Closed | `a/.ptah/specs/x.md` is `task-docs` |
| 15 | Closed | Window 2 is kept |
| 16 | Closed | The second 40-line edit is refused |
| 17 | Closed | The restored record keeps OPEN |
| 18 | Closed | `at` is refreshed; 50 lookups give no more writes |
| 19 | Closed | The validators are gone (read) |
| 20 | Closed | Split and one `classifyCommand` (read). Remainder in R2-7 |
| 21 | Closed | The tests are changed (read) |
| 22 | Closed | `open('a', encoding='utf8')` is no write |

### Serious

**R2-1. PowerShell here-strings are not parsed, so a commit message or pull-request text can be a counted write.** SP:358-371 and SP:303-356; no code handles `@'` or `@"`.

- Input (PowerShell mode): `git commit -m @'` / `fix: don't > b can't` / `'@`. Result: a write to `b`, 20 lines, no exemption. `gh pr create --body @'` / `- it's a > b, isn't it` / `'@` gives a write to `b,`. The same occurs with `@"` and inner quotes.
- Input: `git commit -m @'` / `fix: don't stop` / `'@`. Result: `unparsed`, `commit: 'none'`, so COMMIT_OK is lost for each message with one apostrophe.
- This is the usual form for a multi-line text in PowerShell. Round 1 had the same defect; finding 4 did not name it.
- Fix: in `readWord`, before `consumeQuotedOrExpansion`: when `shell === 'powershell'`, `ch === '@'`, the next character is `'` or `"`, and a line break follows (`\n` or `\r\n`), find the first later line that starts with the same quote and `@`. Push the text between as one part, set `wasQuoted = true`, and move `state.pos` after the `@`. No closing line: return `ok: false`. For `@"`, set `hasExpansion` when the text contains `$`. Add the three inputs as tests.

### Minor

- **R2-2.** SP:109-141 and `shell-write-classifier.ts:709-728`: `RangeError` still occurs. `skipBalanced` recurses through `readDollarInWord` without a depth (`'$(('.repeat(2000)`, `'${'.repeat(5000)`), and `classifyIndirectCommand` does not increase the depth (`'xargs '.repeat(5000)`, `find -exec find -exec ...`). The hook must catch it, so the effect is an allowed call. Fix: make `depth` in `ScannerState` mutable, increase it on entry to `skipBalanced`, decrease it on exit, and return `false` above `MAX_PARSE_DEPTH`. In `classifyIndirectCommand`, use `ctx.depth + 1` and set `hasUncounted` above `MAX_SHELL_DEPTH`.
- **R2-3.** Quadratic cost remains for artificial input. SP:765-769: `words.every(...)` for each word; `{ ` × 20,000 (40 KB) takes 0.5 s, and 1 MB did not end in about 100 s. Fix: keep a boolean `onlyFlowWords`, reset in `flushSegment`. `isCommitUnmasked`: `git commit -m x && ` × 20,000 takes 1.2 s. Fix: stop the loop over `commitIndexes` after the first `plain`.
- **R2-4.** IWS:138: `lastIndex = balanced.endPos` skips calls inside the arguments. `node -e "db.open(() => { fs.writeFileSync('libs/a.ts', x) })"` gives no write and no `uncounted`. Fix: remove this line; the `break` at IWS:136 already prevents the first quadratic case. Then limit the scan to 1,000 matches and set `hasUncounted` above it.
- **R2-5.** `delegate-first.service.ts:268-288`: `begin(tab,'chat')` without a resolved id (for example a start that failed), then a resume of child `s1` in the same tab, saves `s1` as `chat` (confirmed). The child is no longer gated. The plan rule permits this. Fix: when `isNewSession` is not `true` and a saved record for `realSessionId` exists, use the saved record.
- **R2-6.** `shell-write-classifier.ts:483-517`: options after a Perl script file are read as Perl options. `perl tool.pl -i in.txt` gives a write to `in.txt`. Fix: ignore options after the first positional word when no `-e` was found.
- **R2-7.** `NULL_DEVICES`, `isNullDevice` and `stripExe` are in both IWS:16-35 and `shell-write-classifier.ts:51, 110, 118`. Export them from one file.
- **R2-8.** Small gaps: `cat <<'EOF' | bash` is missed (use the piped heredoc as script, or `unparsed`); `{ cat <<EOF ...; } > file` counts 20 lines; `case a in (a) (cd w && git push) ;; esac` is unparsed; `curl -o /dev/null` is `unparsed` (only a wrong number).

No new wrong refusal was found in bash mode.
