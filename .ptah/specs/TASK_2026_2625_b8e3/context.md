# Context

- Nightly Coverage fails in `mcp-bench`: the runner has no ripgrep. `ci.yml` installs it already.
- The MCP Bench Electron job fails: `dist/apps/ptah-electron/main.mjs` does not exist. The job never builds the app.
- Both full CLI jobs were cancelled at the 45-minute limit, so no benchmark verdict exists.
- Only a GitHub run can verify these changes.
