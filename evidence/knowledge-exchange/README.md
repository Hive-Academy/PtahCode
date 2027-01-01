# Knowledge exchange in the desktop library

Both themes show the same sample Product handbook with 3 sources and 128 documents. The folder names, paths and source statuses are fixtures.

The **before** images show the Knowledge library in Electron built from main at `818890a68b`. The **after** images show the same library with export and import controls, an export confirmation and memories awaiting review. Each window capture is 1200 × 734.

| Theme | Before                                               | After export                                                    | Imported memory detail                                |
| ----- | ---------------------------------------------------- | --------------------------------------------------------------- | ----------------------------------------------------- |
| Light | [Library](knowledge-library-window-light-before.jpg) | [Confirmation](knowledge-export-receipt-window-light-final.jpg) | [Review](knowledge-imported-memories-light-final.jpg) |
| Dark  | [Library](knowledge-library-window-dark-before.jpg)  | [Confirmation](knowledge-export-receipt-window-dark-final.jpg)  | [Review](knowledge-imported-memories-dark-final.jpg)  |

## Partial memory import

These Electron captures use the same synthetic workspace and mocked host replies at 1200 × 800. On the earlier build (`bc36b7ee34`), an error leaves the original base selected. The revised receipt selects the saved base, lists completed counts and warns that repeating the import creates another base. These images show renderer behavior only. No native dialog, disk failure or real import was involved.

| Theme | Earlier error                                | Revised warning                            |
| ----- | -------------------------------------------- | ------------------------------------------ |
| Light | [Before](knowledge-partial-light-before.jpg) | [After](knowledge-partial-light-after.jpg) |
| Dark  | [Before](knowledge-partial-dark-before.jpg)  | [After](knowledge-partial-dark-after.jpg)  |
