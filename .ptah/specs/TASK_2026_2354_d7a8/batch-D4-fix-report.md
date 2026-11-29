## Change

Set the Antigravity target `gemini-4-hydrogen-high` to effort `high`, so its benchmark value applies only at the measured effort under D32.

## Tests

The asset spec checks every alias target for an explicit effort matching its benchmark row. It also checks the compiled matrix for wildcard effort profiles, including profiles with omitted effort.

## Verification

- The requested Jest invocation passed all six tests in the asset spec.
- The lane-routing library TypeScript check passed.
- ESLint passed for both changed TypeScript files.

Ptah tools and skill discovery were unavailable. Inspection used PowerShell and ripgrep, and edits used the native patch tool.
