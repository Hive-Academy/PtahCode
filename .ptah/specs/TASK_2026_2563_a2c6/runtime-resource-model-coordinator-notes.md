# Coordinator notes on runtime-resource-model-proposal.md (2026-12-20)

Status: not approved. Revise after research-7, then independent review (not antigravity).

1. `os.freemem()` on Linux already returns MemAvailable. Measured with Node 26.15 / libuv 1.52.1: freemem 7.35 GiB, MemFree 0.97, MemAvailable 7.35.
   My own brief said the opposite; it was wrong for Linux. Electron's bundled Node must be checked the same way. The case for a new memory
   reader exists only for macOS, and needs a macOS measurement first. No change to the three existing gates on Linux and Windows on this basis.
2. Reject the lane count cap `floor(logicalCpus / 6)` under pressure. Provider CLIs used 1.1 GB and 0.05 cores for 16 processes, so the count is
   not the cost. The user's workflow depends on many lanes. Keep memory admission only.
3. Finished-lane buffers (D4): constants confirmed (`agent-process-manager-helpers.ts`: 50,000 events, 30 min). The real size is unmeasured.
   Order of PR 3b depends on research-7.
4. Accept for revision: one monitor in `vscode-core` with contributor ports; no Electron import in shared libraries; idle teardown of the
   embedder under memory pressure; memory admission for diagnostics runs; usage by owner and workspace on demand only.
5. PR 3a must not ship as a monitor without a consumer. Join it with its first decision.
6. User decision, not ours: battery pacing default and the place of the usage view. Ask at that phase, with the measurements.
