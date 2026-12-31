# Run memory and skill background jobs text-only

- The memory curator (extract and resolve) and every skill-learning lane use the existing
  no-tools mode, like Enhancement and commit messages.
- The curator prompts no longer offer tools. The host still supplies the list of existing memories
  to the resolve step, which decides on merges.
- The Background Model Roles table, its disclosures in Settings and the docs show the new mode.
- Follow-up: remove the MCP wiring of the skill lane runner, which has no effect in this mode.
