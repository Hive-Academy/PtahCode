export {
  capturePixelToLogical,
  isRectInside,
  monitorAt,
  rebaseToPrimary,
  rectToMonitorPhysical,
  toMonitorPhysical,
  type PhysicalPoint,
} from './lib/coordinates';
export { DesktopControlService } from './lib/desktop-control.service';
export {
  buildUnavailableCapabilities,
  createDesktopError,
  formatUnsupportedReason,
  getErrorMessage,
  normalizePlatform,
} from './lib/messages';
export { deriveMonitorId } from './lib/monitor-id';
export { NullDesktopBackend } from './lib/null-desktop-backend';
export {
  DESKTOP_OPERATIONS,
  MAX_MONITORS,
  MAX_MONITOR_SIZE,
  MONITOR_ID_PATTERN,
} from './lib/operations';
export { toSessionHandle } from './lib/session-handle';
