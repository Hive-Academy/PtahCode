import { createHash } from 'node:crypto';
import { realpath } from 'node:fs/promises';
import * as path from 'node:path';
import { PHASE_KINDS, SPEC_ROOT_SEGMENTS, type PhaseKind } from '@ptah-extension/shared';
import type { HostPhase } from '@ptah-extension/lane-routing';

type Phase = HostPhase;
type Form = 'table' | 'heading' | 'list';
type Row = { anchor: string; token: string; title: string };

const TASK_ID = /^TASK_\d{4}_\d{3,}(?:_[0-9a-z]{4})?$/;
const PHASE_ID = /^[a-z0-9][a-z0-9._-]{0,63}$/i;
const REVIEW_KINDS = new Set<PhaseKind>(['review', 'document-review', 'visual-review']);
const KINDS: ReadonlyArray<readonly [RegExp, PhaseKind]> = [
  [/\b(document[- ]review|doc[- ]review|plan[- ]review)\b/i, 'document-review'],
  [/\b(visual[- ]review|ui[- ]review|screenshot[- ]review)\b/i, 'visual-review'],
  [/\b(architecture|architect)\b/i, 'architecture'],
  [/\bdesign\b/i, 'design'],
  [/\bbatch\b/i, 'batch'],
  [/\b(plan|spec)\b/i, 'plan'],
  [/\b(review|audit)\b/i, 'review'],
  [/\b(research|investigate|spike)\b/i, 'research'],
  [/\b(test|tests|qa|verify)\b/i, 'tests'],
  [/\b(doc|docs|readme)\b/i, 'docs'],
  [/\b(implement|build|code|fix)\b/i, 'implement'],
  [/\bcompletion\b/i, 'completion'],
];
void PHASE_KINDS;

export function normalizePlan(text: string): string {
  return text.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n').trimEnd();
}

export function planHash(text: string): string {
  return createHash('sha256').update(normalizePlan(text)).digest('hex');
}

function unfencedLines(text: string): string[] {
  let fence: string | undefined;
  return normalizePlan(text).split('\n').map((line) => {
    const marker = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line);
    if (fence) {
      if (marker && marker[1][0] === fence[0] &&
          marker[1].length >= fence.length && !marker[2].trim()) fence = undefined;
      return '';
    }
    if (!marker) return line;
    fence = marker[1];
    return '';
  });
}

function cells(line: string): string[] {
  if (!line.includes('|')) return [];
  return line.trim().replace(/^\||\|$/g, '').split('|').map((cell) => cell.trim());
}

function tableRows(lines: string[]): Row[] {
  const rows: Row[] = [];
  for (let index = 0; index + 1 < lines.length; index++) {
    const header = cells(lines[index]);
    const separator = cells(lines[index + 1]);
    if (!/^(batch|phase|id|step|#)$/i.test(header[0] ?? '') ||
        separator.length !== header.length ||
        !separator.every((cell) => /^:?-+:?$/.test(cell))) continue;
    index += 2;
    for (; index < lines.length; index++) {
      const row = cells(lines[index]);
      if (!row.length) break;
      rows.push({ anchor: header[0], token: row[0], title: row.slice(1).join(' ') });
    }
    index--;
  }
  return rows;
}

function headingRows(lines: string[]): Row[] {
  return lines.flatMap((line) => {
    const heading = /^ {0,3}#{1,6}\s+(?:(phase|batch|step|stage)\s+)?(\S+?)([:.)-])\s+(.+)$/i.exec(line);
    if (!heading || (!heading[1] && heading[3] === '-')) return [];
    return [{ anchor: heading[1] ?? 'phase', token: heading[2], title: heading[4] }];
  });
}

function listRows(lines: string[]): Row[] {
  return lines.flatMap((line) => {
    const item = /^(?:[-*]|(\d+)\.)\s+(.+)$/i.exec(line);
    if (!item) return [];
    const match = /^(?:(phase|batch|step|stage)\s+)?(?:\*\*([^*]+)\*\*|(\S+?))[:.)-]?\s+(.+)$/i.exec(item[2]);
    if (!match) return item[1] ? [{ anchor: 'phase', token: item[1], title: item[2] }] : [];
    const token = match[2] ?? match[3];
    if (item[1] && !match[1] && !match[2] && !/\d/.test(token)) {
      return [{ anchor: 'phase', token: item[1], title: item[2] }];
    }
    return [{ anchor: match[1] ?? 'phase', token, title: match[4] }];
  });
}

