# Reduce idle GPU use in Command Center

## Evidence (isolated v2.1.4 benchmark, 60 runs of 20 s, RTX 3080 Ti)

- Command Center open and idle draws 59 frames per second and uses 18.3% SM with Glass on (1.9% with Glass off).
- With Reduce motion on it draws 0 frames and uses 0% SM. Idle chat also draws 0 frames.
- Cause of the idle frames: the endless `orb-breathe` animation on the microphone ring in the `idle` state.
- The scene canvas has a 33 ms gate, but it is skipped while voice is live or a node runs.
- Ablations of `backdrop-filter`, hover effects and composer `contain` had no measurable SM effect, so they are out of scope.

## Decisions

1. The idle ring is static. Active voice states keep their animations.
2. The scene canvas paints at about 30 fps in all animated states. User input (hover, focus, pin, resize, new snapshot) still paints on the next frame.
3. Voice level updates do not bypass the cap while the loop runs.
4. The scene stands still when nothing works. It moves while voice is live, or while a node starts, runs, waits for input or has just failed. The release session relayed this user decision ("Stand still when idle").
5. A failed node flickers for 10 seconds, then holds a steady glow and no longer keeps the scene active (user decision, "Flicker, then hold").
6. The user approved this for v2.1.5 on 23 December 2026.

## Out of scope

Main-process memory and stalls, the `Listed agents` log loop, Glass changes, and the CSS animations of active voice states.

## Checks

Focused specs, type check, lint, independent review, Electron screenshots in both themes, and the controlled benchmark before and after.
