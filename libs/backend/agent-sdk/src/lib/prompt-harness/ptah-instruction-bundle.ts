import { PTAH_CORE_SYSTEM_PROMPT } from './ptah-core-prompt';
import { PTAH_UI_HINT } from './ptah-ui-hint';

interface PtahInstructionBundleInput {
  identityPrompt: string | undefined;
  ptahUiHint?: boolean;
  userSystemPrompt?: string;
  outputStyleBody?: string;
  enhancedPromptsContent?: string;
}

/** Collects the raw sections for the Claude preset append. */
export function buildPtahInstructionBundle({
  identityPrompt,
  ptahUiHint,
  userSystemPrompt,
  outputStyleBody,
  enhancedPromptsContent,
}: PtahInstructionBundleInput) {
  return {
    identityPrompt,
    corePrompt: PTAH_CORE_SYSTEM_PROMPT,
    uiHint: ptahUiHint === true ? PTAH_UI_HINT : undefined,
    userSystemPrompt,
    outputStyleBody,
    enhancedPromptsContent,
  };
}
