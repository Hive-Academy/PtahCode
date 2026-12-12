import type { CodexProfileSeed } from '../types/session-runtime.types';
import {
  CLAUDE_CLI_PROVIDER_ID,
  claudeConnectionProviderId,
  isClaudeConnectionProviderId,
  reconcileStoredProviderId,
  sameStoredProvider,
  toCatalogueProviderId,
} from './claude-connection-ids';
import { ANTHROPIC_DIRECT_PROVIDER_ID, planOwnerProviderId } from './provider-registry';

describe('Codex connection ids', () => {
  const connections: readonly CodexProfileSeed['providerId'][] = ['openai-codex', 'codex-api'];

  it.each(connections)('shares the model catalogue while preserving the %s seed identity', stored => {
    const active = stored === 'codex-api' ? 'openai-codex' : 'codex-api';
    expect(toCatalogueProviderId(stored)).toBe('openai-codex');
    expect(sameStoredProvider(stored, active)).toBe(false);
    expect(reconcileStoredProviderId(stored, active)).toBe(stored);
  });

  it('keeps Codex API quota separate from the ChatGPT plan', () => {
    expect(planOwnerProviderId('codex-api')).toBe('codex-api');
    expect(planOwnerProviderId('openai-codex')).not.toBe('codex-api');
  });
});

describe('Gemini connection ids', () => {
  it('keeps Gemini API quota separate from the Antigravity CLI plan', () => {
    expect(planOwnerProviderId('gemini-api')).toBe('gemini-api');
    expect(planOwnerProviderId('antigravity-cli')).toBe('antigravity');
  });

  it.each([
    ['gemini-api', 'antigravity-cli'],
    ['antigravity-cli', 'gemini-api'],
  ])('shares the catalogue but keeps stored %s distinct from active %s', (stored, active) => {
    expect(toCatalogueProviderId(stored)).toBe('antigravity-cli');
    expect(isClaudeConnectionProviderId(stored)).toBe(false);
    expect(sameStoredProvider(stored, active)).toBe(false);
    expect(reconcileStoredProviderId(stored, active)).toBe(stored);
  });
});

describe('Claude connection ids', () => {
  it('derives a distinct connection from each direct auth method', () => {
    expect(claudeConnectionProviderId('apiKey')).toBe(ANTHROPIC_DIRECT_PROVIDER_ID);
    expect(claudeConnectionProviderId('claudeCli')).toBe(CLAUDE_CLI_PROVIDER_ID);
  });

  it.each(['anthropic', 'claude-cli'])('recognizes %s and shares its catalogue and quota prefix', (id) => {
    expect(isClaudeConnectionProviderId(id)).toBe(true);
    expect(toCatalogueProviderId(id)).toBe('anthropic');
    expect(planOwnerProviderId(id)).toBe('anthropic');
  });

  it.each([
    ['anthropic', 'claude-cli'],
    ['claude-cli', 'anthropic'],
  ])('reconciles stored %s with active %s', (stored, active) => {
    expect(sameStoredProvider(stored, active)).toBe(true);
    expect(reconcileStoredProviderId(stored, active)).toBe(active);
  });

  it.each(['apiKey', 'claudeCli', 'anthropic-api', 'openrouter', 'constructor', '__proto__'])(
    'keeps %s distinct from both Claude connections',
    (id) => {
      expect(isClaudeConnectionProviderId(id)).toBe(false);
      expect(toCatalogueProviderId(id)).toBe(id);
      expect(sameStoredProvider(id, id)).toBe(true);
      expect(reconcileStoredProviderId(id, id)).toBe(id);
      for (const direct of ['anthropic', 'claude-cli']) {
        expect(sameStoredProvider(id, direct)).toBe(false);
        expect(sameStoredProvider(direct, id)).toBe(false);
        expect(reconcileStoredProviderId(id, direct)).toBe(id);
        expect(reconcileStoredProviderId(direct, id)).toBe(direct);
      }
    },
  );
});
