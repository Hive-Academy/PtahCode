# Code logic re-review

PR #1591, commit `1555c5c25b4b51dcdb61c74773e08c169b6d980a`.

## Defects

1. **Serious — retirement can still lose to an enqueue already in progress (prior finding 3).** The late checks in `libs/backend/cli-agent-runtime/src/lib/cli-agents/lane-completion-notifier.service.ts:847` and `libs/backend/cli-agent-runtime/src/lib/cli-agents/lane-completion-notifier.service.ts:1064` cover the checkpoint and satisfaction lookup. Both then call ordinary enqueue. The store awaits restore, pruning, and the body write before inserting the row (`libs/backend/cli-agent-runtime/src/lib/cli-agents/parent-delivery/parent-envelope-store.service.ts:190`, `:197`, `:228`). Pause the body write, retire the lane, and resume the write. Retirement's in-memory list snapshot at notifier line 599 misses the row, and the drainer accepts it once enqueue resolves (`libs/backend/cli-agent-runtime/src/lib/cli-agents/parent-delivery/parent-delivery-drainer.service.ts:179`). Coordinate retirement with indexing and dispatch. The added tests pause before enqueue and leave this interleaving uncovered.

2. **Serious — an outbox-only completion can still survive retirement and replay after restart (prior finding 2).** Successful consumption during replay writes a cancellation key and removes the outbox entry. However, `retire()` itself only clears memory and cancels indexed rows (`libs/backend/cli-agent-runtime/src/lib/cli-agents/lane-completion-notifier.service.ts:587`). A restart or eviction before the first retired replay preserves the original gap. The new restart test explicitly calls replay before recreating the notifier (`libs/backend/cli-agent-runtime/src/lib/cli-agents/lane-completion-durability.integration.spec.ts:336`). Even if replay runs, a failed cancellation-key write logs and returns before removal (`libs/backend/cli-agent-runtime/src/lib/cli-agents/parent-delivery/parent-envelope-store.service.ts:493`). The notifier also catches thrown consume failures and returns `already-signalled`, so the outbox loop does not report unfinished work to the retry scheduler (`libs/backend/cli-agent-runtime/src/lib/cli-agents/lane-completion-notifier.service.ts:987`, `:1014`, `:1087`). Persist retirement for outbox-only work and propagate failed cancellation writes into retry.

3. **Moderate — the POSIX folder-prefix check can still select a different file (prior finding 4).** With workspace `/ws`, relative task folder `reports`, and entry `reports\out.md`, the prefix check splits the literal backslash and resolves `/ws/reports\out.md`, skipping the task folder for a single POSIX filename. The same mismatch applies to a leading-backslash spelling such as `\reports\out.md`. Use the selected platform's separators for prefix detection (`libs/backend/cli-agent-runtime/src/lib/cli-agents/lane-completion-notifier.service.ts:224`, `:254`). The raw absoluteness check does fix backslash UNC, backslash drive-absolute, and leading-backslash classification on POSIX. The documented “one opaque segment” rule still fails for `C:/task/out.md`, which becomes nested segments under the task folder. Slash UNC `//server/share/out.md` is absolute in both grammars and resolves to local `/server/share/out.md` on POSIX. Specify that ambiguity if the caller needs foreign UNC intent preserved. On Win32, native drive and UNC paths keep their roots, and drive-relative `C:out.md` takes the relative branch and can select a different drive from the supplied base.

## No defect

- Prior finding 1 is closed. HTTP validates the required lane ID and optional non-coercing boolean before calling stop. The string `"false"` is rejected, while boolean `false` and omission leave retirement off. The namespace forwards the parsed options to the manager (`libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-core/protocol-dispatcher.ts:773`, `:1963`, `libs/backend/vscode-lm-tools/src/lib/code-execution/namespace-builders/agent-namespace.builder.ts:972`, `libs/backend/cli-agent-runtime/src/lib/cli-agents/agent-process-manager.service.ts:3756`).

## Verdict

**REVISE (6/10).** The HTTP fix closes its finding. Retirement still needs durable cancellation and coordination with in-flight delivery, and POSIX prefix detection needs native separator semantics.

## Verification

Read the requested `git show`, traced HTTP stop through the namespace and manager, followed signal and replay through store admission, outbox consumption, and retry scheduling, and inspected the added fixtures. Checked path classification and resolution directly with Node's `path.posix` and `path.win32`. Jest was not run.

