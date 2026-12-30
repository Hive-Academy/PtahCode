import {
  BOT_DRAFT_RPC_ERROR_CODES,
  BOT_DRAFT_TOOL_ERROR_CODES,
} from '@ptah-extension/shared';
import {
  BOT_DRAFT_ERROR_MESSAGES,
  BotDraftError,
  type BotDraftErrorCode,
} from './bot-draft-errors';

describe('BotDraftError', () => {
  it('provides fixed default messages for every tool and RPC error code', () => {
    const allCodes = new Set<BotDraftErrorCode>([
      ...BOT_DRAFT_TOOL_ERROR_CODES,
      ...BOT_DRAFT_RPC_ERROR_CODES,
    ]);
    for (const code of allCodes) {
      const error = new BotDraftError(code);
      expect(error).toBeInstanceOf(Error);
      expect(error.name).toBe('BotDraftError');
      expect(error.code).toBe(code);
      expect(error.message).toBe(BOT_DRAFT_ERROR_MESSAGES[code]);
      expect(error.message.length).toBeGreaterThan(0);
      expect(error.message).not.toMatch(/[A-Za-z]:\\|\/Users\/|\/home\//);
    }
  });

  it('supports optional field and confirmation details', () => {
    const error = new BotDraftError(
      'CONFIRMATION_REQUIRED',
      'Confirm wider permissions.',
      {
        field: 'approvalMode',
        confirmations: ['autoApproval', 'workspaceMemory'],
      },
    );
    expect(error.code).toBe('CONFIRMATION_REQUIRED');
    expect(error.message).toBe('Confirm wider permissions.');
    expect(error.field).toBe('approvalMode');
    expect(error.confirmations).toEqual(['autoApproval', 'workspaceMemory']);
  });
});
