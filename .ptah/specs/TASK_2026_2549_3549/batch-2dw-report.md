# Batch 2D-W

**Contract addition approved by the coordinator.** `PiToolResult.outcome` now accepts `'cancelled'` for an approval cancellation. The 2D-H gate adapter should pass through `PiGateRefusal('cancelled', 'Approval cancelled')`. The model receives “Approval cancelled” for this outcome and “The user denied this action” for `'denied'`. A turn interrupt revokes the outstanding operation and suppresses late replies.

## Files and host joins

All TypeScript changes are in `apps/ptah-electron/src/di/pi/`.

- `pi-protocol.ts` adds required `PiOpenMessage.promptProfile: 'small' | 'full'`, exports `PI_SMALL_EDIT_SCHEMA` for both worker and host, and sets `PI_INFERENCE_REQUEST_BYTES` to 4 MiB. The host lane imports the schema from the protocol. No host implementation enters the worker.
- `pi-runtime.ts` and `pi-runtime.spec.ts` reserve the actual live session before awaiting the descriptor. `PiRuntimePorts.describe(request, { nativeSessionId, processGeneration, port }, signal)` resolves to the model, catalog, instructions, toolProfile and promptProfile fields of PiOpenMessage. The port is the returned session. While description is pending the runtime races cancellation and watches enable generation every 100 ms. A refused descriptor leaves no journal or process. Disposal, disable, external cancellation, concurrent open, pending close, late exit and retries have focused coverage.
- The optional `PiRuntimePorts.lifecycle(event): void` gets runId, nativeSessionId, processGeneration and a type of opened, turn-started, turn-ended, turn-stopped or closed. Turn facts include turnId. A user interrupt emits turn-stopped once. Other ends emit turn-ended. Full closure revokes host work without waiting for worker exit. Per decision 33, `PiLiveSession.close(options?: { readonly idle?: boolean }): Promise<void>` delays an idle release fact until retirement. Only idle release carries idle true. A concurrent full close wins. Observer exceptions are contained. Permission changes stay in the host.
- `pi-isolation.ts` implements the outcome addition above. The long deadline in pi-runtime is 660 seconds for bash, ptah_run_check, ptah_run_check_wait, ptah_agent_spawn and ptah_agent_message. Other tools keep 90 seconds.
- `pi-worker.ts` and `pi-worker.spec.ts` validate the catalog, use SDK proxy tools, and wrap the pinned SDK search extension. The SDK allowlist activates matches, so the worker explicitly selects direct tools and search after binding. Coding includes the four native proxies, apps omits them and disabled exposes nothing. Gate must return the approved query and optional limit as JSON. Only then does SDK search load matching declarations. Tool execution uses the original event arguments keyed by stable SDK call ID because SDK validation can coerce values. The host owns alias decoding and small edit conversion.
- `pi-inference.ts` and `pi-inference.spec.ts` enforce the shared cap on incoming UTF-8 and final serialized bytes. The composition adapter serializes the validated object once for request preparation. The working window is min(loaded, 262144). Automatic compaction uses scripted provider usage at 128000, 200000 and 1000000 loaded tokens and checks a retained fact.

## Transport

One full request occupies 64 payload chunks plus envelope overhead, at four outstanding 64 KiB chunks. The test exercises the exact cap and one byte over. Existing 16 MiB record and outbound queue limits, 32 MiB per second, 16384 frames per second and 256 MiB per turn bound aggregate traffic. A single maximum request fits with room for envelope and acknowledgements. Repeated large continuations still consume those budgets. The queue limit bounds encoded records, not total V8 heap. No heap benchmark was run.

## Verification

Commands ran sequentially. P is `apps/ptah-electron/src/di/pi/` including the trailing slash.

- `npx prettier --write ${P}pi-{protocol,isolation,worker,worker.spec,runtime,runtime.spec,inference,inference.spec}.ts` succeeded.
- `npx eslint ${P}pi-{protocol,isolation,worker,worker.spec,runtime,runtime.spec,inference,inference.spec}.ts` exited 0 with no errors and two max-lines warnings, pi-runtime and pi-worker. Earlier formatting and lint covered the same list before pi-isolation was added.
- `npx tsc --noEmit --project apps/ptah-electron/tsconfig.pi-worker.json` initially exposed a generic SDK registration mismatch. Keeping the wrapper inside the generic callback fixed it. Subsequent runs including the final check passed.
- `npx jest --config apps/ptah-electron/jest.config.ts --runInBand --coverage=false --runTestsByPath ${P}pi-worker.spec.ts` passed 13 tests. A new catalog fixture then shadowed the existing worker entry path and failed compilation. Renaming it fixed the error and 23 tests passed. The later combined runs also checked invalid nested schema types.
- `npx jest --config apps/ptah-electron/jest.config.ts --runInBand --coverage=false --runTestsByPath ${P}pi-{runtime,inference}.spec.ts` passed 116 tests and then 118 with the transport and idle race cases.
- `npx jest --config apps/ptah-electron/jest.config.ts --runInBand --coverage=false --runTestsByPath ${P}pi-{inference,isolation,runtime,worker}.spec.ts` passed 146 tests, then **147 tests in four suites** after the approval outcome addition. Both OpenAI-compatible and Anthropic scripted streams cover refusal, retry, approved discovery, next-request declaration and original aliased arguments.
- Scoped `ptah_get_diagnostics` returned unavailable after 45 seconds twice, initially on seven paths and then on all eight changed TypeScript files. No separate host compiler verdict is available. The dependency graph also reported incomplete coverage.

## Limits

The worker tests run the pinned SDK in a Node child with an IPC adapter, synthetic traffic and fake keys. Catalog fixtures exercise both provider protocols. The complete production catalog, host composition end to end, packaged Electron utility process and real providers remain unverified here. No build, installation, live model call or repository-wide verification ran.
