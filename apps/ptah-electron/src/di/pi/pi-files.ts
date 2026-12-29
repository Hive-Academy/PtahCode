/**
 * Whether only this user can use the file or folder. Windows has no such mode
 * bits; there the folder is in the user's profile, which Windows protects.
 */
export function isPrivateMode(mode: number): boolean {
  return process.platform === 'win32' || (mode & 0o077) === 0;
}
