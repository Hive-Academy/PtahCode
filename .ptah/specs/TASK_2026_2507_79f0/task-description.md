# Requirements — TASK_2026_2507_79f0

Phase P2 of TASK_2026_2505_6fb7. Read the epic `context.md` for the background and the
constraints.

## Goal

Put the user in control of desktop access. Ask for consent per session, give desktop control to
one agent at a time, show a stop control, and let the user take the desktop back at any moment.

## Scope

- A consent record per session. The record holds the consented operation classes, for example
  capture only or capture and input, and the time of the consent.
- A consent prompt in the renderer. The prompt names the agent, names the operations, and states
  that a capture can contain private data.
- An exclusive desktop control lease. The host grants the lease to one agent. A second agent that
  asks for the lease receives a refusal with the identifier of the current holder.
- Lease expiry after an idle period, and lease release when the agent turn ends.
- A stop control in the renderer. The control stays visible while any agent holds the lease.
- User takeover: a user action revokes the lease at once and closes the backend session.
- A refusal for every operation that arrives after a revocation, with a clear reason.
- An audit log of each desktop operation: the session, the agent, the operation and the time. The
  log records no capture data.

## Out of scope

- The Wayland portal backend. Phase P3 delivers it.
- Changes to the operation set of the contract.
- Per-application or per-window consent. The first version consents per session.
- Persistent consent across sessions.
- Windows, macOS and other Linux backends.

## Acceptance criteria

1. The host refuses every desktop operation in a session with no consent record.
2. The consent prompt states the operations and the privacy effect before the user accepts.
3. Only one agent holds the lease at a time. A concurrent request receives a refusal.
4. The stop control is visible while an agent holds the lease, and hidden when no agent holds it.
5. A stop action or a takeover revokes the lease, closes the backend session, and makes every
   later operation fail with a revocation reason.
6. The revocation takes effect before the next operation runs. No operation in flight continues
   after the revocation completes.
7. The audit log holds one entry per operation, and holds no capture data.
8. A visual check of the consent prompt and the stop control passes in both themes.
9. Unit tests cover lease grant, lease refusal, lease expiry and revocation.
10. While a desktop control grant, a consent request or a user handoff is active, Ptah accepts no approval from any source: permission cards, question answers, consent dialogs, review cards for bots and skills, settings that widen agent permissions, installs and pairing. Stop and revoke always work. Tests use a simulated input source and never the real desktop.
11. No grant is possible before the masking of typed desktop text is on main and tested, and before the approval check of criterion 10 is in place at every call site.

## Risks

| Risk | Impact | Mitigation |
|---|---|---|
| Privacy: a user accepts consent without understanding that a capture can show private data. | High | State the privacy effect in the prompt text. Name the operation classes. Do not preselect the input class. |
| Security: a stale lease lets an agent inject input after the user stops it. | High | Make the revocation the single source of truth. Close the backend session, and check the lease on every operation. |
| Consent revocation races an operation in flight. | High | Check the lease at the start of each operation, and cancel an operation in flight on revocation. Test the race. |
| The stop control is hidden behind another view, so the user cannot reach it. | Medium | Mount the control in a host-level surface. Verify it in the visual check. |
| An idle timeout ends a long, legitimate task. | Medium | Reset the idle timer on each operation, and report the expiry clearly so the agent can ask again. |

## Dependencies

Depends on TASK_2026_2506_68e6. Blocks TASK_2026_2508_0b10.
