# Streaming chat replies

The same invented reply runs in the Electron development app on [main](https://github.com/Hive-Academy/PtahCode/commit/818890a68be8cb4d725c2be7df47e5a6c30aebb9) and [the fix](https://github.com/Hive-Academy/PtahCode/commit/dbfe0ade2a262760305b64d2ce79edd4ea12b953). A Playwright fixture sends synthetic chat events and waits for the execution node to consume each frame. These captures show the reply area. They cover rendering only. The fixture uses no microphone or live model.

1. The reply pauses at `<!-- spo`. Only the first sentence of the reply should appear above the cursor.
2. A blank line splits the narration into two paragraphs. Both should stay hidden.
3. The reply shows fenced and inline examples. The literal opener at the end should wait until the reply finishes.
4. The completed reply should show both examples and the trailing `<!--`.

## Dark theme

| Frame     | Before                                                    | After                                                   |
| --------- | --------------------------------------------------------- | ------------------------------------------------------- |
| opener    | ![Before 01-opener dark](before/01-opener-dark.png)       | ![After 01-opener dark](after/01-opener-dark.png)       |
| multiline | ![Before 02-multiline dark](before/02-multiline-dark.png) | ![After 02-multiline dark](after/02-multiline-dark.png) |
| code      | ![Before 03-code dark](before/03-code-dark.png)           | ![After 03-code dark](after/03-code-dark.png)           |
| finished  | ![Before 04-finished dark](before/04-finished-dark.png)   | ![After 04-finished dark](after/04-finished-dark.png)   |

## Light theme

| Frame     | Before                                                      | After                                                     |
| --------- | ----------------------------------------------------------- | --------------------------------------------------------- |
| opener    | ![Before 01-opener light](before/01-opener-light.png)       | ![After 01-opener light](after/01-opener-light.png)       |
| multiline | ![Before 02-multiline light](before/02-multiline-light.png) | ![After 02-multiline light](after/02-multiline-light.png) |
| code      | ![Before 03-code light](before/03-code-light.png)           | ![After 03-code light](after/03-code-light.png)           |
| finished  | ![Before 04-finished light](before/04-finished-light.png)   | ![After 04-finished light](after/04-finished-light.png)   |
