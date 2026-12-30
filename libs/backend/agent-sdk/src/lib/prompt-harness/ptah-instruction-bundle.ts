import { PTAH_CORE_SYSTEM_PROMPT } from './ptah-core-prompt';
import { PTAH_UI_HINT } from './ptah-ui-hint';
import { VISUAL_REPORTS_TEXT } from './visual-reports-text';

interface PtahInstructionBundleInput {
  identityPrompt: string | undefined;
  ptahUiHint?: boolean;
  /** Result of `visualReportsActive`, already gated by the caller. */
  visualReports?: boolean;
  userSystemPrompt?: string;
  outputStyleBody?: string;
  enhancedPromptsContent?: string;
}

/** Collects the raw sections for the Claude preset append. */
export function buildPtahInstructionBundle({
  identityPrompt,
  ptahUiHint,
  visualReports,
  userSystemPrompt,
  outputStyleBody,
  enhancedPromptsContent,
}: PtahInstructionBundleInput) {
  return {
    identityPrompt,
    corePrompt: PTAH_CORE_SYSTEM_PROMPT,
    uiHint: ptahUiHint === true ? PTAH_UI_HINT : undefined,
    visualReportsText: visualReports === true ? VISUAL_REPORTS_TEXT : undefined,
    userSystemPrompt,
    outputStyleBody,
    enhancedPromptsContent,
  };
}
