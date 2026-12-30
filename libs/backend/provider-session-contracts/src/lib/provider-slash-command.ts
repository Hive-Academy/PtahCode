/**
 * Shared slash-command contracts, grammar, template expansion, and resolver
 * for Antigravity chat sessions.
 *
 * Pure data and logic only; no filesystem or runtime I/O lives here.
 */

export type AntigravitySlashCommandKind =
  'local-clear' | 'native' | 'native-compact' | 'template' | 'unknown';

export interface ProviderAvailableCommand {
  readonly name: string;
  readonly description?: string;
}

export interface AntigravitySlashTemplateRef {
  readonly name: string;
  readonly folded: string;
  readonly scope: 'project' | 'user';
  readonly description: string;
  /**
   * The file that the description was read from: its real path and identity.
   * It is for file checks in the host only: never send it to a remote caller.
   */
  readonly file?: {
    readonly realPath: string;
    readonly dev: number;
    readonly ino: number;
  };
}

export type AntigravitySlashResolution =
  | {
      readonly kind: 'local-clear' | 'native' | 'native-compact';
      readonly name: string;
      readonly args: string;
    }
  | {
      readonly kind: 'template';
      readonly name: string;
      readonly args: string;
      readonly template: AntigravitySlashTemplateRef;
    }
  | {
      readonly kind: 'unknown';
      readonly name?: string;
      readonly args: string;
    };

export interface ProviderSlashTemplateScan {
  /** Folded command name -> project-over-user winner. */
  readonly entries: ReadonlyMap<string, AntigravitySlashTemplateRef>;
  /** Folded names failing containment, ambiguity, or listed-winner identity. */
  readonly errored: ReadonlySet<string>;
  /** Some files were unreadable. A name that `entries` lacks must be refused. */
  readonly scanFailed: boolean;
}

export const ANTIGRAVITY_COLD_START_CHAT_COMMANDS: readonly ProviderAvailableCommand[] =
  [
    { name: 'compact', description: 'Compact the conversation context' },
    { name: 'usage', description: 'Show session usage and quota information' },
    { name: 'goal', description: 'Run a long-running goal until achieved' },
    { name: 'plan', description: 'Plan step-by-step before execution' },
    {
      name: 'grill-me',
      description: 'Align on a plan through an interactive interview',
    },
    { name: 'teamwork', description: 'Coordinate multiple autonomous agents' },
    { name: 'learn', description: 'Persist learned behavior for future tasks' },
    {
      name: 'boost',
      description: 'Deep thinking, planning, and rigorous verification',
    },
    {
      name: 'schedule',
      description: 'Run an instruction on a schedule or timer',
    },
    {
      name: 'browser',
      description: 'Interact with web pages and web applications',
    },
  ];

const VALID_COMMAND_NAME_REGEX = /^[A-Za-z][A-Za-z0-9._:-]{0,127}$/;

/** Validate a slash command name or `.claude/commands` basename without path traversal. */
export function isValidProviderSlashCommandName(name: string): boolean {
  return (
    typeof name === 'string' &&
    VALID_COMMAND_NAME_REGEX.test(name) &&
    !name.includes('..')
  );
}

/**
 * Detect explicit traversal prefixes (`/..` or `/\..`) on the first word so callers
 * can reject traversal explicitly before falling back to `unknown`, while leaving
 * leading file paths like `/home/me/a.ts` as ordinary text.
 */
export function isProviderSlashTraversal(text: string): boolean {
  const trimmed = text.trimStart();
  const spaceIndex = trimmed.search(/\s/);
  const firstWord = spaceIndex === -1 ? trimmed : trimmed.slice(0, spaceIndex);
  return firstWord.startsWith('/..') || firstWord.startsWith('/\\..');
}

/**
 * Parse a leading slash command while preserving multiline arguments and literal `$` sequences.
 */
export function parseProviderSlashCommand(
  text: string,
):
  | { readonly name: string; readonly folded: string; readonly args: string }
  | undefined {
  const trimmed = text.trim();
  if (!trimmed.startsWith('/')) {
    return undefined;
  }
  const spaceIndex = trimmed.search(/\s/);
  const name =
    spaceIndex === -1 ? trimmed.slice(1) : trimmed.slice(1, spaceIndex);
  if (!isValidProviderSlashCommandName(name)) {
    return undefined;
  }
  const args = spaceIndex === -1 ? '' : trimmed.slice(spaceIndex + 1).trim();
  return {
    name,
    folded: name.toLowerCase(),
    args,
  };
}

/**
 * Expand a command template body with user arguments.
 *
 * Uses a callback replacement for `$ARGUMENTS` so `$&`, `$$`, `$1`, etc. in
 * `args` are inserted literally. Never expands recursively. Returns `undefined`
 * if the template body or resulting expansion is blank.
 */
export function expandSlashCommandTemplate(
  body: string,
  args: string,
): string | undefined {
  const cleanBody = body.trim();
  if (cleanBody.length === 0) {
    return undefined;
  }
  if (cleanBody.includes('$ARGUMENTS')) {
    const expanded = cleanBody.replaceAll('$ARGUMENTS', () => args);
    return expanded.trim().length > 0 ? expanded : undefined;
  }
  if (args.trim().length > 0) {
    return `${cleanBody}\n\n${args}`;
  }
  return cleanBody;
}

/**
 * Resolve an Antigravity user-typed slash command using the single authoritative precedence:
 * 1. `clear` (case-insensitive) -> `local-clear`
 * 2. Active native set (`snapshot ?? seeds`) -> `native-compact` (`compact`) or `native`
 * 3. Contained command template (`templates.get(folded)`) -> `template`
 * 4. Otherwise -> `unknown`
 */
export function resolveAntigravitySlashCommand(input: {
  readonly text: string;
  readonly snapshot: readonly ProviderAvailableCommand[] | undefined;
  readonly seeds: readonly ProviderAvailableCommand[];
  readonly templates: ReadonlyMap<string, AntigravitySlashTemplateRef>;
}): AntigravitySlashResolution {
  const parsed = parseProviderSlashCommand(input.text);
  if (!parsed) {
    return { kind: 'unknown', args: '' };
  }

  if (parsed.folded === 'clear') {
    return {
      kind: 'local-clear',
      name: parsed.name,
      args: parsed.args,
    };
  }

  const activeNative = input.snapshot ?? input.seeds;
  const nativeMatch = activeNative.find(
    (cmd) => cmd.name.trim().toLowerCase() === parsed.folded,
  );
  if (nativeMatch) {
    return {
      kind: parsed.folded === 'compact' ? 'native-compact' : 'native',
      name: nativeMatch.name,
      args: parsed.args,
    };
  }

  const template = input.templates.get(parsed.folded);
  if (template) {
    return {
      kind: 'template',
      name: parsed.name,
      args: parsed.args,
      template,
    };
  }

  return {
    kind: 'unknown',
    name: parsed.name,
    args: parsed.args,
  };
}
