# Review

## Independent review (Claude, fresh context)

**APPROVE.** No Critical or Major finding. Gemini (Antigravity) wrote the change; Claude reviewed the complete diff.

The reviewer removed each fix on a temporary copy. The related test failed each time.

Two Minor test gaps were found, and both are **FIXED** after the review (tests only):

- No test failed when the old cache was released before `setSnapshot`. The component test now records that the old voice halo is alive at each swap.
- The microphone ring test read only rules for the idle state. It now also reads the ring rules that apply to every state.

Both tests were run against a temporary wrong change in the product code. Both failed, and the product files were restored.

## Visual check (Electron, development build)

Isolated second instance, 12 nodes, dark and light themes. The baseline is the same build with only the clock rebase and the reduced-motion return switched off.

| Scene                                  | Before, draws | After, draws |
| -------------------------------------- | ------------: | -----------: |
| Idle, 3 s                              |             0 |            0 |
| Hover, settled, 3 s                    |             0 |            0 |
| Failed node, first seconds, 3 s        |            90 |           90 |
| Failed node, settled, 3 s              |             0 |            0 |
| Reduced motion, failed node, 3 s       |             0 |            0 |
| Reduced motion, 20 voice level updates |            22 |            2 |

The counts were the same in both themes. The two remaining draws are the two voice state changes. There were no page errors.

Dark idle, hover and reduced-motion images are identical by pixel. The light images of these scenes differ by at most 3 of 255. Images with a failed node differ more (at most 49 of 255), probably because the animation phase is different at the moment of the capture.

Not checked in the app: a backward frame time. Electron does not produce one in normal operation, so only the unit test covers it.
