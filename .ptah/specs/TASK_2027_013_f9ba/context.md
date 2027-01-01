# Context

- On a paired browser the Display panel opens in the page as `RemoteDisplaySheetComponent`.
- On a phone the sheet covers the chat, and the chat column is `inert`.
- A question or permission card that arrives then renders under the sheet: the agent waits and the user sees nothing.
- The sheet now shows a row under its header: "Ptah needs you: ..." with a "Go to chat" button that closes the sheet.
- `ChatViewComponent.remoteNeedsYou` counts the requests from existing `ChatStore` signals. There is no new RPC or store.
- It counts all permissions routed to the tab, not only those with a fallback card: most cards are inline in the transcript.
- The live region stays mounted, so a request that arrives later is announced and does not move the focus.
- The row shows only while the sheet covers the chat. In the column layout the cards stay visible.
