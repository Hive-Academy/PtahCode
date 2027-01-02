export {
  capturePixelToLogical,
  isRectInside,
  monitorAt,
  rebaseToPrimary,
  rectToMonitorPhysical,
  toMonitorPhysical,
  type PhysicalPoint,
} from './lib/coordinates';
export { CapabilityFirstDesktopPort } from './lib/capability-first-port';
export {
  DEFAULT_DESKTOP_AUDIT_RETENTION_DAYS,
  DesktopAuditLog,
  MAX_DESKTOP_AUDIT_RETENTION_DAYS,
  type DesktopAuditFs,
  type DesktopAuditLogDeps,
} from './lib/desktop-audit-log';
export {
  DesktopControlService,
  type DesktopControlServiceOptions,
} from './lib/desktop-control.service';
export {
  DEFAULT_AUDIT_TIMEOUT_MS,
  DEFAULT_CHALLENGE_TTL_MS,
  DEFAULT_CLOSE_TIMEOUT_MS,
  DEFAULT_HANDOFF_TIMEOUT_MS,
  DEFAULT_IDLE_TIMEOUT_MS,
  DEFAULT_SETTLE_TIMEOUT_MS,
  DesktopGrantService,
  type DesktopGrantServiceDeps,
  type DesktopGrantTimers,
} from './lib/desktop-grant.service';
export {
  buildUnavailableCapabilities,
  createDesktopError,
  formatUnsupportedReason,
  getErrorMessage,
  getRefusalMessage,
  normalizePlatform,
} from './lib/messages';
export { deriveMonitorId } from './lib/monitor-id';
export { NullDesktopBackend } from './lib/null-desktop-backend';
export {
  DESKTOP_AUDIT_OUTCOMES,
  DESKTOP_COORDINATE_OPERATIONS,
  DESKTOP_GRANT_REFUSAL_REASONS,
  DESKTOP_HANDOFF_HINT_ID,
  DESKTOP_OPERATIONS,
  DESKTOP_OPERATION_CLASSES,
  DESKTOP_POINTER_OPERATIONS,
  DESKTOP_RECOVERY_HINTS,
  DESKTOP_WAITING_APPROVAL_KINDS,
  MAX_MONITORS,
  MAX_MONITOR_SIZE,
  MONITOR_ID_PATTERN,
} from './lib/operations';
export { toSessionHandle } from './lib/session-handle';
