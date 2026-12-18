# Requirements — TASK_2026_2508_0b10

Phase P3 of TASK_2026_2505_6fb7. Read the epic `context.md` for the background and the
constraints.

## Goal

Implement the Ubuntu GNOME Wayland backend of the desktop control contract. Capture through the
xdg-desktop-portal ScreenCast portal with PipeWire. Send input through the RemoteDesktop portal.

## Scope

- A backend that registers for Linux with Wayland, and that the host selects when the portals are
  present.
- Capture path:
  - Open a ScreenCast portal session, select the monitor sources, and start the stream.
  - Read frames from the PipeWire stream, and convert one frame into the image format of the
    contract.
  - Implement `captureRegion` as a crop of a monitor frame.
- Input path:
  - Open a RemoteDesktop portal session with the pointer and keyboard device types.
  - Map `movePointer`, `click`, `scroll` and `drag` to the pointer methods of the portal.
  - Map `pressKeys` and `typeText` to the keyboard methods of the portal.
- Monitor listing from the portal stream metadata, with the scale factor of each monitor.
- Portal probe at startup, which fills `getCapabilities`. A missing portal, a missing PipeWire
  runtime or a refused consent each give a distinct reason.
- A clear error when GNOME Shell refuses a call, including the D-Bus error name.

## Out of scope

- Any direct GNOME Shell screenshot call. GNOME Shell 50.1 refuses it with
  `org.freedesktop.DBus.Error.AccessDenied`.
- Any X11 or Xwayland fallback path.
- Any programmatic window focus or window raise. This rule has no exception.
- Per-window capture and window listing.
- Windows, macOS, Linux X11, Linux KDE and Linux wlroots backends.
- The test matrix. Phase P4 delivers it.

## Acceptance criteria

1. On Ubuntu with GNOME on Wayland, the backend lists every connected monitor with its scale
   factor.
2. `captureScreen` returns a correct image of the selected monitor, and `captureRegion` returns
   the requested rectangle of it.
3. The pointer and keyboard operations reach a native application window, and no operation needs
   a window focus request.
4. The portal consent dialog appears once per portal session. The backend never retries a refused
   consent in a loop.
5. A refused consent, a missing portal and a missing PipeWire runtime each report a distinct
   reason through `getCapabilities`.
6. A stop or a takeover from phase P2 closes the ScreenCast session and the RemoteDesktop session.
7. The backend contains no call to a GNOME Shell screenshot interface, and no focus or raise call.
   A test or a lint rule proves this.
8. A session that ends leaves no open portal session and no PipeWire stream.

## Risks

| Risk | Impact | Mitigation |
|---|---|---|
| Privacy: a ScreenCast stream can show every window on the monitor, including private data. | High | Start the stream only after the consent of phase P2 and the portal consent. Keep one frame in memory for the shortest time. Keep frames out of logs. |
| Security: the RemoteDesktop portal injects input into any application on the desktop. | High | Bind the portal session to the lease of phase P2. Close the session on revocation. |
| Consent revocation leaves a portal session open, so capture continues. | High | Close both portal sessions in the revocation path, and assert the closure in a test. |
| A focus or raise request crashes a third-party application. | High | Implement no focus or raise call. Add a lint rule or a test that fails on such a call. |
| GNOME Shell changes the portal behavior in a later version. | Medium | Report the D-Bus error name in each failure, so a later break is identifiable. |
| The PipeWire client adds a native dependency that complicates the Electron package. | Medium | Evaluate the client choice early. Record the decision in `context.md`. Keep the backend optional at load time. |
| Mixed DPI gives wrong pointer coordinates. | Medium | Convert through the one coordinate space of the contract, and test the conversion in phase P4. |

## Dependencies

Depends on TASK_2026_2507_79f0. Blocks TASK_2026_2509_52b9.
