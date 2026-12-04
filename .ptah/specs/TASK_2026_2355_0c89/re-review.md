# Re-review: Moderate 1 (TASK_2026_2355_0c89)

Verdict: APPROVED. Scope: `git show d6a4e5b51` hunks for `agent-process-manager.service.ts`, its spec and the envelope snapshot. No tests were run.

1. Moderate 1 is fixed with no new defect.
   - `agent-process-manager.service.ts:2111-2118` sets `not-configured` only when `!mcp?.expectsMcp`.
   - For an expecting lane the chain is `no-port`, then `no-credential`, then `config-write-failed`, each through `warnMcp`, which sets `not-attached`.
   - A lane with a port, a token and no probe falls through all branches, so `mcpAttachment` stays unset. The envelope prints "status unavailable".
   - With a probe, the state becomes `attached` via `clearWarning` (line 2140) or `not-attached` via `warnUnattached`.
   - `missingCredential` is computed from `laneMcpCapability` hoisted out of the `try` (line 1521), so it is in scope at the `trackSdkHandle` call. I found no problem with the hoist.

2. The `tracked.info = {...}` copy is safe.
   - Every later write to `tracked.info.*` re-reads `tracked.info` at call time: lines 2196, 3015, 3058, 3089 and 4659. None holds a stale reference, so no concurrent field write is dropped.
   - The `info` parameter of `trackSdkHandle` is used only before `tracked` is built (about lines 1913-2010). No closure captures it afterwards.
   - The `this.agents.get(agentId) !== tracked` checks (lines 2084 and 2138) compare the `tracked` object, not `info`. Replacing `tracked.info` does not affect them.
   - The copy-on-write pattern matches the surrounding code (lines 576, 848, 2020).

3. The snapshot change is the intended single line.
   - `lane-completion-envelope.spec.ts.snap` gains one line, `MCP attachment: status unavailable.`, in the "repeat-call" block.
   - That block's fixture has no `mcpAttachment`. The envelope change is in `lane-completion-envelope.ts`, and an 8-line spec was added in `lane-completion-envelope.spec.ts`.

4. The new spec asserts the right thing, with one gap.
   - It checks that `getStatus` has neither `mcpAttachment` nor `mcpAttachmentWarning` for `expectsMcp: true` with `mcpPort: 51820` and no probe.
   - It goes through `spawnFromSdkHandle`, which does not pass `missingCredential`. The "token present" part of the scenario is therefore implicit.
   - The assertion still pins the fixed behaviour: no label when the state cannot be verified.

Findings:
- Minor, `agent-process-manager.service.spec.ts` (new spec): it does not exercise token issuance. Optionally use the `spawn()` path with `mcpCredentials` and no `attachmentProbe` to cover the token-plus-port case literally. This is not blocking.
