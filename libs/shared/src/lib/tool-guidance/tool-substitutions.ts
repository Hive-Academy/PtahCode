/**
 * The single source of truth for "which ptah_* tool replaces which default
 * action".
 *
 * Every text that tells an agent to prefer a ptah tool is GENERATED from the
 * rows below: the core system prompt table, the lane policy table, the MCP
 * server instructions (parsed from the core block), the agent-file block and
 * the cue in a tool description. A hand-written copy drifts; the specs in this
 * folder and in `vscode-lm-tools` fail when one reappears.
 *
 * A row carries one wording per rendering because the renderings never used
 * the same words (the lane table is shorter and phrased as a need). A rendering
 * that skips a row must record the reason in `omit`, so a missing row is a
 * decision and not an accident.
 *
 * Pure data and pure functions only: this library is imported by the agent
 * SDK, the CLI runtime and the MCP host, so it must stay dependency-free.
 */

/**
 * The MCP namespace that must be enabled for the tool to be listed.
 * `core` tools are always listed. `ide` tools need IDE capabilities, and
 * `code`, `browser`, and `agent` are namespaces a host may disable (see
 * `buildToolDefinitions` in `vscode-lm-tools`, which a spec compares with
 * these values).
 */
export type ToolGuidanceNamespace = 'core' | 'ide' | 'code' | 'browser' | 'agent';

/** The three cells of the core prompt table. */
export interface CoreSubstitutionWording {
  /** "Instead of..." cell (Markdown allowed). */
  readonly insteadOf: string;
  /** "CALL THIS TOOL" cell: the tool name, optionally with key arguments. */
  readonly call: string;
  /** "Why" cell. */
  readonly why: string;
  /**
   * The "Why" cell to use when `namespace` is disabled, because `why` names a
   * tool of that namespace.
   */
  readonly whyIfDisabled?: {
    readonly namespace: ToolGuidanceNamespace;
    readonly why: string;
  };
}

/** The two cells of the lane policy table. */
export interface LaneSubstitutionWording {
  /** The need, phrased for a lane. */
  readonly need: string;
  /** What to prefer. A lane restriction may prescribe native commands instead. */
  readonly prefer: string;
  /** Position in the lane table (ascending, unique). */
  readonly order: number;
}

/** An extra use-case row for a tool that already has a primary row. */
export interface ToolSubstitutionExtra {
  readonly core?: CoreSubstitutionWording;
  readonly lane?: LaneSubstitutionWording;
}

export interface ToolSubstitution {
  /** The ptah tool name. Unique across rows. */
  readonly tool: string;
  readonly namespace: ToolGuidanceNamespace;
  /**
   * 1 = must appear in the core prompt and the lane table (no `omit`). The
   *     512-char server instructions keep core table order instead.
   * 2 = normal. 3 = first to drop when a rendering is short of room.
   */
  readonly priority: 1 | 2 | 3;
  /** Shell commands this tool replaces. Used by the cue and the free-text line. */
  readonly shell?: readonly string[];
  readonly core?: CoreSubstitutionWording;
  readonly lane?: LaneSubstitutionWording;
  /** Additional task-specific rows for this tool (e.g. log/ignored-file usage). */
  readonly also?: readonly ToolSubstitutionExtra[];
  /** The recorded reason a rendering has no row for this tool. */
  readonly omit?: { readonly core?: string; readonly lane?: string };
  /** When true, the tool description names the shell commands in `shell`. */
  readonly cue?: boolean;
}

const BROWSER_OUT_OF_CORE =
  'Browser tools stay out of the core prompt to keep its token budget; the lane policy names them.';
