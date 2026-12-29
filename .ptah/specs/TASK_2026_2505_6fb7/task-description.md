# Requirements — TASK_2026_2505_6fb7

## Goal

Let a Ptah agent see the desktop and control the pointer and the keyboard on the Electron host.
Deliver the capability on Ubuntu with GNOME on Wayland first. Keep the user in control of every
session.

## Scope

- One shared contract for desktop capture and desktop input, used by the host and by the agents.
- An Electron host adapter that implements the contract.
- Session consent, single-agent ownership, a visible stop control, and user takeover.
- A Ubuntu GNOME Wayland backend that uses the ScreenCast portal and the RemoteDesktop portal.
- A Ubuntu test matrix for mixed DPI, multiple monitors, cancellation, and no forced focus.

The program splits this scope into four sequential phases. See `context.md` for the phase table.

## Out of scope

- Windows, macOS, Linux X11, Linux KDE and Linux wlroots backends. These stay deferred.
- Changes to the existing browser tools.
- Remote desktop control of another machine.
- Autonomous desktop control without user consent.

## Acceptance criteria

1. An agent on Ubuntu with GNOME on Wayland lists the monitors, captures a screen and a region,
   and sends pointer and keyboard input through the Electron host.
2. Every operation passes through the shared contract. No agent calls a platform API directly.
3. Capability detection reports each unsupported operation with a reason.
4. The host starts no desktop control without user consent in that session.
5. Only one agent holds desktop control at a time.
6. The user stops the control from a visible control, and the stop takes effect at once.
7. No code path requests programmatic window focus or window raise.
8. The Ubuntu test matrix passes for mixed DPI, multiple monitors and cancellation.

## Risks

| Risk | Impact | Mitigation |
|---|---|---|
| Privacy: a screen capture can contain private data, such as credentials, messages or documents of other applications. | High | Ask for consent per session. Show what the capture covers. Keep capture data out of logs. Delete the capture data when the session ends. |
| Security: an input channel can inject pointer and keyboard events into any application. | High | Bind the input channel to one consented session and one owning agent. Revoke the channel on stop and on takeover. Log every input operation. |
| Consent revocation: an agent can keep a stale portal session after the user revokes consent. | High | Treat revocation as the single source of truth. Close the portal session, and refuse each later operation. |
| A forced window focus can crash a third-party application. | High | Forbid programmatic focus and raise in the contract and in each backend. Test the rule in P4. |
| The portal consent dialog needs a human, so an unattended agent stalls. | Medium | Detect the stall, report the blocker, and never retry in a loop. |
| Mixed DPI and multiple monitors give wrong coordinates. | Medium | Define one coordinate space in the contract. Test it in P4. |

## Dependencies

P1 blocks P2. P2 blocks P3. P3 blocks P4.
