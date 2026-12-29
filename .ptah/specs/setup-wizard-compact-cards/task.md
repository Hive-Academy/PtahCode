---
id: setup-wizard-compact-cards
status: done
type: FEATURE
title: "Compact provider cards with vendor logos on the Get ready step"
depends_on: [claude-cli-auth-scope]
created: "2026-12-11T21:20:36+02:00"
updated: "2026-12-11T21:29:32+02:00"
description: "Show compact provider cards with vendor logos and expand details on click."
---

<!-- Ptah carrier: machine-owned metadata. Ptah rewrites the frontmatter above. Do NOT write prose here — prose belongs in ./context.md. -->

# Task: Compact provider cards with vendor logos on the Get ready step

**Status:** in_review  
**PR:** https://github.com/Hive-Academy/PtahCode/pull/1759  
**Type:** FEATURE  
**Branch:** feat/setup-wizard-compact-cards  
**Stacked on:** fix/claude-cli-auth-scope (#1757)

## Request

On the setup wizard's connection step the provider detail cards are tall and
plain. Show them compact, expand a card when it is clicked, show the facts as
icons on the compact card, and use the vendor logo as the settings page does.

## Change

- `connection-option-heading`: the vendor logo (`ptah-provider-mark`, by
  provider id) replaces the lucide glyph. `ConnectionOption.icon` is removed.
  The radio cards use the same heading, so they get the logo too.
- `provider-panel`: compact by default. The header carries the status chip
  and, while collapsed, the installed / version / signed-in facts as icons
  (`panelFacts`). A chevron button or a click on the header opens the details
  (the former fact list and the help blocks).
- A card opens by itself when its help asks the user to act: on the main
  connection, or before a main connection is chosen for a provider that is
  installed but cannot be used. A user toggle overrides this.
- The card grid aligns to the top, so an open card does not stretch its row.
- `ready-strip`: steps 1 and 2 are links to their pages when they are not the
  current step. Step 3 and the current step stay plain text. A link only
  navigates; it does not record the step it leaves as done or skipped.
- One card per provider: the main-connection radio cards and the detail cards
  are merged. `connection-choice` renders the radio and takes the card body
  from an `<ng-template #card>`; the page passes the provider panel
  (`embedded`). The cards stay visible, without radios, while the saved
  connection loads.
