# Round-two fixes for removed worktree task links

## Baseline

The focused session RPC suite reproduced the coordinator's S1 failure. Its mock received two worktree inventory requests for one page. The run passed the other 180 tests.

```powershell
$env:NODE_OPTIONS='--max-old-space-size=6144'
npx jest --config libs/backend/rpc-handlers/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/rpc-handlers/src/lib/handlers/session-rpc.handlers.spec.ts
```
