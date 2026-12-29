# TASK_2026_2593_c4d5: reduce memory use of local Jest runs

## Request

The user reports 15-20 GB of memory use with 4-7 open sessions and wants a free
solution (no Nx Cloud). Implementation: Codex lanes. Review: Gemini (Antigravity lane).
The GPU fixes and the main-process memory/stall work are separate, later tasks.

## Evidence (23 December 2026, Ptah v2.1.4, Linux)

- 13:38 sample: 15.5 GB PSS in total; 9.7 GB of it was Jest and Nx.
- 14:31 sample: the Ptah app group held 20.5 GB without inactive file cache;
  6.8 GB of that was shared memory, mostly the Jest cache.
- `/tmp` is a tmpfs, and Jest's default cache is `/tmp/jest_rs` (5.5 GB, all in RAM).
- No backend spec tsconfig sets `isolatedModules`, so ts-jest type-checks the import
  graph in each worker. Frontend spec tsconfigs already set it.
- 12 specs per project, `--runInBand`, peak RSS of the process, all tests passed:

| Project         | Pass | Now              | isolatedModules  |
| --------------- | ---- | ---------------- | ---------------- |
| rpc-handlers    | cold | 2980 MB / 42.7 s | 1344 MB / 10.5 s |
| rpc-handlers    | warm | 1885 MB / 6.4 s  | 892 MB / 2.9 s   |
| vscode-lm-tools | cold | 4210 MB / 55.6 s | 3626 MB / 34.3 s |
| vscode-lm-tools | warm | 3542 MB / 20.7 s | 3122 MB / 15.3 s |

## Decisions

1. Jest cache goes to the disk, shared by all worktrees, with an override variable.
   A reboot no longer clears it, so old files are pruned.
2. `isolatedModules` goes in each backend `tsconfig.spec.json`, the pattern that the
   frontend already uses.
3. ts-jest then stops type-checking specs. A separate cached `typecheck-spec` target
   runs in pull-request CI, so local `typecheck` does not become heavier.
4. Default verify slots go from 3 to 2. Lanes run Jest through
   `node scripts/verify.mjs --exec`, so direct runs also take a slot.
5. `vscode-lm-tools` stays above 3 GB. Its second cause is investigated after batch B.

## Batches

- A (Codex): jest.preset.js, verify scripts and their tests, CLAUDE.md.
- B (Codex): backend tsconfig.spec.json, project.json targets, nx.json, ci.yml.
- C: vscode-lm-tools investigation.
- Review: Gemini, on the complete diff, before the first push.
