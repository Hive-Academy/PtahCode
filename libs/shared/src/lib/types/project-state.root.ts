/**
 * Workspace root key for the project-state queue, notification and renderer
 * overlay. Zod-free and Node-free, so the main barrel and the renderer can use
 * it. Host file operations keep the original spelling of the path.
 */
export function normalizeProjectRoot(path: string): string {
  let key = path.replace(/\\/g, '/').replace(/\/{2,}/g, '/');
  const hasDrive = /^[A-Za-z]:/.test(key);
  if (hasDrive) key = key.toLowerCase();
  if (key.length > 1 && key.endsWith('/')) key = key.slice(0, -1);
  // A bare drive root keeps its slash: `c:` alone means "current directory on c".
  if (hasDrive && key.length === 2) key = `${key}/`;
  return key;
}
