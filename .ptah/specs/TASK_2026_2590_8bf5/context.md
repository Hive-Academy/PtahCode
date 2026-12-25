# Context

Tighten the execution context of `execute_code`.

## Goal

The code of an `execute_code` call runs in a short-lived, restricted process instead of the host
process. The `ptah.*` API, its scoping, abort signal and caller context stay in the host. Only text
frames of bounded size cross between the two sides, and the host checks every frame.

## Scope

- `libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-core/`: engine, process host, wire format.
- A packaged-app check that the app can start the restricted process.

## Kept interfaces

`executeCode(code, timeout, { ptahAPI, logger, signal })`, `serializeResult`, `wrapCodeForExecution`,
`getExecutionAbortSignal`, `getExecutionEndedSignal`, `EXECUTION_CANCELLED_MESSAGE`. The Pi chat
harness and every other caller keep using them unchanged.
