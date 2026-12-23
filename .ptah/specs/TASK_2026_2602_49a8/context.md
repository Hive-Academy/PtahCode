# Harden Command Center scene timing and add missing tests

Follow-up of TASK_2026_2597_4f2c (PR 1997). The final independent review approved that change and reported four Minor items. All four were confirmed in the code.

## Items

1. **Backward frame time** (`command-scene-renderer.ts`, `draw`). There is no guard when `time` is lower than `lastPaintTime`. Painting can stop until the time catches up, `dt` can be negative (wrong hover scale, possibly a negative arc radius), and the failure window can become longer than ten seconds. Frame times of one document do not go back in normal operation, so this is hardening. The base code had the same gap.
2. **Reduced motion repaint** (`setVoice`). A change of only the voice level repaints the scene under reduced motion, although no drawing path uses the level there.
3. **Voice halo release** (`sprite-cache.ts`, `command-scene.component.ts`). `prune(new Set())` retires a cache but does not release its `voiceHalos` canvases.
4. **Test gaps.** Idle microphone ring without animation; `muted`, `stopped` and `error` voice on an idle scene; `IntersectionObserver` hiding together with `contextrestored`; a node that fails while excluded and becomes visible later; reduced motion switched off with a failed node.

## Rules

- No visible change in normal operation. No other changes.
- Each fix has a test that fails without it.
- Work happens in the existing `idle-gpu` worktree on the new branch `fix/scene-hardening`, because the user limited this session to its two worktrees.
