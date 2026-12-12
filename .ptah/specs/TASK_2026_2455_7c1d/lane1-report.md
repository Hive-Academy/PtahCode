# Lane 1 — Command Center voice

## Batch A

Exported CommandCenterVoicePresence and added the read-only presence signal, publication, control registration with identity-safe removal, Stop and output Mute. Existing root tracking is unchanged. Three Jest tests passed. The batch-a.done marker and API report were delivered.

## Batch B

The root voice service owns capture, playback, workspace binding, turn tracking, pending prompts, terminal visibility and teardown. Delegated-work narration continues off the page through the shared projection. The page retains presentation. Page destruction abandons held talk and preserves active voice. Re-entry preserves the marked session and current mode. The harness counts independent visibility registrations.

## Decisions

- C7 and updated D7 supersede the earlier page-only narration decision. The root service owns the projection, status context, narrator updates and coarse clock. The controller delegates both signals. The shared activity gate releases the clock and stops reading projection inputs when the page is closed and voice is off. This is reversible by moving ownership back to the page, which would stop background updates.
- Confirmed root providers in tab-manager.service.ts line 231, chat.store.ts line 72, session-liveness.registry.ts line 26 and agent-monitor.store.ts line 911. C8 verification against the pre-edit copies confirmed only the following changes.
  - In `command-center-projection.source.ts`, removed the page-scope ESLint suppression at original line 57 and replaced `@Injectable()` at original line 58 with `@Injectable({ providedIn: 'root' })` at current line 57. All projection logic is unchanged.
  - In `command-center-projection.source.spec.ts`, removed only the explicit `CommandCenterProjectionSource,` provider entries at original lines 48, 231, 346 and 444 so TestBed uses the root provider.
  - Lane 1 left `model/work-*.ts` untouched. The coordinator owns rebase and conflict resolution.
- A1 confirmed. The loop acquires the lock after assigning capture. releaseDevice clears the capture and calls stopVoiceLocally before awaiting capture.stop. A missing capture means the lock was never acquired or already released. A second defensive release is unnecessary.
- A2 confirmed. StatusNarrator.observe lines 48–52 seed the first rooted observation and return. The existing after-clear test starts at line 167. Inactive re-entry resets narration for a silent baseline. Active re-entry preserves the continuous baseline and avoids repeated updates.
- Publish initial presence in the capture callback before Angular effects flush, including push-to-talk. The effect keeps presence current thereafter. An already bound session changing within a tab ends voice. Initial session assignment on a fresh tab is allowed.
- Removed obsolete page.exit teardown calls at fixture destruction in four integration specs. The explicit session identity test now calls service.endVoice. No teardown shim is retained.

## Files changed

