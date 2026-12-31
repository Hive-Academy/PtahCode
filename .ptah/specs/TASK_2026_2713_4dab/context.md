# Run memory and skill background jobs text-only

- The memory curator (extract and resolve) and every skill-learning lane use the existing
  no-tools mode, like Enhancement and commit messages.
- The curator prompts no longer offer tools. The host still supplies the list of existing memories
  to the resolve step, which decides on merges.
- The Background Model Roles table, its disclosures in Settings and the docs show the new mode.
- Follow-up: remove the MCP wiring of the skill lane runner, which has no effect in this mode.
- Known limit: the extract step cannot look up existing subject keys any more, so a topic can get a
  second key more often. The host search that would find such pairs without an exact match is the
  open choice of TASK_2026_566. It stays unchanged here, because it adds model calls and its merge
  precision is not measured.
