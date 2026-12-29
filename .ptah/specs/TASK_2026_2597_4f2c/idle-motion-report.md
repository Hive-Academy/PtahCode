# Command Center idle motion

An idle root with 12 idle children paints once and leaves zero requested frames. A mix of idle, completed, cancelled, queued and unknown children does the same. Live voice and nodes in `ACTIVE_NODE_STATES` (starting, running and awaiting input) keep ambient motion active for the duration of the state.

A failed node gets 10 seconds of attention from its first visible paint. During the final 1.5 seconds a smooth blend brings its flicker to the existing steady glow factor, `STATE_LOOK.failed.reduced` (0.9). Its red ring and X badge persist. The renderer checks the deadline on each paint, so it can settle without a snapshot. Each failed node keeps its own timestamp across snapshots, resizes, theme changes and hover. Recovery or removal drops that timestamp. A failure first reported while hidden begins its window on return.

Link dashes accumulate 0.012 pixels per millisecond between active paints using the existing 100 ms delta clamp. The first active paint after idle or unhide resumes at the stored offset. Reduced motion paints zero offset. The 30 ms gate still applies to scheduled paints, and explicit invalidation still paints on the next frame.

Delegation pulses and hover easing can finish independently of ambient activity. The last paint clears expired overlays and writes `FPS idle` even within the meter’s 500 ms sampling interval. The existing emitter already bounds its queues, expires pulses after 1240 ms and removes queued IDs when their links disappear.

## Existing tests changed

- **AC-P1/P2 bounds warm paints with 25 delegates** explicitly invalidates before measuring the warm paint so a completed scene gets a second paint.
- **Paints every second jittered 60 Hz frame** uses failed and running nodes for its continuously animated cases. The bounded queue test covers completed nodes.
- **Keeps the ambient frame cap while voice is stopped, muted or error** uses running work to supply continuous motion during those voice states.
- **Moves link dashes toward work and keeps them static for reduced motion** measures active elapsed time, idle focus and hover paints, and resumption after a five-second pause.
- **Draws every sprite once and positions labels and the card anchor** expects one frame request for the completed scene.
- **Reuses the backdrop and paints twinkle only after the ambient cap** uses running nodes to exercise twinkle.

## Verification

The following shell variables abbreviate the commands run from the worktree root.

```sh
scene=libs/frontend/command-center/src/lib/scene
report=.ptah/specs/TASK_2026_2597_4f2c/idle-motion-report.md
gpu_check() { node scripts/verify.mjs --exec --task gpu-idle -- npx "$@"; }
```

- `gpu_check jest --config libs/frontend/command-center/jest.config.ts --runInBand --coverage=false --runTestsByPath "$scene/command-scene-renderer.spec.ts"` against the original renderer exited 1. Twelve tests failed and 59 passed. The idle queue still held a callback at the 50-frame limit.
- `gpu_check jest --config libs/frontend/command-center/jest.config.ts --runInBand --coverage=false --runTestsByPath "$scene/command-scene-renderer.spec.ts" "$scene/command-scene-pulses.spec.ts" "$scene/command-scene.component.spec.ts"` passed all 100 tests in three suites. An intermediate run passed 99. The failing assertion sampled unrelated canvas dash resets, so the final test records offset writes for the link dash pattern.
- `gpu_check tsc --noEmit --project libs/frontend/command-center/tsconfig.lib.json` exited 0.
- `gpu_check jest --config libs/frontend/command-center/jest.config.ts --runInBand --coverage=false --runTestsByPath "$scene/command-scene-renderer.spec.ts" "$scene/command-scene-pulses.spec.ts" "$scene/command-scene.component.spec.ts" "$scene/node-look.spec.ts"` passed all 109 tests in four suites after the failed-node change. Coverage includes the blend midpoint and endpoint, independent failure windows, recovery and removal between paints, hidden onset and measured halo opacity on the last paint and while a sibling runs. The library type-check above also passed again.
- `gpu_check eslint "$scene/command-scene-renderer.ts" "$scene/command-scene-renderer.spec.ts" "$scene/node-look.ts" "$scene/node-look.spec.ts"` exited 0 with one warning. ESLint counts 741 lines in the renderer against a limit of 700.
- `gpu_check prettier --write "$scene/command-scene-renderer.ts" "$scene/command-scene-renderer.spec.ts" "$scene/node-look.ts" "$scene/node-look.spec.ts"` exited 0. Formatting the renderer also wrapped the existing badge hit-test return.
- `gpu_check prettier --check "$scene/command-scene-renderer.ts" "$scene/command-scene-renderer.spec.ts" "$scene/node-look.ts" "$scene/node-look.spec.ts" "$report"` passed.

## Independent review follow-up

- The component derives failed IDs from the full projection. The renderer retains a painted failure's start time across narrow layouts and the 24-node cap, and checks attention deadlines only for placed nodes. Removing or recovering a projected node forgets its timestamp. An offstage failure cannot start its clock or keep the loop alive.
- Selected rings use the same accumulated ambient time as link dashes, at their original speed of 0.004 pixels per millisecond. Focus and hover repaints preserve the phase while idle.
- Hover easing uses a 16 ms first step when waking from idle. A continuing loop uses elapsed paint time with the 100 ms clamp.
- A canvas `contextrestored` event advances the cache revision. The existing snapshot path replaces sprites, node and voice halos, the backdrop and link gradients, then requests a paint. Restoration while hidden waits for visibility. Teardown removes the listener.

The new tests exercise real placement at two stage sizes and beyond the admission cap, the component's full projection, selected-ring offsets, hover opacity, and a dispatched restoration event with real sprite caches. The restoration test checks fresh canvas identities and the gradient between the parent and child, then exercises visibility and destruction. This follow-up added tests without changing existing assertions.

### Follow-up verification

All commands used the `gpu_check` lock wrapper defined above.

- `gpu_check jest --config libs/frontend/command-center/jest.config.ts --runInBand --coverage=false --runTestsByPath "$scene"/*.spec.ts` passed 231 tests in all 11 scene suites. The initial run had five failures and 225 passes. The original renderer restarted failure windows after resize and cap exclusion, moved the selected ring during idle paints and advanced hover to 76% instead of 20% on its first frame.
- The first restoration test sampled a framework callback. After correcting the fake queue to honor cancellation and run the pending callbacks, the same Jest command failed with the restoration listener omitted (229 passes, one failure at gradient creation). With the listener restored and the projected IDs omitted, it failed only the additional component projection test (230 passes, one failure). Restoring the projection input gave the passing result above.
- `gpu_check tsc --noEmit --project libs/frontend/command-center/tsconfig.lib.json` exited 0.
- `gpu_check eslint "$scene/command-scene-renderer.ts" "$scene/command-scene-renderer.spec.ts" "$scene/command-scene.component.ts" "$scene/command-scene.component.spec.ts"` exited 0. The remaining warning is the renderer file length, 754 lines against a limit of 700.
- `gpu_check prettier --check "$scene/command-scene-renderer.ts" "$scene/command-scene-renderer.spec.ts" "$scene/command-scene.component.ts" "$scene/command-scene.component.spec.ts" "$report"` passed.

## Open risks

The fake-frame tests measure scheduling, paint calls and canvas state. Context restoration was simulated in Jest. Recovery from a physical GPU reset, Electron screenshots in both themes and hardware GPU measurements remain outside these checks. The follow-up used source-level checks only and did not build or write to the benchmark's `dist/` directory.
