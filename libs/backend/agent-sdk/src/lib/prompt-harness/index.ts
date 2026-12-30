/**
 * Prompt Harness Module
 *
 * Re-exports the Ptah core system prompt used by InternalQueryService.
 * Enhanced Prompts feature (PromptDesignerAgent, PromptCacheService,
 * EnhancedPromptsService) lives in `@ptah-extension/agent-generation`.
 */

export {
  PTAH_CORE_SYSTEM_PROMPT,
  PTAH_CORE_SYSTEM_PROMPT_TOKENS,
  PTAH_MCP_SUBSTITUTION_SECTION,
} from './ptah-core-prompt';
export {
  PTAH_UI_HINT,
  PTAH_UI_HINT_CODEX,
  routeSurfaceRequest,
  surfaceHookGuidance,
  type SurfaceRequestKind,
  type SurfaceRoute,
  type SurfaceRouteOptions,
} from './ptah-ui-hint';
export {
  VISUAL_REPORTS_FORM_TABLE,
  VISUAL_REPORTS_TEXT,
  VISUAL_REPORTS_TEXT_CODEX,
} from './visual-reports-text';
export {
  visualReportsActive,
  type VisualReportsGateSession,
} from './visual-reports-gate';
