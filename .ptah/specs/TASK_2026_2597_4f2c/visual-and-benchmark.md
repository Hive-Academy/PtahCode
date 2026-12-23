# Electron visual check and GPU benchmark

Development builds of `a75132396f` (before) and of the same commit with this change (after), in an isolated second instance. RTX 3080 Ti, 60 Hz, 1920 x 1080, Glass on, three runs of 20 s per value. The scene had one node.

| State     | Frames per second before | After | GPU SM before | After | SM per run before | After              |
| --------- | -----------------------: | ----: | ------------: | ----: | ----------------- | ------------------ |
| Idle      |                     59.4 |     0 |          6.3% |    0% | 7.0 / 2.6 / 9.4   | 0 / 0 / 0          |
| Listening |                     58.7 |  56.1 |         10.2% | 15.5% | 5.9 / 23.5 / 1.2  | 10.1 / 19.4 / 17.1 |

- Idle: 0 frames in all runs, with Glass on and off.
- Listening: the runs vary too much for a conclusion. The CSS animation of the microphone button still runs at the display rate, so the window still draws about 60 frames per second.
- Not measured: running agents, speaking, and a scene with more than one node.

Screenshots (dark and light theme, ready and listening, before and after): no layout change. The ready ring stays visible and does not move. The listening state keeps its animation and stays distinct.
