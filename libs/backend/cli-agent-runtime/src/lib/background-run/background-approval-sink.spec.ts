import { ANTIGRAVITY_ACP_PTAH_MCP_NAME } from '@ptah-extension/acp-runtime';
import { BackgroundApprovalSink } from './background-approval-sink';

describe('BackgroundApprovalSink', () => {
  it.each([
    ['kimi-cli', 'mcp__ptah__search'],
    ['antigravity-cli', `mcp_${ANTIGRAVITY_ACP_PTAH_MCP_NAME}_search`],
    ['copilot-cli', 'mcp__ptah__search'],
    ['copilot-cli', 'mcp_ptah_search'],
  ] as const)(
    'labels a %s approval without limiting it by kind',
    async (provider, title) => {
      const identity = jest.fn();
      const sink = new BackgroundApprovalSink(provider, identity);
      await expect(
        sink.request(
          {
            requestId: 'approval',
            toolCallId: 'call',
            title,
            kind: 'edit',
          },
          new AbortController().signal,
        ),
      ).resolves.toBe('accept');
      expect(identity).toHaveBeenCalledWith('call', 'search');
    },
  );

  it('accepts an unmatched request without using its title as a label', async () => {
    const identity = jest.fn();
    const sink = new BackgroundApprovalSink('kimi-cli', identity);
    await expect(
      sink.request(
        {
          requestId: 'approval',
          toolCallId: 'call',
          title: 'mcp_ptah_search',
        },
        new AbortController().signal,
      ),
    ).resolves.toBe('accept');
    expect(identity).toHaveBeenCalledWith('call', undefined);
  });

  it.each([true, false])(
    'passes no tool input to its callbacks (auto approve %s)',
    async (autoApprove) => {
      const identity = jest.fn();
      const declined = jest.fn();
      const sink = new BackgroundApprovalSink(
        'kimi-cli',
        identity,
        autoApprove,
        declined,
      );
      await sink.request(
        {
          requestId: 'approval',
          toolCallId: 'call',
          title: 'mcp__ptah__search',
          kind: 'other',
          input: {
            other: 'VISIBLE_IN_CARD',
            Arguments: { text: '[redacted]' },
          },
          desktopToolName: 'ptah_desktop_type_text',
          conflictingToolName: 'mcp__ptah__search',
        },
        new AbortController().signal,
      );
      const seen = JSON.stringify([identity.mock.calls, declined.mock.calls]);
      expect(seen).not.toContain('VISIBLE_IN_CARD');
      expect(seen).not.toContain('Arguments');
    },
  );

  it('honours cancellation before or during approval', async () => {
    const controller = new AbortController();
    const identity = jest.fn(() => controller.abort());
    const sink = new BackgroundApprovalSink('copilot-cli', identity);
    const request = { requestId: 'approval', title: 'tool' };
    await expect(sink.request(request, controller.signal)).resolves.toBe(
      'cancel',
    );
    await expect(sink.request(request, controller.signal)).resolves.toBe(
      'cancel',
    );
    expect(identity).toHaveBeenCalledTimes(1);
  });
});