- /home/abdo/projects/PtahCode/.claude-worktrees/feat-command-center-voice-background-3ffd2b75f2a7/libs/frontend/chat-state/src/lib/command-center-voice-session.service.ts
- /home/abdo/projects/PtahCode/.claude-worktrees/feat-command-center-voice-background-3ffd2b75f2a7/libs/frontend/chat-state/src/lib/command-center-voice-session.service.spec.ts
- /home/abdo/projects/PtahCode/.claude-worktrees/feat-command-center-voice-background-3ffd2b75f2a7/libs/frontend/chat-state/src/index.ts
- /home/abdo/projects/PtahCode/.claude-worktrees/feat-command-center-voice-background-3ffd2b75f2a7/libs/frontend/command-center/src/lib/components/command-center-page.controller.ts
- /home/abdo/projects/PtahCode/.claude-worktrees/feat-command-center-voice-background-3ffd2b75f2a7/libs/frontend/command-center/src/lib/components/command-center-page.component.ts
- /home/abdo/projects/PtahCode/.claude-worktrees/feat-command-center-voice-background-3ffd2b75f2a7/libs/frontend/command-center/src/lib/voice/command-voice-loop.ts
- /home/abdo/projects/PtahCode/.claude-worktrees/feat-command-center-voice-background-3ffd2b75f2a7/libs/frontend/command-center/src/lib/model/command-center.store.ts
- /home/abdo/projects/PtahCode/.claude-worktrees/feat-command-center-voice-background-3ffd2b75f2a7/libs/frontend/command-center/src/lib/model/session-coordinator.ts
- /home/abdo/projects/PtahCode/.claude-worktrees/feat-command-center-voice-background-3ffd2b75f2a7/libs/frontend/command-center/src/lib/integration/integration-harness.testing.ts
- /home/abdo/projects/PtahCode/.claude-worktrees/feat-command-center-voice-background-3ffd2b75f2a7/libs/frontend/command-center/src/lib/components/command-center-page.controller.spec.ts
- /home/abdo/projects/PtahCode/.claude-worktrees/feat-command-center-voice-background-3ffd2b75f2a7/libs/frontend/command-center/src/lib/components/command-center-page.component.spec.ts
- /home/abdo/projects/PtahCode/.claude-worktrees/feat-command-center-voice-background-3ffd2b75f2a7/libs/frontend/command-center/src/lib/voice/command-voice-loop.spec.ts
- /home/abdo/projects/PtahCode/.claude-worktrees/feat-command-center-voice-background-3ffd2b75f2a7/libs/frontend/command-center/src/lib/model/command-center.store.spec.ts
- /home/abdo/projects/PtahCode/.claude-worktrees/feat-command-center-voice-background-3ffd2b75f2a7/libs/frontend/command-center/src/lib/integration/voice-turn-loop.spec.ts
- /home/abdo/projects/PtahCode/.claude-worktrees/feat-command-center-voice-background-3ffd2b75f2a7/libs/frontend/command-center/src/lib/integration/session-identity-and-lock.spec.ts
- /home/abdo/projects/PtahCode/.claude-worktrees/feat-command-center-voice-background-3ffd2b75f2a7/libs/frontend/command-center/src/lib/integration/failure-and-fallback.spec.ts
- /home/abdo/projects/PtahCode/.claude-worktrees/feat-command-center-voice-background-3ffd2b75f2a7/libs/frontend/command-center/src/lib/integration/delegation-and-status.spec.ts
- /home/abdo/projects/PtahCode/.claude-worktrees/feat-command-center-voice-background-3ffd2b75f2a7/libs/frontend/command-center/src/lib/voice/command-center-voice.service.ts
- /home/abdo/projects/PtahCode/.claude-worktrees/feat-command-center-voice-background-3ffd2b75f2a7/libs/frontend/command-center/src/lib/voice/command-center-voice.service.spec.ts

- /home/abdo/projects/PtahCode/.claude-worktrees/feat-command-center-voice-background-3ffd2b75f2a7/libs/frontend/command-center/src/lib/components/command-center-projection.source.ts
- /home/abdo/projects/PtahCode/.claude-worktrees/feat-command-center-voice-background-3ffd2b75f2a7/libs/frontend/command-center/src/lib/components/command-center-projection.source.spec.ts

## Verification

The page spec now supplies complete resize observer entries using DOMRect. The 72 page tests passed again after this fixture correction.

