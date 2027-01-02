# Delete a whole knowledge base, including an unfinished import

Follow-up of TASK_2026_2721_8e9a (knowledge base export and import file).

## Problem

An import creates a new base first, then fills it. If the app exits during the import,
the base stays with a name ending in "(import not finished)". No screen and no store
method deletes a whole base. The user can only empty it source by source, and an empty
source in it can still show as idle.

## Scope

- A store method that deletes one base with its sources, documents, concepts, links,
  decisions and bindings in one transaction.
- One host RPC and one Delete action in the Knowledge library, with a confirmation.
- A clear marker and a Delete hint on a base that an import did not finish.
- Specs: deletion removes every row of that base and no row of another base.

## Which PR closes it

A separate pull request after the export and import PR (TASK_2026_2721_8e9a) is merged.
That PR does not contain this work.
