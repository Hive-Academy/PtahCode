import type { DesktopOperation } from '@ptah-extension/desktop-control-contracts';

const DESKTOP_OPERATION_TABLE: Readonly<Record<DesktopOperation, true>> = {
  listMonitors: true,
  captureScreen: true,
  captureRegion: true,
  movePointer: true,
  click: true,
  scroll: true,
  drag: true,
  pressKeys: true,
  typeText: true,
};

/** All operations defined by `DesktopControlPort`, in canonical order. */
export const DESKTOP_OPERATIONS: readonly DesktopOperation[] = Object.keys(
  DESKTOP_OPERATION_TABLE,
) as DesktopOperation[];

/** Syntax pattern for host-issued monitor identifiers (`m` + 8 lowercase hex digits). */
export const MONITOR_ID_PATTERN = /^m[0-9a-f]{8}$/;

/** Maximum number of monitors exposed by the host per list call. */
export const MAX_MONITORS = 16;

/** Upper bound on logical and physical monitor dimension sizes. */
export const MAX_MONITOR_SIZE = 1_000_000;
