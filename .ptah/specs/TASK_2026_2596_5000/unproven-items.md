# Items that are not proven yet

Revision 2. Linux observations in implementation-plan.md §4.7 are limited to Node 26.15.0 and Git 2.53.0. These checks remain open.

| Item | System | How to prove it | Where | State |
| ---- | ------ | --------------- | ----- | ----- |
| Quarantine and signature check of the downloaded gh | macOS | Real machine | Acceptance 1 | open |
| Extraction of one ZIP member to stdout with the system tar | macOS, Windows | CI runner | B5b `github-cli.real-git.spec.ts` | open |
| Replacement of gh while a process runs it | Windows | CI runner, then a real machine | B5b, acceptance 2 | open |
| Policy or antivirus block of the private gh | Windows | Real machine with a policy | Acceptance 1 | open |
| Members of the archives windows_arm64, macOS_amd64 and linux_arm64 | all | Download by the coordinator, list the members | B2b artifact record | open |
| Attestation of the six archives | all | `gh release verify-asset` | B2b artifact record | open |
| Credential store access from the restricted environment (GNOME Keyring, KWallet) | Linux | Real machine | Acceptance 4 | open |
| Sign-in without a terminal on a real account: text, no browser start, expiry, denial, cancel, storage, no change of the Git helper or protocol | all | Spike with a test account that the user authorizes. Until then: fixtures from the v2.108.0 source | B3 (A11) | open |
| Quoted gh path in the one-process credential helper, with a space in the path | Windows | CI runner. Proven on Linux with Git 2.53 | B5b | open |
| Offline effective URL under matching clone config, equal-length rewrite and completed clone relocation | Git 2.24 and macOS/Windows | Repeat §4.7 using a local origin and fake helper. Record actual Git versions | B4, B5b | open |
| Publication by reserve and rename | Windows, macOS | CI on both systems: five target types. Linux passed with Node: a foreign folder, file or link stays untouched | B4, B5b | open |
| Stage privacy, ownership, inode/handle equality, reparse points, long paths, locked files and tree stop | Windows and macOS | CI and real systems, including surviving writer and displaced stage. Retain when uncertain | B2a, B4, B5b | open |
| Backup ownership, failed restore and restart exclusion | All | Fault injection before and after each replacement, then packaged recovery | B2b, B5b | open |
| Empty `GIT_ASKPASS` opens no window | Windows | Real machine | Acceptance 5 | open |
| GraphQL ownerId for a different personal actor | github.com | Public schema does not specify rejection. Obtain explicit contract evidence or separately authorized controlled mismatch proving no creation under either account. Personal create is allowed (B10); the spike records the behavior and blocks nothing | B3 | open |
| Response fields `owner.isViewer`, ID and visibility of a real create | github.com | Account spike with the user's authorization | B3, B4 | open |
| Private fetch and write authentication without remote change | All | Authorized check with no-hook dry run, compare refs, confirm generic helpers unchanged | B3, B16 acceptance 5 | open |
| Same-revision device prompt and window destruction | Electron | Deliver in both orders. Reject stale attempts and queued pushes. No successor access to pending questions or results | B5a, B6b, B8b, B16 | open |
| No late activation after timeout | Electron | Delayed readiness, invalidation race and away/back switch through actual lifecycle | B6c, B8b, B12b, B16 | open |
| Legacy downgrade reader and writer | Shared | Run prior strict schema against new flag and preserve legacy fields | B12a | open |
| `webContents.id` stays the same after a renderer reload | all | Electron run | B16 | open |
| Each exit from Project uses the router and reaches the leave guard | all | Test routes, then the real shell | B12b, B16 | open |
| No remote relay of `github:` pushes after PR 1974 and PR 1985 | all | Spec of B5c, again on the merged code | B5c, B16 | open |

C9 requires official install instructions wherever installer proof is missing. A2 retains private staging and reports its path on unsupported publication. A11 requires user authorization for the sign-in spike. C8 requires independent security review of the complete final diff before release.
