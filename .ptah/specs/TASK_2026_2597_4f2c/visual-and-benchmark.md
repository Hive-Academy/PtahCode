# Electron visual check and GPU benchmark

Development builds of `a75132396f` (before) and of the same commit with this change (after), in an isolated second instance. RTX 3080 Ti, 60 Hz, 1920 x 1080, Glass on, three runs of 20 s per value. The scene had one node.

| State     | Frames per second before | After | GPU SM before | After | SM per run before | After              |
| --------- | -----------------------: | ----: | ------------: | ----: | ----------------- | ------------------ |
| Idle      |                     59.4 |     0 |          6.3% |    0% | 7.0 / 2.6 / 9.4   | 0 / 0 / 0          |
| Listening |                     58.7 |  56.1 |         10.2% | 15.5% | 5.9 / 23.5 / 1.2  | 10.1 / 19.4 / 17.1 |

- Idle: 0 frames in all runs, with Glass on and off.
- Listening: the runs vary too much for a conclusion. The CSS animation of the microphone button still runs at the display rate, so the window still draws about 60 frames per second.
- Not measured here: speaking. The next section covers more than one node.

Screenshots (dark and light theme, ready and listening, before and after): no layout change. The ready ring stays visible and does not move. The listening state keeps its animation and stays distinct.

## Twelve nodes, with the idle motion change

Development builds of `a75132396f` (before) and of this change before the four review fixes (after). The runs alternated: before, after, three times. Same machine and settings, 20 s per run, one orchestrator and 11 injected agents.

| Scene                              | Frames per second before | After | GPU SM before      | After             | GPU memory before |  After |
| ---------------------------------- | -----------------------: | ----: | ------------------ | ----------------- | ----------------: | -----: |
| All idle                           |                       60 |     0 | 11.9 / 0.0 / 10.1% | 0 / 0 / 0%        |            603 MB | 448 MB |
| All completed                      |                       60 |     0 | 0.0 / 2.5 / 11.3%  | 0 / 0 / 0%        |            601 MB | 478 MB |
| One failed, after its glow settles |                       60 |     0 | 4.6 / 2.6 / 7.5%   | 0 / 0 / 0%        |            628 MB | 496 MB |
| Three running, others completed    |                       60 |    30 | 0.0 / 8.3 / 4.2%   | 9.1 / 0.0 / 23.5% |            638 MB | 629 MB |

- Still scenes: 0 frames and 0% in all nine runs.
- Running agents: half the frames, but no measured reduction of GPU use. The runs vary too much for a conclusion.
- One "before" run was repeated, because the pointer entered the window.

### Final version, visual check

Final build with the four review fixes, dark and light themes, frames counted for 3 s per view.

| View                                                 | Dark | Light |
| ---------------------------------------------------- | ---: | ----: |
| All idle                                             |    0 |     0 |
| Failed, completed, cancelled, queued, unknown: early |   90 |    90 |
| The same scene after the glow settles                |    0 |     0 |
| Running, starting, waiting for input, failed         |   90 |    91 |

No layout change. A settled failed node keeps its red ring, its badge and a steady glow.
