# Context

The packaged Linux package already ships `resources/sandbox-runtime/node`. The worker runs the engine
in its own process through `withEngine`, and nothing passed the runtime path to the engine there.

Change: `withEngine` calls `configureHostScriptRuntime` before the bootstrap. The helper finds the
runtime from `process.resourcesPath` or from the folder that holds `app.asar` (the worker does not
get `resourcesPath` in run-as-node mode). No packaging change.

Depends on PR 2002 (the engine side). Open the PR against `main` after PR 2002 is merged.
