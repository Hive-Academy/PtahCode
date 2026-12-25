import { UNKNOWN_CONTENT_LINES } from './delegate-first.types';
import {
  classifyShellCommand,
  type ParsedShellWrite,
  type ShellClassification,
} from './shell-write-classifier';
import {
  countFileLines,
  MAX_PATH_LENGTH,
  resolveWriteTarget,
  type ResolvedWriteTarget,
} from './write-target';

const JSON_VALIDATE_TOOL = 'mcp__ptah__ptah_json_validate';

export interface ToolCall {
  readonly name: string;
  readonly input: unknown;
  readonly cwd: string;
  readonly sessionRoot: string;
}

export interface ShellCall extends ShellClassification {
  readonly background: boolean;
}

export interface ToolWrites {
  readonly writes: readonly ParsedShellWrite[];
  /** An unparsed or formatter write: it changes files but uses no budget. */
  readonly uncounted: boolean;
}

export interface ResolvedToolWrite {
  readonly target: ResolvedWriteTarget;
  readonly lines: ParsedShellWrite['lines'];
}

/** Returns `null` when the call is not a readable shell command. */
export function shellCallOf(call: ToolCall): ShellCall | null {
  if (call.name !== 'Bash' && call.name !== 'PowerShell') return null;
  const command = textField(call.input, 'command');
  if (command === null) return null;
  const flavor = call.name === 'PowerShell' ? 'powershell' : 'posix';
  return {
    ...classifyShellCommand(command, call.cwd, flavor),
    background:
      isObject(call.input) && call.input['run_in_background'] === true,
  };
}

/** Returns `null` when the call writes no file. */
export function toolWritesOf(
  call: ToolCall,
  shell: ShellCall | null,
): ToolWrites | null {
  const write = shell === null ? fileToolWrite(call) : null;
  const all = shell?.writes ?? (write === null ? [] : [write]);
  // A path that is too long to resolve is an unparsed write, never a refusal.
  const writes = all.filter(({ target }) => target.length <= MAX_PATH_LENGTH);
  const uncounted =
    (shell !== null && shell.uncounted !== null) || writes.length < all.length;
  return writes.length > 0 || uncounted ? { writes, uncounted } : null;
}

/** Sequential, because one shell command can name many files. */
export async function resolveToolWrites(
  writes: readonly ParsedShellWrite[],
  sessionRoot: string,
): Promise<readonly ResolvedToolWrite[]> {
  const targets = new Map<string, ResolvedWriteTarget>();
  const resolved: ResolvedToolWrite[] = [];
  for (const write of writes) {
    const key = `${write.cwd}\0${write.target}`;
    let target = targets.get(key);
    if (target === undefined) {
      target = await resolveWriteTarget(write.target, write.cwd, sessionRoot);
      targets.set(key, target);
    }
    resolved.push({ target, lines: write.lines });
  }
  return resolved;
}

export async function sumWriteLines(
  writes: readonly ResolvedToolWrite[],
): Promise<number> {
  let total = 0;
  for (const { lines } of writes) {
    total +=
      typeof lines === 'number'
        ? lines
        : ((await countFileLines(lines.linesOfFile)) ?? UNKNOWN_CONTENT_LINES);
  }
  return total;
}

function fileToolWrite(call: ToolCall): ParsedShellWrite | null {
  const { name, input, cwd } = call;
  switch (name) {
    case 'Edit':
      return writeTo(textField(input, 'file_path'), cwd, editLines(input));
    case 'MultiEdit':
      return writeTo(textField(input, 'file_path'), cwd, multiEditLines(input));
    case 'Write':
      return writeTo(
        textField(input, 'file_path'),
        cwd,
        countTextLines(textField(input, 'content')),
      );
    case 'NotebookEdit':
      return writeTo(
        textField(input, 'notebook_path'),
        cwd,
        countTextLines(textField(input, 'new_source')),
      );
    case JSON_VALIDATE_TOOL:
      // The tool reads this path from the workspace root, not from the shell folder.
      return writeTo(
        textField(input, 'file')?.trim() ?? null,
        call.sessionRoot,
        1,
      );
    default:
      return null;
  }
}

function writeTo(
  target: string | null,
  cwd: string,
  lines: number,
): ParsedShellWrite | null {
  return target === null || target === '' ? null : { target, cwd, lines };
}

function editLines(edit: unknown): number {
  return Math.max(
    countTextLines(textField(edit, 'old_string')),
    countTextLines(textField(edit, 'new_string')),
  );
}

function multiEditLines(input: unknown): number {
  const edits: unknown = isObject(input) ? input['edits'] : undefined;
  if (!Array.isArray(edits)) return 0;
  return edits.reduce<number>((sum, edit) => sum + editLines(edit), 0);
}

function countTextLines(text: string | null): number {
  if (text === null || text === '') return 0;
  const breaks = text.split('\n').length - 1;
  return text.endsWith('\n') ? breaks : breaks + 1;
}

function textField(input: unknown, key: string): string | null {
  const value = isObject(input) ? input[key] : undefined;
  return typeof value === 'string' ? value : null;
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
