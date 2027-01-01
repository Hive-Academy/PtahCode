import {
  CHAT_DELEGATE_FIRST_PERSONA,
  delegateFirstProviderSupported,
} from './chat-persona.constants';

describe('chat-persona.constants', () => {
  it('exports the ordinary-chat delegate-first persona rules', () => {
    expect(CHAT_DELEGATE_FIRST_PERSONA).toContain(
      'Delegate-first mode is active for this chat.',
    );
    expect(CHAT_DELEGATE_FIRST_PERSONA).toContain('give the read-back once');
    expect(CHAT_DELEGATE_FIRST_PERSONA).toContain('end your turn immediately');
    expect(CHAT_DELEGATE_FIRST_PERSONA).toContain('read-back');
  });

  it.each([
    ['anthropic', true],
    ['openrouter', true],
    [null, true],
    [undefined, true],
    ['', true],
    ['ptah-cli', false],
    ['vscode-lm', false],
    ['openai-codex', false],
    ['antigravity-cli', false],
    ['ptah-pi', false],
  ])('delegateFirstProviderSupported(%p) is %p', (providerId, expected) => {
    expect(delegateFirstProviderSupported(providerId)).toBe(expected);
  });
});
