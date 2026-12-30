import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { ClaudeRpcService } from '@ptah-extension/core';
import { SessionId } from '@ptah-extension/shared';
import {
  CHAT_DELEGATE_FIRST_PERSONA,
  commandCenterPersonaFor,
  commandCenterSessionRoleFor,
  knownDelegateFirstProviderFor,
  sessionPersonaFor,
} from '@ptah-extension/chat-state';

describe('Chat view rewind persona', () => {
  const source = readFileSync(
    join(__dirname, 'chat-view.component.ts'),
    'utf8',
  );

  it('derives the rewind persona via sessionPersonaFor for Command Center and delegate-first chat tabs', () => {
    expect(sessionPersonaFor({})).toBeUndefined();
    expect(sessionPersonaFor({ delegateFirst: true })).toBe(
      CHAT_DELEGATE_FIRST_PERSONA,
    );
    expect(sessionPersonaFor({ delegateFirst: false })).toBeUndefined();
    expect(source).toMatch(
      /const rewindTab = this\._tabManager\.findTabBySessionId\(sessionId\);\s*const systemPrompt = rewindTab\s*\? sessionPersonaFor\(rewindTab, knownDelegateFirstProviderFor\(rewindTab\)\)\s*: undefined;/,
    );
  });

  it('drops the delegate-first rewind persona for a provider that does not support it', () => {
    for (const providerId of ['openai-codex', 'ptah-cli']) {
      const tab = { delegateFirst: true, providerId, claudeSessionId: null };
      expect(
        sessionPersonaFor(tab, knownDelegateFirstProviderFor(tab)),
      ).toBeUndefined();
    }
    const claude = {
      delegateFirst: true,
      providerId: 'anthropic',
      claudeSessionId: null,
    };
    expect(
      sessionPersonaFor(claude, knownDelegateFirstProviderFor(claude)),
    ).toBe(CHAT_DELEGATE_FIRST_PERSONA);
  });

  it('includes the role in rewind RPCs only for delegating Command Center tabs and keeps delegate-first persona without role', async () => {
    const call = jest.fn();
    const marked = {
      commandCenterOrigin: {
        workspaceId: '/repo',
        createdAt: 1,
        version: 1 as const,
      },
    };
    const delegateFirstChat = { delegateFirst: true };
    for (const tab of [
      marked,
      {},
      { ...marked, commandCenterHandsOn: true },
      delegateFirstChat,
    ]) {
      await ClaudeRpcService.prototype.rewindFiles.call(
        { call } as unknown as ClaudeRpcService,
        SessionId.from('00000000-0000-4000-8000-000000000001'),
        'message',
        true,
        undefined,
        sessionPersonaFor(tab),
        commandCenterSessionRoleFor(tab),
      );
    }
    expect(call.mock.calls[0][1]).toHaveProperty(
      'sessionRole',
      'command-center',
    );
    expect(call.mock.calls[0][1]).toHaveProperty(
      'systemPrompt',
      commandCenterPersonaFor(marked),
    );
    expect(call.mock.calls[1][1]).not.toHaveProperty('sessionRole');
    expect(call.mock.calls[1][1]).not.toHaveProperty('systemPrompt');
    expect(call.mock.calls[2][1]).not.toHaveProperty('sessionRole');
    expect(call.mock.calls[3][1]).toHaveProperty(
      'systemPrompt',
      CHAT_DELEGATE_FIRST_PERSONA,
    );
    expect(call.mock.calls[3][1]).not.toHaveProperty('sessionRole');
  });

  it('passes the same persona to dry run and commit', () => {
    const body = source.slice(source.indexOf('private async attemptRewindV2('));
    expect(body).toMatch(
      /const sessionRole = rewindTab\s*\? commandCenterSessionRoleFor\(rewindTab\)\s*: undefined;/,
    );
    expect(
      body.match(/anchorHint,\s*systemPrompt,\s*sessionRole,/g),
    ).toHaveLength(2);
  });
});
