I need two things from you:

1. **Merge order.** Your facts favor merging #41 first. The cost is then a known ~10-line fix on #45. Merging #45 first means redoing #41's validation change, and that size is unknown. Unless there's a reason to land #45 first, I'd merge #41 first. Confirm or tell me otherwise.

2. **The size of #41's validation change, if you want it measured.** I can't size the redo from the facts alone. Either give me the #41 diff, or the PR URL if I can reach it. This directory isn't a git repo, so I can't read the PRs from here.

If you're happy with #41 first, I'll start on the ~10-line rebase-free fix for #45 in `checkout-form.ts` once you confirm. I'd need the #45 branch contents too, since I can't see them from this workspace.