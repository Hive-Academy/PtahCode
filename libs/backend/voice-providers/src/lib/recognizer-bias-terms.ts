/**
 * Fixed project vocabulary sent to the speech recognizer as a bias term list
 * (PR J). A recognizer that already hears "Unsloth" or "MCP" correctly never
 * needs a later text fix, so this list stays free of latency and of a model
 * call. No language is pinned here: every provider keeps its own
 * language auto-detection, so a bilingual English/Arabic session is unaffected.
 */
export const RECOGNIZER_BIAS_TERMS: readonly string[] = [
  'Ptah',
  'Unsloth',
  'MCP',
  'Codex',
  'CLI lane',
  'skills',
  'Nx',
  'Angular',
  'worktree',
];