/** Rows in core table order. */
export const TOOL_SUBSTITUTIONS: readonly ToolSubstitution[] = [
  {
    tool: 'ptah_workspace_analyze',
    namespace: 'core',
    priority: 1,
    core: {
      insteadOf: 'Manual exploration',
      call: 'ptah_workspace_analyze',
      why: 'Full project structure in one call',
    },
    lane: {
      need: 'Understand workspace',
      prefer: 'ptah_workspace_analyze',
      order: 1,
    },
  },
  {
    tool: 'ptah_search_files',
    namespace: 'core',
    priority: 1,
    shell: ['find'],
    core: {
      insteadOf: 'Bash `find` / Glob tool',
      call: 'ptah_search_files',
      why: 'Respects .gitignore, workspace-indexed',
    },
    lane: { need: 'Find files by path', prefer: 'ptah_search_files (native list/glob; shell find)', order: 2 },
  },
  {
    tool: 'ptah_get_diagnostics',
    namespace: 'core',
    priority: 1,
    core: {
      insteadOf: 'Build / `tsc --noEmit`',
      call: 'ptah_get_diagnostics { files }',
      why: 'Type-check; pass changed `files`; call once after edits, not on every step',
    },
    lane: {
      need: 'Check errors / tsc --noEmit',
      prefer: 'ptah_get_diagnostics { files } (changed files)',
      order: 10,
    },
  },
  {
    tool: 'ptah_grep',
    namespace: 'core',
    priority: 1,
    shell: ['grep', 'rg'],
    cue: true,
    core: {
      insteadOf: '`grep` / `rg`',
      call: 'ptah_grep { pattern, path?, glob? }',
      why: 'Text and constants, grouped by file with the enclosing function; `includeIgnored` + scoped `path` reaches node_modules',
    },
    lane: {
      need: 'Find text/constant/usage',
      prefer: 'ptah_grep (includeIgnored + scoped path for node_modules)',
      order: 4,
    },
    also: [
      {
        core: {
          insteadOf: 'Grep ignored / `.ptah/tmp` logs',
          call: 'ptah_grep { includeIgnored: true, path }',
          why: 'Searches ignored workspace logs',
        },
        lane: {
          need: 'Grep ignored logs',
          prefer: 'ptah_grep { includeIgnored: true, path }',
          order: 14,
        },
      },
    ],
  },
  {
    tool: 'ptah_read_symbol',
    namespace: 'core',
    priority: 1,
    shell: ['sed -n', 'cat'],
    cue: true,
    core: {
      insteadOf: '`sed -n` / `cat`',
      call: 'ptah_read_symbol { file, name }',
      why: 'One declaration, or a line range (startLine/endLine); numbered, bounded',
    },
    lane: {
      need: 'Read function or line range',
      prefer: 'ptah_read_symbol',
      order: 5,
    },
    also: [
      {
        core: {
          insteadOf: 'Tail / log range',
          call: 'ptah_read_symbol { startLine, endLine }',
          why: 'Bounded lines in logs or text',
        },
        lane: {
          need: 'Read log range',
          prefer: 'ptah_read_symbol { startLine, endLine }',
          order: 15,
        },
      },
    ],
  },
  {
    tool: 'ptah_lsp_references',
    namespace: 'ide',
    priority: 2,
    core: {
      insteadOf: 'Grep for symbol usages',
      call: 'ptah_lsp_references',
      why: 'LSP-accurate, rename-safe; take file/line/col from ptah_code_search_symbols first; use before any refactoring',
      whyIfDisabled: {
        namespace: 'code',
        why: 'LSP-accurate, rename-safe; use before any refactoring',
      },
    },
    lane: {
      need: 'Find symbol usages',
      prefer: 'ptah_lsp_references after locating file/line/col',
      order: 8,
    },
  },
  {
    tool: 'ptah_lsp_definitions',
    namespace: 'ide',
    priority: 3,
    core: {
      insteadOf: 'Navigating to find definitions',
      call: 'ptah_lsp_definitions',
      why: 'Go-to-definition via LSP',
    },
    lane: { need: 'Definitions', prefer: 'ptah_lsp_definitions', order: 18 },
  },
  {
    tool: 'ptah_get_dirty_files',
    namespace: 'ide',
    priority: 3,
    shell: ['git status'],
    core: {
      insteadOf: '`git status` via Bash',
      call: 'ptah_get_dirty_files',
      why: 'Shows unsaved VS Code buffers too',
    },
    lane: { need: 'Dirty buffers', prefer: 'ptah_get_dirty_files', order: 20 },
  },
  {
    tool: 'ptah_count_tokens',
    namespace: 'core',
    priority: 3,
    core: {
      insteadOf: 'Reading a file to check size',
      call: 'ptah_count_tokens',
      why: 'Token count, not byte count',
    },
    lane: { need: 'Count tokens', prefer: 'ptah_count_tokens', order: 23 },
  },
  {
    tool: 'ptah_inspect',
    namespace: 'core',
    priority: 3,
    shell: ['cat', 'grep', 'git status', 'git diff --stat', 'git log'],
    core: {
      insteadOf: 'Chained reads / grep / git status, diff, log',
      call: 'ptah_inspect { workspaceRoot?, ops }',
      why: 'One bounded call; supports worktrees',
    },
    lane: {
      need: 'Batch reads/search and read-only git status/diff/log',
      prefer: 'ptah_inspect { workspaceRoot?, ops }',
      order: 17,
    },
  },
  {
    tool: 'ptah_web_search',
    namespace: 'core',
    priority: 2,
    core: {
      insteadOf: 'Web search / browsing',
      call: 'ptah_web_search',
      why: 'Grounded web search via LLM providers',
    },
    lane: {
      need: 'Check current external facts',
      prefer: 'ptah_web_search',
      order: 12,
    },
  },
  {
    tool: 'ptah_code_search_symbols',
    namespace: 'code',
    priority: 1,
    core: {
      insteadOf: 'Grep/Glob to find a **function, class, or method**',
      call: 'ptah_code_search_symbols { query }',
      why: 'Symbol index — no false positives from string matches',
    },
    lane: {
      need: 'Find function/class/method',
      prefer: 'ptah_code_search_symbols',
      order: 3,
    },
  },
  {
    tool: 'ptah_ast_analyze',
    namespace: 'code',
    priority: 1,
    core: {
      insteadOf: 'Reading a full file to inspect structure',
      call: 'ptah_ast_analyze { file }',
      why: 'Functions/classes/imports/exports with line ranges; 40-60% fewer tokens than Read',
    },
    lane: {
      need: 'Inspect source structure before full read',
      prefer: 'ptah_ast_analyze',
      order: 6,
    },
  },
  {
    tool: 'ptah_context_enrich_file',
    namespace: 'code',
    priority: 2,
    core: {
      insteadOf: 'Reading a full file for its API surface only',
      call: 'ptah_context_enrich_file { file }',
      why: '.d.ts-style summary — signatures without bodies',
    },
    lane: {
      need: 'Inspect signatures/API',
      prefer: 'ptah_context_enrich_file',
      order: 7,
    },
  },
  {
    tool: 'ptah_get_dependents',
    namespace: 'code',
    priority: 2,
    core: {
      insteadOf: 'Checking what breaks before changing a file',
      call: 'ptah_get_dependents { file }',
      why: 'Reverse import edges = blast radius',
    },
    lane: {
      need: 'Check impact before editing',
      prefer: 'ptah_get_dependents',
      order: 9,
    },
  },
  {
    tool: 'ptah_memory_search',
    namespace: 'code',
    priority: 2,
    core: {
      insteadOf: 'Recalling past decisions / preferences',
      call: 'ptah_memory_search { query }',
      why: 'Persistent cross-session memory (BM25+vector)',
    },
    lane: {
      need: 'Recall earlier decisions',
      prefer: 'ptah_memory_search for "last time"/"previously"',
      order: 11,
    },
  },
  {
    tool: 'ptah_relevance_rank_files',
    namespace: 'code',
    priority: 3,
    core: {
      insteadOf: 'Guessing which files matter for a task',
      call: 'ptah_relevance_rank_files { query }',
      why: 'Ranked 0-100 with reasons — triage before opening files',
    },
    lane: { need: 'Rank files', prefer: 'ptah_relevance_rank_files', order: 21 },
  },
  {
    tool: 'ptah_project_detect_monorepo',
    namespace: 'code',
    priority: 3,
    core: {
      insteadOf: 'Figuring out the monorepo layout',
      call: 'ptah_project_detect_monorepo',
      why: 'Detects nx/lerna/turbo/workspaces + package count',
    },
    lane: { need: 'Detect monorepo', prefer: 'ptah_project_detect_monorepo', order: 22 },
  },
  {
    tool: 'ptah_get_symbol_index',
    namespace: 'code',
    priority: 3,
    core: {
      insteadOf: 'Finding where a symbol is exported',
      call: 'ptah_get_symbol_index',
      why: 'Map of file → exported symbol names',
    },
    lane: { need: 'Symbol index', prefer: 'ptah_get_symbol_index', order: 19 },
  },
  {
    tool: 'ptah_run_check',
    namespace: 'agent',
    priority: 2,
    core: {
      insteadOf: 'Nx `test`/`lint`/`typecheck`/`build` (1 project)',
      call: 'ptah_run_check { project, targets }',
      why: 'Workspace-local Nx (`shell: false`), tail + log; Nx targets only, not arbitrary commands',
    },
    lane: {
      need: 'Verify changed files',
      prefer: 'Use focused test, type-check and lint commands for changed files only.',
      order: 16,
    },
  },
  {
    tool: 'ptah_browser_navigate',
    namespace: 'browser',
    priority: 2,
    lane: {
      need: 'Check rendered UI',
      prefer: 'ptah_browser_navigate and ptah_browser_screenshot',
      order: 13,
    },
    omit: { core: BROWSER_OUT_OF_CORE },
  },
  {
    tool: 'ptah_browser_screenshot',
    namespace: 'browser',
    priority: 2,
    omit: {
      core: BROWSER_OUT_OF_CORE,
      lane: 'Named in the same lane line as ptah_browser_navigate.',
    },
  },
];

/** The lane policy as a whole stays within this many UTF-8 bytes (argv on some lanes). */
export const LANE_POLICY_MAX_BYTES = 3_400;

/** Codex reads only the first ~512 characters of the MCP server instructions. */
export const SERVER_INSTRUCTIONS_MAX_CHARS = 512;

/** The generated agent-file "Working rules" part stays within this many UTF-8 bytes. */
export const AGENT_TOOLING_RULES_MAX_BYTES = 3000;
