# Steered messages in chat

The same live retry request appears under **You** before the change and **Reviewer agent** afterward. A colored border and a disclosure identify the unverified sender. The history view includes the assistant’s next reply.

| Theme | Before                                       | After                                                      | History after the change                                               |
| ----- | -------------------------------------------- | ---------------------------------------------------------- | ---------------------------------------------------------------------- |
| Dark  | ![Retry request under You](before-dark.png)  | ![Retry request from Reviewer agent](steer-live-dark.png)  | ![Reviewer agent request and assistant reply](steer-history-dark.png)  |
| Light | ![Retry request under You](before-light.png) | ![Retry request from Reviewer agent](steer-live-light.png) | ![Reviewer agent request and assistant reply](steer-history-light.png) |

- **Before** `1325d3c11a5b53ba81fb6ae453f63d18a247c7f7`
- **After** `85ea7af6535c83f041c2950c194baa9884032132`

The renderer stayed unchanged through `aaead18a16e68e1ffd806b6281d1ce21944802c3`.

These Electron 44.4.3 captures at 1280 × 800 use invented messages and simulated host responses. The shell logo is unavailable in this setup. The images do not verify native delivery. Native Codex history loses the sender label after a restart or cache eviction.
