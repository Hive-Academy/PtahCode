# Context

## Problem

A CLI lane completion that targets a Claude parent chat session is not delivered when the parent's
SDK stream has ended. The envelope stays `pending` with `waitingReason: parent-offline` until the
user sends a message. Evidence: `D:\projects\PtahCode\.ptah\tmp\lane-completion-delivery-investigation.md`.

## Gate 0.1

- Preference source: no stored preference (memory search found none). Mode: `enabled`. Approval: `lane-review`.
- `ptah_agent_list` (2026-11-30): codex installed, confirmed room. antigravity installed, limit
  unknown (aged). opencode installed, no usage source. grok and Kimi Code AT LIMIT. claude CLI disabled.
- Route `c7bed128-87d5-4270-b1c4-b689f1403baa`: research -> codex, implement -> codex (gpt-6.2-sol,
  low), review -> antigravity (gemini-4-neon-high, low), tests -> codex. Source: ranking.

## Validated design

The proposed fix is sound. `ChatSessionService.recoverAfterWatchdogStop`
(`libs/backend/rpc-handlers/src/lib/chat/session/chat-session.service.ts:3056`) already resumes a
session without a user message. It uses the activation gate with owner `recovery`, a
`RecoveryWatch` that a user activation marks, and `followUpQueue.stoppedSince`. The new activation
uses the same guards, but sends no prompt: the drainer sends the completion through its claim path.

### Port contract (cli-agent-runtime, host-neutral)

File: `libs/backend/cli-agent-runtime/src/lib/cli-agents/parent-delivery/parent-activation-host.port.ts`

```ts
export type ParentActivationDeclineReason =
  | 'not-owned'          // no open chat tab of this host owns the session
  | 'stopped'            // user stop, tab close or delete at or after the stream end
  | 'no-clean-end'       // no recorded stream end, or the stream did not end cleanly
  | 'unsupported-runtime'// not a canonical Claude parent
  | 'user-active'        // a user activation owns the session now
  | 'resume-failed';
export type ParentActivationResult =
  | { readonly activated: true }
  | { readonly activated: false; readonly reason: ParentActivationDeclineReason; readonly detail?: string };
export interface IParentActivationHost {
  activateParentForDelivery(input: {
    readonly parentSessionId: string;
    readonly deliveryId: string;
  }): Promise<ParentActivationResult>;
}
```

Token: `CLI_AGENT_RUNTIME_TOKENS.PARENT_ACTIVATION_HOST = Symbol.for('ParentActivationHost')`.
Both are exported from the `cli-agent-runtime` public entry point. `activated: true` means the
session is live now (resumed by this call or already live).

### Batches

- A (cli-agent-runtime): port, token, drainer offline branch, drainer unit tests.
- B (rpc-handlers + Electron registration): host implementation, stream-end record, Electron DI
  registration, integration regression tests.
- R (research, read-only): why the parent stream ended cleanly at 15:37:27 UTC.
