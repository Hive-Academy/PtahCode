# Context — TASK_2026_2505_6fb7

## Background

A Codex CLI lane tried to use computer use on Ubuntu with GNOME on Wayland. The lane could not
capture the screen or send input. The lane recorded these facts:

- GNOME Shell 50.1 refuses a direct Shell screenshot call. The call returns
  `org.freedesktop.DBus.Error.AccessDenied` with the message "Screenshot is not allowed".
- The target window had no Xwayland entry, so an X11 tool could not see it.
- The GNOME ScreenCast portal and the RemoteDesktop portal are present. Each portal needs a
  client implementation and explicit user consent.

Ptah agents today have browser tools only for visual interaction. An agent cannot look at a
native application window, and it cannot move the pointer or press a key outside a browser.

## Goal of the program

Give Ptah agents native desktop capture and native desktop input on the Electron host. Keep the
contracts in a shared library. Keep the first backend on Ubuntu with GNOME on Wayland, and build
it only on supported portals.

## Constraints that apply to every phase

- Electron first. The desktop host is `apps/ptah-electron`.
- Contracts live in a shared library. Respect the library boundaries of the workspace, and add no
  circular dependency.
- Never use programmatic window focus or window raise. A GTK focus request crashed a third-party
  application during the earlier investigation.
- Capability detection decides what an agent may call. An unsupported operation reports a clear
  reason, and never a silent failure.
- One agent controls the desktop at a time. The user can stop the control at any moment.

## Phase table

| Phase | Task ID | Pull request | State |
|---|---|---|---|
| Epic (this carrier) | TASK_2026_2505_6fb7 | — | backlog |
| P1 contracts and Electron host adapter | TASK_2026_2506_68e6 | #2082 | in review |
| P2 consent, ownership, stop and takeover | TASK_2026_2507_79f0 | — | backlog |
| P3 Ubuntu GNOME Wayland portal backend | TASK_2026_2508_0b10 | — | backlog |
| P4 Ubuntu test matrix | TASK_2026_2509_52b9 | — | backlog |

The session that changes the state of a phase updates the row in the same pull request.

## Deferred follow-ups

Do not file these tasks now. File each one after P4 completes, and only when the user asks for
that platform.

| Follow-up | Reason to defer |
|---|---|
| Windows backend | Needs a separate capture and input path. Ubuntu is the first target. |
| macOS backend | Needs the screen recording and accessibility permissions of the platform. |
| Linux X11 backend | A second Linux path. It adds value only after the Wayland path works. |
| Linux KDE backend | KDE supplies the same portals with a different implementation. Test later. |
| Linux wlroots backend | A third compositor family with its own portal backend. |

## Open questions for P1

- Which library holds the contracts, and which existing library owns the host port.
- How the MCP tool surface reports a partial capability, for example capture without input.
- How an agent addresses a monitor when the monitor set changes during a session.
