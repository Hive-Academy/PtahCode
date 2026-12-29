import { botRunErrorMessage } from './bot-error-messages';

describe('botRunErrorMessage', () => {
  it('returns null when there is no recorded failure', () => {
    expect(botRunErrorMessage(null)).toBeNull();
    expect(botRunErrorMessage(undefined)).toBeNull();
    expect(botRunErrorMessage('')).toBeNull();
  });

  it('shows a friendly line for the stored CODE: description form, without the code', () => {
    const message = botRunErrorMessage(
      'PROVIDER_SESSION_RUNTIME_FAILED: Provider session failed.',
    );
    expect(message).toBe('The provider session failed. Retry the message.');
    expect(message).not.toContain('PROVIDER_SESSION_RUNTIME_FAILED');
  });

  it('maps a bare timeout code instead of showing it', () => {
    expect(botRunErrorMessage('SEND_TIMEOUT')).toBe(
      'The request timed out. Retry the message.',
    );
  });

  it('keeps the host restart line', () => {
    expect(botRunErrorMessage('HOST_RESTARTED')).toBe(
      'Host restarted while this turn was running.',
    );
  });

  it('maps a bot-domain code through the bot message table', () => {
    expect(botRunErrorMessage('BOT_SESSION_OWNED: Bot session is owned.')).toBe(
      'This bot session is currently driven elsewhere. Wait for the active turn or stop it first.',
    );
  });

  it('never shows an unknown code or free text raw', () => {
    expect(botRunErrorMessage('SOMETHING_NEW: internal detail /home/x')).toBe(
      'The bot run failed. Retry the request.',
    );
    expect(botRunErrorMessage('raw free text with a path /tmp/a')).toBe(
      'The bot run failed. Retry the request.',
    );
  });
});
