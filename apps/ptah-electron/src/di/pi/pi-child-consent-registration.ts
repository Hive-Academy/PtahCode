import type { DependencyContainer } from 'tsyringe';
import {
  CLI_AGENT_RUNTIME_TOKENS,
  type PiChildConsentLookup,
} from '@ptah-extension/cli-agent-runtime';

/**
 * Binds the saved Pi child consent lookup. A registration file, so that
 * di-lint sees the binding of the token that the chat session injects.
 */
export function registerPiChildConsent(
  container: DependencyContainer,
  lookup: PiChildConsentLookup,
): void {
  container.registerInstance<PiChildConsentLookup>(
    CLI_AGENT_RUNTIME_TOKENS.PI_CHILD_CONSENT,
    lookup,
  );
}
