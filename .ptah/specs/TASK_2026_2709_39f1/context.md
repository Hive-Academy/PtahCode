# Permission controls on a paired device

## Goal

A paired device can do what the desktop can with permissions. This task is one
part of a larger remote parity program and builds on the settings task
TASK_2026_2708_b0db. The desktop behaviour stays the same.

## Decisions

- Full Auto (`yolo`) and "always allow" work from a paired device. The page asks
  for the same confirmation as the desktop where the desktop asks.
- The permission-level settings follow: the keys in
  `REMOTE_PERMISSION_SETTING_KEYS`, the automatic approval and external caller
  fields of `agent:setConfig`, and the Codex sandbox setting.
- Signing out all devices and turning remote access off work from a paired
  device, with a confirmation. The page ends in a clear state afterwards and
  does not reconnect in a loop.
- Adding a device stays on the desktop. Every `remoteAccess:*` method that
  creates a pairing code, resumes pairing, or changes the address or exposure
  that a pairing depends on stays closed. `remoteAccess:getStatus` stays closed
  because no page needs it.
- The capability snapshot moves to version 2 (`permissionCeiling: 'yolo'`,
  `alwaysAllow: true`). A page that does not know version 2 treats the host as
  unknown and hides the new controls. A page that sees version 1 does the same.
- The host cannot tell a confirmed call from an unconfirmed one, as on the
  desktop: the confirmation is a step in the page.

## Out of scope

Bot approval rules, machine profiles and settings import follow in later parts.
