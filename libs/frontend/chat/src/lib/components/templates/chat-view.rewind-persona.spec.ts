import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { ClaudeRpcService } from '@ptah-extension/core';
import { SessionId } from '@ptah-extension/shared';
import { commandCenterPersonaFor, commandCenterSessionRoleFor } from '@ptah-extension/chat-state';

describe('Chat view rewind persona', () => {
  const source = readFileSync(
    join(__dirname, 'chat-view.component.ts'),
    'utf8',
  );

  it('derives a persona only for a marked originating tab', () => {
    expect(commandCenterPersonaFor({})).toBeUndefined();
    expect(source).toMatch(
      /const rewindTab = this\._tabManager\.findTabBySessionId\(sessionId\);\s*const systemPrompt = rewindTab\s*\? commandCenterPersonaFor\(rewindTab\)\s*: undefined;/,
    );
  });

  it('includes the role in rewind RPCs only for delegating tabs', async () => {
    const call = jest.fn();
    const marked = { commandCenterOrigin: { workspaceId: '/repo', createdAt: 1, version: 1 as const } };
    for (const tab of [marked, {}, { ...marked, commandCenterHandsOn: true }]) {
      await ClaudeRpcService.prototype.rewindFiles.call(
        { call } as unknown as ClaudeRpcService,
        SessionId.from('00000000-0000-4000-8000-000000000001'),
        'message', true, undefined, commandCenterPersonaFor(tab), commandCenterSessionRoleFor(tab),
      );
    }
    expect(call.mock.calls[0][1]).toHaveProperty('sessionRole', 'command-center');
    expect(call.mock.calls[1][1]).not.toHaveProperty('sessionRole');
    expect(call.mock.calls[2][1]).not.toHaveProperty('sessionRole');
  });

  it('passes the same persona to dry run and commit', () => {
    const body = source.slice(source.indexOf('private async attemptRewindV2('));
    expect(body).toMatch(/const sessionRole = rewindTab\s*\? commandCenterSessionRoleFor\(rewindTab\)\s*: undefined;/);
    expect(body.match(/anchorHint,\s*systemPrompt,\s*sessionRole,/g)).toHaveLength(2);
  });
});
