/**
 * Chrome preferences of the folders that Ptah owns: the temporary folder of a
 * sandbox session and the folder of a Ptah browser profile. Ptah never writes
 * the preferences of the user's own Chrome profile.
 */

import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import * as path from 'node:path';

/** "Preload pages" off: Chrome loads no page ahead of time. */
export const NO_PRELOAD_PREFERENCES = Object.freeze({
  net: Object.freeze({ network_prediction_options: 2 }),
});

function asRecord(value: unknown): Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

/**
 * The stored preferences. A missing file, and a file that is not JSON (Chrome
 * resets it anyway), give an empty object. Another read error is thrown.
 */
async function readPreferences(file: string): Promise<Record<string, unknown>> {
  let text: string;
  try {
    text = await readFile(file, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return {};
    }
    throw error;
  }
  try {
    return asRecord(JSON.parse(text));
  } catch (error) {
    if (error instanceof SyntaxError) {
      return {};
    }
    throw error;
  }
}

/**
 * Adds {@link NO_PRELOAD_PREFERENCES} to the profile folder and keeps every
 * other preference. Call it only while no Chrome has the folder open.
 */
export async function writeNoPreloadPreference(
  userDataDir: string,
): Promise<void> {
  const directory = path.join(userDataDir, 'Default');
  await mkdir(directory, { recursive: true, mode: 0o700 });
  const file = path.join(directory, 'Preferences');
  const stored = await readPreferences(file);
  const next = {
    ...stored,
    net: { ...asRecord(stored['net']), ...NO_PRELOAD_PREFERENCES.net },
  };
  // A rename replaces the file in one step, so no half-written file remains.
  const temporary = `${file}.ptah-tmp`;
  await writeFile(temporary, JSON.stringify(next), { mode: 0o600 });
  await rename(temporary, file);
}
