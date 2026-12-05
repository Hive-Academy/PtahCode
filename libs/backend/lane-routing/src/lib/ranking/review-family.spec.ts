import { SUBAGENT_FAMILY } from '@ptah-extension/shared';
import { reviewFamilyOf } from './review-family';

describe('reviewFamilyOf (R7.7)', () => {
  it.each([SUBAGENT_FAMILY, 'anthropic-api', 'claude-cli'])(
    'maps the Claude executor family %s to the subagent family',
    (family) => {
      expect(reviewFamilyOf(family)).toBe(SUBAGENT_FAMILY);
    },
  );

  it.each(['codex', 'grok', 'opencode', 'openrouter', 'ptah-cli:anubis', 'ptah-cli'])(
    'keeps %s as its own review family',
    (family) => {
      expect(reviewFamilyOf(family)).toBe(family);
    },
  );
});
