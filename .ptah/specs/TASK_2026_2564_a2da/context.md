# Context

Follow-up of TASK_2026_2543_3096 (PR #1946).

## Problem

After a person approved one browser action, the recheck before the action
compared only the origin. If the page moved to another address of the same
site while the card was open, the action ran on that other page.

## Decision

- An approval for one call is valid for the exact page address. A changed path,
  query or fragment ends it with `page-changed-before-action`.
- A changed fragment counts as a changed page. Many web apps select the page in
  the fragment, and the guard cannot know which sites do that. The cost of a
  refusal is one more read and one more approval.
- "Once per site" and "Allow without asking" keep the origin rule, because the
  user selected that scope in the settings.
- `getCurrentUrl` now includes the fragment. Chrome reports it apart from the
  address, and the recheck reads `location.href`.

## Known limits

- A page that changes its content without a new address is not detected. The
  same is true for a reload of the same address while the card is open.
- The card shows the site, not the full address.

## Tests

- Guard: path, query, fragment, script, and the two site-wide approval modes.
- Runtime: another page of the same site, and a messaging gateway session that
  cannot click, type or run a script.
- Real Chrome: fragment, `pushState`, query and path changes are refused.
