# Context

The PtahCode review of the release pull request #1969 (head 325fc3188e) reported this defect. Pi chat is new in v2.1.5.

In auto-edit mode, Pi asks before it changes a file that can start a program. The list did not contain `.npmrc`, `.githooks`, `.gitattributes`, `.claude.json`, `.pi` and `.antigravity`. The list for limited child sessions (`limited-child-path-args.ts`) contains them. A page or a repository with hostile text could make Pi change such a file without a question.

The correction adds the six names to the guard. It adds the three folders to the rule for a workspace that is inside a protected folder.
