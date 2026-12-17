# Requirements — TASK_2026_2506_68e6

Phase P1 of TASK_2026_2505_6fb7. Read the epic `context.md` for the background and the
constraints.

## Goal

Define one shared contract for desktop capture and desktop input. Implement that contract in the
Electron host, so an agent reaches the desktop through the host and never through a platform API.

## Scope

- A shared library that holds the desktop control contracts. The library holds types and
  interfaces only. It depends on no host and on no renderer.
- Operations in the contract:
  - `listMonitors`: monitor identifier, logical size, physical size, scale factor and position.
  - `captureScreen`: a full capture of one monitor.
  - `captureRegion`: a capture of a rectangle on one monitor.
  - `movePointer`: move the pointer to a coordinate.
  - `click`: press and release a pointer button, with a button identifier and a click count.
  - `scroll`: scroll by a horizontal and a vertical amount.
  - `drag`: press a button, move along a path, and release the button.
  - `pressKeys`: press a key combination.
  - `typeText`: enter a text string.
- `getCapabilities`: report, per operation, whether the current host and platform support it, and
  give a reason for each unsupported operation.
- One coordinate space for the whole contract, with a defined origin and a defined unit. Each
  backend converts between that space and the native space of the platform.
- An Electron host adapter in `apps/ptah-electron` that implements the contract.
- MCP tool definitions that expose the operations to agents.
- A null backend for a platform with no implementation. It reports every operation as
  unsupported.

## Out of scope

- The Wayland portal backend. Phase P3 delivers it.
- Consent, ownership, the stop control and takeover. Phase P2 delivers them.
- Windows, macOS and other Linux backends.
- Window listing and per-window capture. The first contract covers monitors only.
- Any change to the existing browser tools.

## Acceptance criteria

1. The contract library builds, and its dependency graph adds no cycle. `validate-deps` passes.
2. The Electron host adapter implements every operation of the contract.
3. `getCapabilities` returns a result for every operation on every platform, and the result holds
   a reason for each unsupported operation.
4. An agent calls each operation through the MCP tools, and receives a typed result or a typed
   error.
5. On a platform with no backend, every operation reports "unsupported" with a reason, and the
   host stays stable.
6. No code path in this phase requests programmatic window focus or window raise.
7. Unit tests cover the coordinate conversion for a single monitor and for a scaled monitor.
8. No `any` type enters the contract.

## Risks

| Risk | Impact | Mitigation |
|---|---|---|
| Privacy: a capture result can contain private data of other applications. | High | Return capture data to the caller only. Keep the data out of logs and out of error messages. Define the retention rule in the contract. |
| Security: the input operations form an injection channel into any application. | High | Keep each operation behind the host adapter. Phase P2 adds consent and ownership before any agent can use the channel. |
| Consent revocation is not yet in the contract, so P2 may need a breaking change. | Medium | Add a session handle parameter to every operation now, and let P2 give that handle its meaning. |
| A wrong library boundary creates a cycle. | Medium | Keep the contract library free of host and renderer imports. Run `validate-deps` before the push. |
| The contract fits GNOME only, and blocks a later backend. | Medium | Review the operation set against the Windows and macOS APIs before the contract is frozen, but implement neither. |

## Dependencies

Depends on the epic TASK_2026_2505_6fb7. Blocks TASK_2026_2507_79f0.
