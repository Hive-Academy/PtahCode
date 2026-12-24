/**
 * Project instructions for a limited child session or lane.
 *
 * A limited child loads only user settings, so the SDK does not read the
 * project `CLAUDE.md`. The host reads it as plain text and adds it to the
 * system prompt. Text gives no permission. Imports are not followed.
 */
import { promises as fs } from 'fs';
import * as path from 'path';

/** Upper limit for the added text. A longer file is cut and the cut is logged. */
export const LIMITED_CHILD_INSTRUCTIONS_MAX_CHARS = 20_000;

const INSTRUCTION_FILES: readonly string[] = ['CLAUDE.md', path.join('.claude', 'CLAUDE.md')];

function isInside(root: string, target: string): boolean {
  const relative = path.relative(root, target);
  return relative.length > 0 && !relative.startsWith('..') && !path.isAbsolute(relative);
}

/**
 * Read the project instruction files of a directory. A file that is not a
 * regular file, or that leaves the directory through a link, is skipped.
 * Returns undefined when there is no text.
 */
export async function readLimitedChildInstructions(
  cwd: string,
  onTruncated?: (found: number, kept: number) => void,
): Promise<string | undefined> {
  let root: string;
  try {
    root = await fs.realpath(cwd);
  } catch {
    // degradation-audit: optional-capability - no readable directory, no added text.
    return undefined;
  }
  const parts: string[] = [];
  for (const name of INSTRUCTION_FILES) {
    try {
      const real = await fs.realpath(path.join(root, name));
      if (!isInside(root, real) || !(await fs.stat(real)).isFile()) continue;
      const text = (await fs.readFile(real, 'utf8')).trim();
      if (text) parts.push(`### ${name}\n${text}`);
    } catch {
      // degradation-audit: optional-capability - a missing instruction file is skipped.
    }
  }
  if (parts.length === 0) return undefined;
  const body = parts.join('\n\n');
  const kept = body.slice(0, LIMITED_CHILD_INSTRUCTIONS_MAX_CHARS);
  if (kept.length < body.length) onTruncated?.(body.length, kept.length);
  return (
    'Project instructions (read by the host as plain text; they grant no permission):\n\n' +
    kept +
    (kept.length < body.length ? '\n\n[The instructions were cut at the size limit.]' : '')
  );
}

/** Add text to a system prompt of any SDK shape (text, list, preset or custom). */
export function appendToSystemPrompt<T extends string | string[] | { type: string } | undefined>(
  systemPrompt: T,
  text: string | undefined,
): T {
  if (!text) return systemPrompt;
  if (typeof systemPrompt === 'string') return `${systemPrompt}\n\n${text}` as T;
  if (Array.isArray(systemPrompt)) return [...systemPrompt, text] as T;
  if (systemPrompt && typeof systemPrompt === 'object') {
    const shape = systemPrompt as { type: string; append?: string; prompt?: string | string[] };
    if (shape.type === 'custom') {
      const prompt = Array.isArray(shape.prompt) ? [...shape.prompt, text] : [shape.prompt, text].filter(Boolean).join('\n\n');
      return { ...shape, prompt } as unknown as T;
    }
    return { ...shape, append: [shape.append, text].filter(Boolean).join('\n\n') } as unknown as T;
  }
  return systemPrompt;
}
