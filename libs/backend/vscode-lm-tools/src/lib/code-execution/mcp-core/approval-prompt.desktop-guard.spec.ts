import 'reflect-metadata';
import { desktopApprovalGuard, type Logger } from '@ptah-extension/vscode-core';
import type { PermissionPromptService } from '../../permission/permission-prompt.service';
import { handleApprovalPrompt } from './approval-prompt.handler';

describe('approval_prompt during a desktop grant', () => {
  it('denies the auto-allow path and opens no card', async () => {
    const createRequest = jest.fn();
    const call = () =>
      handleApprovalPrompt(
        { jsonrpc: '2.0', id: 1, method: 'tools/call' },
        { tool_name: 'Bash', input: {} } as never,
        {
          permissionPromptService: {
            createRequest,
          } as unknown as PermissionPromptService,
          logger: { debug: jest.fn(), info: jest.fn() } as unknown as Logger,
        },
      );
    const release = desktopApprovalGuard.bindGrantActivity(() => true);
    try {
      expect(JSON.stringify(await call())).toContain('deny');
      expect(createRequest).not.toHaveBeenCalled();
    } finally {
      release();
    }
    expect(JSON.stringify(await call())).toContain('allow');
  });
});
