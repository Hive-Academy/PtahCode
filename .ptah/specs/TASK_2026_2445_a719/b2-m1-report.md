# B2 M1 owner routing

Implemented D13. The shared Claude options builder now picks the first nonblank parent id, then the resume id, then the lane routing id for prompts. The adapter forwards both ids independently and has no duplicate precedence logic. SDK resume and assembly ownSessionId continue to use the lane's resume id.

## Files changed

- libs/backend/cli-agent-runtime/src/lib/claude/claude-sdk-lane-options.ts
- libs/backend/cli-agent-runtime/src/lib/claude/claude-sdk-lane-options.spec.ts
- libs/backend/cli-agent-runtime/src/lib/cli-agents/cli-adapters/claude-cli.adapter.spec.ts
- libs/backend/cli-agent-runtime/src/lib/claude/claude-sdk-lane-runner.spec.ts
- libs/backend/cli-agent-runtime/src/lib/ptah-cli/ptah-cli-registry-permission-routing.spec.ts

The options tests check both callback arguments for a resumed lane with an owner, missing or blank owner, parent only and neither id. They verify SDK resume remains independent and a yolo lane with an owner creates no callback. The adapter, runner and Ptah CLI registry specs previously asserted resume-first routing through the shared builder. Their expectations now match owner-first routing.

## Focused checks

```sh
npx jest --config libs/backend/cli-agent-runtime/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/cli-agent-runtime/src/lib/claude/claude-sdk-lane-options.spec.ts libs/backend/cli-agent-runtime/src/lib/claude/claude-sdk-lane-runner.spec.ts libs/backend/cli-agent-runtime/src/lib/cli-agents/cli-adapters/claude-cli.adapter.spec.ts
npx tsc --noEmit --project libs/backend/cli-agent-runtime/tsconfig.lib.json
npx tsc --noEmit --project libs/backend/cli-agent-runtime/tsconfig.spec.json
npx eslint libs/backend/cli-agent-runtime/src/lib/claude/claude-sdk-lane-options.ts libs/backend/cli-agent-runtime/src/lib/claude/claude-sdk-lane-options.spec.ts libs/backend/cli-agent-runtime/src/lib/claude/claude-sdk-lane-runner.spec.ts libs/backend/cli-agent-runtime/src/lib/cli-agents/cli-adapters/claude-cli.adapter.spec.ts
npx jest --config libs/backend/cli-agent-runtime/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/cli-agent-runtime/src/lib/ptah-cli/ptah-cli-registry-permission-routing.spec.ts
npx tsc --noEmit --project libs/backend/cli-agent-runtime/tsconfig.spec.json
npx eslint libs/backend/cli-agent-runtime/src/lib/ptah-cli/ptah-cli-registry-permission-routing.spec.ts
```

All 274 tests passed across four suites (248 Claude and 26 Ptah CLI). Both TypeScript projects passed, including a repeat spec check after updating the Ptah CLI assertion. ESLint exited zero with seven existing non-null assertion warnings in the adapter spec. Node warned about the Jest config module format and continued successfully.

## Residual risks

No live Electron delivery check was run. The builder uses the supplied owner id without checking tab liveness. D13 accepts M2, so explicit Always allow rules still apply to the owner session.