- Passed 3 tests in one suite. `npx jest --config libs/frontend/chat-state/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/frontend/chat-state/src/lib/command-center-voice-session.service.spec.ts`
- After C7, passed 286 tests in eleven suites, including 15 root service tests. The new coverage verifies off-page synthesis and playback, shared projection identity, unchanged nodes while idle, clock release and inactive re-entry. `npx jest --config libs/frontend/command-center/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/frontend/command-center/src/lib/components/command-center-page.controller.spec.ts libs/frontend/command-center/src/lib/components/command-center-page.component.spec.ts libs/frontend/command-center/src/lib/voice/command-voice-loop.spec.ts libs/frontend/command-center/src/lib/model/command-center.store.spec.ts libs/frontend/command-center/src/lib/integration/voice-turn-loop.spec.ts libs/frontend/command-center/src/lib/integration/session-identity-and-lock.spec.ts libs/frontend/command-center/src/lib/integration/failure-and-fallback.spec.ts libs/frontend/command-center/src/lib/integration/delegation-and-status.spec.ts libs/frontend/command-center/src/lib/voice/command-center-voice.service.spec.ts libs/frontend/command-center/src/lib/integration/accessibility-list.spec.ts libs/frontend/command-center/src/lib/components/command-center-projection.source.spec.ts`
- Passed 72 tests on the page rerun. `npx jest --config libs/frontend/command-center/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/frontend/command-center/src/lib/components/command-center-page.component.spec.ts`
- Passed `npx tsc --noEmit --project libs/frontend/chat-state/tsconfig.lib.json`
- Passed `npx eslint libs/frontend/chat-state/src/lib/command-center-voice-session.service.ts libs/frontend/chat-state/src/lib/command-center-voice-session.service.spec.ts libs/frontend/chat-state/src/index.ts`
- Chat-state diagnostics reported no requested-file errors and 27 sibling errors.
- Passed `npx tsc --noEmit --project libs/frontend/command-center/tsconfig.lib.json`
- Passed with one max-lines warning in command-voice-loop.ts. `npx eslint libs/frontend/command-center/src/lib/components/command-center-page.controller.ts libs/frontend/command-center/src/lib/components/command-center-page.component.ts libs/frontend/command-center/src/lib/voice/command-voice-loop.ts libs/frontend/command-center/src/lib/model/command-center.store.ts libs/frontend/command-center/src/lib/model/session-coordinator.ts libs/frontend/command-center/src/lib/integration/integration-harness.testing.ts libs/frontend/command-center/src/lib/components/command-center-page.controller.spec.ts libs/frontend/command-center/src/lib/components/command-center-page.component.spec.ts libs/frontend/command-center/src/lib/voice/command-voice-loop.spec.ts libs/frontend/command-center/src/lib/model/command-center.store.spec.ts libs/frontend/command-center/src/lib/integration/voice-turn-loop.spec.ts libs/frontend/command-center/src/lib/integration/session-identity-and-lock.spec.ts libs/frontend/command-center/src/lib/integration/failure-and-fallback.spec.ts libs/frontend/command-center/src/lib/integration/delegation-and-status.spec.ts libs/frontend/command-center/src/lib/voice/command-center-voice.service.ts libs/frontend/command-center/src/lib/voice/command-center-voice.service.spec.ts`
- The module boundary rule was skipped in both ESLint runs because the Nx project graph was unavailable.
- Failed `npx tsc --noEmit --project libs/frontend/command-center/tsconfig.spec.json` with 17 errors outside the changed files. Six are scene test type errors. Eleven involve the ES2016 target, a regex flag and BigInt literals in transcript-noise, shared and worker-protocol. See .ptah/tmp/l1-last-ts.log.
- Final Command Center ptah_get_diagnostics returned zero requested-file errors and 15 sibling errors.
- No Electron or OS microphone check was performed. Tests simulate device and playback boundaries. No shell changes or git operations.
- C7 ESLint rerun passed. `npx eslint libs/frontend/command-center/src/lib/components/command-center-page.controller.ts libs/frontend/command-center/src/lib/components/command-center-page.controller.spec.ts libs/frontend/command-center/src/lib/components/command-center-page.component.ts libs/frontend/command-center/src/lib/integration/integration-harness.testing.ts libs/frontend/command-center/src/lib/components/command-center-projection.source.ts libs/frontend/command-center/src/lib/components/command-center-projection.source.spec.ts libs/frontend/command-center/src/lib/voice/command-center-voice.service.ts libs/frontend/command-center/src/lib/voice/command-center-voice.service.spec.ts`
