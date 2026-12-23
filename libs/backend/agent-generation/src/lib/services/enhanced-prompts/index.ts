/**
 * Enhanced Prompts Module
 *
 * This module provides the Enhanced Prompts feature which generates
 * project-specific guidance that is appended to Anthropic's built-in
 * claude_code system prompt.
 *
 * Exports:
 * - Types: EnhancedPromptsState, DetectedStack, EnhancedPromptsConfig, etc.
 * - Service: EnhancedPromptsService (orchestrates feature)
 */
export {
  type DetectedStack,
  type EnhancedPromptsState,
  type EnhancedPromptsConfig,
  type EnhancedPromptsWizardResult,
  type EnhancedPromptsSummary,
  type EnhancedPromptsStatus,
  type RegeneratePromptsRequest,
  type RegeneratePromptsResponse,
  DEFAULT_ENHANCED_PROMPTS_CONFIG,
  createInitialEnhancedPromptsState,
} from '../../types/enhanced-prompts.types';
export {
  EnhancedPromptsService,
  ENHANCED_PROMPTS_RUN_CEILING_MS,
} from './enhanced-prompts.service';
export type {
  EnhancedPromptsSdkConfig,
  IMultiPhaseAnalysisReader,
} from './enhanced-prompts.service';
