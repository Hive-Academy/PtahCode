/** True for the refusal of the host while an agent controls the desktop. */
export function isDesktopGrantRefusal(error: unknown): boolean {
  return (
    error instanceof Error &&
    'errorCode' in error &&
    error.errorCode === 'DESKTOP_GRANT_ACTIVE'
  );
}