export function extractPhases(
  text: string,
  onDuplicate: () => void = () => undefined,
): { phases: Phase[]; source: 'plan' | 'fallback'; form: Form | null } {
  const lines = unfencedLines(text);
  const forms = [['table', tableRows], ['heading', headingRows], ['list', listRows]] as const;
  for (const [form, parse] of forms) {
    const phases: Phase[] = [];
    const rowTitles = new Map<string, string>();
    const seen = new Set<string>();
    for (const row of parse(lines)) {
      const token = row.token.replace(/\*\*|`/g, '');
      if (!PHASE_ID.test(token)) continue;
      const anchor = row.anchor.toLowerCase();
      const prefix = anchor === 'id' || anchor === '#' ? 'phase' : anchor;
      const id = /^\d+$/.test(token) ? `${prefix}-${token}` : token;
      if (id.length > 64) continue;
      const kind = KINDS.find(([pattern]) => pattern.test(row.title))?.[1] ??
        (anchor === 'batch' ? 'batch' : undefined);
      if (!kind) continue;
      if (seen.has(id)) {
        onDuplicate();
        continue;
      }
      seen.add(id);
      rowTitles.set(id, row.title);
      phases.push({ id, kind });
      if (phases.length === 100) break;
    }
    if (phases.length) {
      const allIds = new Set(phases.map((phase) => phase.id));
      const linked = phases.map((phase) => {
        if (!REVIEW_KINDS.has(phase.kind)) return phase;
        const title = rowTitles.get(phase.id) ?? '';
        const match = /\breviews?(?:\s+of)?[:\s]+([a-z0-9._-]+(?:(?:\s*,\s*|\s+and\s+|\s+)[a-z0-9._-]+)*)/i.exec(title);
        if (!match) return phase;
        const refs = match[1]
          .split(/\s*,\s*|\s+and\s+|\s+/i)
          .map((item) => item.trim())
          .filter((item) => item.length > 0 && item !== phase.id && allIds.has(item));
        const uniqueRefs = [...new Set(refs)].slice(0, 64);
        return uniqueRefs.length > 0 ? { ...phase, reviews: uniqueRefs } : phase;
      });
      return { phases: linked, source: 'plan', form };
    }
  }
  return { phases: [], source: 'fallback', form: null };
}

function relativeSegments(base: string, target: string): string[] | null {
  const relative = path.relative(base, target);
  if (!relative || path.isAbsolute(relative)) return null;
  const segments = relative.split(path.sep);
  return segments[0] === '..' ? null : segments;
}

export function specFileParts(workspaceRoot: string, candidate: string): [string, string] | null {
  if (!path.isAbsolute(workspaceRoot)) return null;
  const separator = process.platform === 'win32' ? /[\\/]/ : /\//;
  if (candidate.split(separator).includes('..')) return null;
  const specs = path.resolve(workspaceRoot, ...SPEC_ROOT_SEGMENTS);
  const segments = relativeSegments(specs, path.resolve(workspaceRoot, candidate));
  if (segments?.length !== 2 || !TASK_ID.test(segments[0])) return null;
  return [segments[0], segments[1]];
}

/**
 * True when both roots resolve to the same canonical directory (case-insensitive on Windows).
 * A root that cannot be resolved never matches.
 */
export async function sameCanonicalRoot(a: string, b: string): Promise<boolean> {
  try {
    const [left, right] = await Promise.all([realpath(a), realpath(b)]);
    return process.platform === 'win32' ? left.toLowerCase() === right.toLowerCase() : left === right;
  } catch (error) {
    if (typeof error === 'object' && error !== null && 'code' in error && error.code === 'ENOENT') return false;
    throw error;
  }
}

export async function resolveSpecFile(
  workspaceRoot: string,
  candidate: string,
): Promise<{ path: string } | { reason: 'path-rejected' | 'plan-missing' }> {
  const parts = specFileParts(workspaceRoot, candidate);
  if (!parts) return { reason: 'path-rejected' };
  try {
    const root = await realpath(workspaceRoot);
    const specs = await realpath(path.resolve(workspaceRoot, ...SPEC_ROOT_SEGMENTS));
    if (!relativeSegments(root, specs)) return { reason: 'path-rejected' };
    const file = await realpath(path.resolve(workspaceRoot, candidate));
    const segments = relativeSegments(specs, file);
    return segments?.length === 2 && segments.every((segment, index) =>
      process.platform === 'win32'
        ? segment.toLowerCase() === parts[index].toLowerCase()
        : segment === parts[index],
    ) ? { path: file } : { reason: 'path-rejected' };
  } catch (error) {
    if (typeof error === 'object' && error !== null && 'code' in error && error.code === 'ENOENT') {
      return { reason: 'plan-missing' };
    }
    throw error;
  }
}
