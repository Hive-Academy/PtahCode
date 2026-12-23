# Command Center idle GPU implementation

The idle microphone ring now holds its 1px border at opacity 0.35 and scale 1.18. Removing its animation and unused keyframes eliminates the continuous idle CSS animation identified in the task benchmark. Active-state animations, glyphs, ring shapes and status text retain their existing behavior.

The canvas uses a 30 ms minimum between scheduled animation paints, including live voice, running nodes and hover easing. This lets a second frame arriving after 31 ms paint on a 60 Hz display and normally paints every fourth frame at 120 Hz or fifth at 144 Hz. Explicit invalidations still paint on the next frame. A voice state transition invalidates immediately, including the final paint when a single root becomes idle. Level changes update the stored sample and coalesce with a scheduled paint. When there is no pending frame they schedule one immediately, including under reduced motion.

## Timing review

Each microphone worklet process call with input posts a frame. `VoiceSessionLoop.onFrame` updates levels for every capture frame. The page binds the store levels to the scene component, whose effect forwards changed levels or state to `setVoice`. The separate layout snapshot and interaction setters retain immediate invalidation.

Hover easing uses elapsed paint time with a 100 ms clamp and a 16 ms first-paint default. Voice ripples and delegation pulses use timestamps for age and travel. The FPS meter samples paint timestamps and updates its text at 500 ms intervals. None requires a 16 ms step between paints.

## Focused checks

```sh
node scripts/verify.mjs --exec --task gpu -- npx jest --config libs/frontend/live-voice/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/frontend/live-voice/src/lib/ui/voice-orb.component.spec.ts
```

Passed, 17 tests. During development, the optional orb test first selected the wrong DOM subtree. After correcting the selector, the ring was present but its computed opacity was empty. A diagnostic run confirmed zero compiled styles and zero document stylesheets. The optional test was removed.

```sh
node scripts/verify.mjs --exec --task gpu -- npx jest --config libs/frontend/command-center/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/frontend/command-center/src/lib/scene/command-scene-renderer.spec.ts libs/frontend/command-center/src/lib/scene/command-scene.component.spec.ts libs/frontend/command-center/src/lib/components/command-center-page.component.spec.ts
```

Passed, 152 tests across three suites. The first run had one failure because the scene component expects a voice-level change to call `invalidate()`. The final implementation preserves that contract and coalesces the paint.

```sh
node scripts/verify.mjs --exec --task gpu -- npx tsc --noEmit --project libs/frontend/live-voice/tsconfig.lib.json
```

Passed.

```sh
node scripts/verify.mjs --exec --task gpu -- npx tsc --noEmit --project libs/frontend/live-voice/tsconfig.spec.json
```

Exited 2. Diagnostics in `transcript-noise.ts`, `voice-session-loop.spec.ts` and shared types cover the regexp target, a `never` iterator and BigInt literals.

```sh
node scripts/verify.mjs --exec --task gpu -- npx tsc --noEmit --project libs/frontend/command-center/tsconfig.lib.json
```

Passed.

```sh
node scripts/verify.mjs --exec --task gpu -- npx tsc --noEmit --project libs/frontend/command-center/tsconfig.spec.json
```

Exited 2. Diagnostics include canvas mock types in `command-scene-pulses.spec.ts` and incompatible language targets for shared code.

```sh
node scripts/verify.mjs --exec --task gpu -- npx eslint libs/frontend/live-voice/src/lib/ui/voice-orb.component.ts libs/frontend/live-voice/src/lib/ui/voice-orb.component.spec.ts libs/frontend/command-center/src/lib/scene/command-scene-renderer.ts libs/frontend/command-center/src/lib/scene/command-scene-renderer.spec.ts
```

Passed. The module-boundaries rule skipped because the Nx project graph cache was unavailable.

```sh
node scripts/verify.mjs --exec --task gpu -- npx prettier --check libs/frontend/live-voice/src/lib/ui/voice-orb.component.ts libs/frontend/live-voice/src/lib/ui/voice-orb.component.spec.ts libs/frontend/command-center/src/lib/scene/command-scene-renderer.ts libs/frontend/command-center/src/lib/scene/command-scene-renderer.spec.ts .ptah/specs/TASK_2026_2597_4f2c/implementation-report.md
```

Exited 1. Only the existing badge hit-test return in `command-scene-renderer.ts` differs from Prettier output. It lies outside the edited lines and was left as requested. The focused comparison below exited 1 and showed that single formatting difference.

```sh
diff -u libs/frontend/command-center/src/lib/scene/command-scene-renderer.ts <(npx prettier libs/frontend/command-center/src/lib/scene/command-scene-renderer.ts)
```

Scoped Ptah TypeScript diagnostics found no diagnostics in the three changed TypeScript files.

A one-time CSS check verified the idle rule and removal of the keyframes using the existing PostCSS installation. It exited 0.

```sh
node --input-type=module <<'JS'
import assert from 'node:assert/strict';
import fs from 'node:fs';
import postcss from 'postcss';
const file = 'libs/frontend/live-voice/src/lib/ui/voice-orb.component.ts';
const source = fs.readFileSync(file, 'utf8');
const css = postcss.parse(source.split('styles: `')[1].split('`')[0]);
const idle = [];
css.walkRules(rule => {
  if (rule.selector.includes("[data-state='idle']")) idle.push(rule);
});
assert.ok(idle.length);
const ring = idle.find(rule => rule.selector.includes('.ring-a'));
assert.ok(ring);
for (const rule of idle) rule.walkDecls(/^animation/, () => assert.fail('Idle animation'));
const decls = Object.fromEntries(ring.nodes.map(d => [d.prop, d.value]));
assert.equal(decls.opacity, '0.35');
assert.equal(decls.transform, 'scale(1.18)');
assert.equal(decls['border-width'], '1px');
assert.ok(!source.includes('orb-breathe'));
JS
```

## Final 30 ms threshold checks

The jitter test now requires a paint at 1031 ms after the initial paint at 1000 ms, for both completed and running nodes. The voice-level burst test verifies that ticks at 1008, 1016 and 1024 ms skip painting and the 1033 ms tick paints.

```sh
node scripts/verify.mjs --exec --task gpu -- npx jest --config libs/frontend/command-center/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/frontend/command-center/src/lib/scene/command-scene-renderer.spec.ts
```

Passed, 59 renderer tests.

```sh
node scripts/verify.mjs --exec --task gpu -- npx eslint libs/frontend/command-center/src/lib/scene/command-scene-renderer.ts libs/frontend/command-center/src/lib/scene/command-scene-renderer.spec.ts
```

Passed. The module-boundaries rule skipped because the Nx project graph cache was unavailable.

```sh
node scripts/verify.mjs --exec --task gpu -- npx prettier --check libs/frontend/command-center/src/lib/scene/command-scene-renderer.ts libs/frontend/command-center/src/lib/scene/command-scene-renderer.spec.ts
```

Exited 1 for the previously identified badge hit-test line in the renderer. The renderer spec passed.

## Open points

The spec TypeScript configurations report errors outside the write set. The independent review, Electron screenshots in both themes and controlled before-and-after GPU benchmark remain with the coordinator. The frame cadence is covered by deterministic renderer tests. Hardware GPU utilization after this change remains unmeasured.
