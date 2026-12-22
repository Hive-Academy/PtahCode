# Review: programs named in Git settings (Pi auto-edit)

An independent reviewer checked the fix for the Critical finding of the PtahCode review in two rounds.

- **Round one:** the first fix was not complete. The search tools and content filters were not covered.
- **Round two:** the confirmed findings of this pull request were closed, except four small gaps.
- **After round two:** these gaps are fixed too. The author tested these last changes; the reviewer did not see them.

The result:

- All Git calls of `ptah_grep` and `ptah_inspect` use one list of safe options (`nav/safe-git.ts`).
- `status` and `diff` turn off the content filters that the repository names. They need Git 2.31 or later.
- In auto-edit mode, Pi asks before it changes files that can start programs, a Git folder with any name, or a file
  through `ptah_json_validate`.
- The tests fail when the protection is removed.

Not checked: the tools on Windows and macOS by hand, and Git versions before 2.53.
