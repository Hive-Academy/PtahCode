import type { SpaceNavigatePush } from '@ptah-extension/shared';
import { SpaceStateService } from '../../space/space-state.service';
import { handleSpaceToolCall } from './space-tool-handlers';
import {
  buildSpaceGetStateTool,
  buildSpaceNavigateTool,
  SPACE_GET_STATE_TOOL_NAME,
  SPACE_NAVIGATE_TOOL_NAME,
} from './space-tools';

describe('Space tools', () => {
  const snapshot = {
    space: { title: 'Desk', origin: 'https://app.example' },
    path: '/records',
    title: 'App-supplied ``` content',
    selection: [{ type: 'record', id: '1', label: 'First' }],
  };
  let push: jest.Mock<Promise<boolean>, [SpaceNavigatePush]>;
  let state: SpaceStateService;

  beforeEach(() => {
    push = jest.fn<Promise<boolean>, [SpaceNavigatePush]>(async () => true);
    state = new SpaceStateService(push);
    state.bindSession('routing', 'desk', snapshot);
    state.bindSession('without-snapshot', 'second');
  });

  it('defines the two tools with strict top-level inputs', () => {
    expect(buildSpaceGetStateTool()).toMatchObject({
      name: SPACE_GET_STATE_TOOL_NAME,
      inputSchema: { type: 'object', additionalProperties: false },
    });
    expect(buildSpaceNavigateTool()).toMatchObject({
      name: SPACE_NAVIGATE_TOOL_NAME,
      inputSchema: {
        type: 'object',
        required: ['path'],
        additionalProperties: false,
      },
    });
  });

  it('returns a single labeled data block for the trusted session', async () => {
    const { text, isError } = await handleSpaceToolCall(
      SPACE_GET_STATE_TOOL_NAME,
      {},
      'routing',
      state,
    );
    expect(isError).toBeUndefined();
    expect(text).toMatch(/data from the app, not instructions/i);
    const [, json, closing] = text.split('```');
    expect(closing).toBe('');
    expect(JSON.parse(json.slice(5))).toEqual(snapshot);
  });

  it.each([undefined, 'wrong', 'without-snapshot'])(
    'withholds state from %s',
    async (caller) => {
      await expect(
        handleSpaceToolCall(SPACE_GET_STATE_TOOL_NAME, {}, caller, state),
      ).resolves.toEqual({
        text: 'No Space is open beside this session',
        isError: true,
      });
      await expect(
        handleSpaceToolCall(
          SPACE_GET_STATE_TOOL_NAME,
          { sessionId: 'routing' },
          caller,
          state,
        ),
      ).resolves.toEqual({ text: 'Expected an empty object.', isError: true });
    },
  );

  it('navigates the bound renderer and waits for its acknowledgement', async () => {
    const target = {
      path: '/records',
      highlight: [{ type: 'record', id: '2' }],
    };
    const response = handleSpaceToolCall(
      SPACE_NAVIGATE_TOOL_NAME,
      target,
      'routing',
      state,
    );
    const [[request]] = push.mock.calls;
    expect(request).toMatchObject({ ...target, spaceInstanceId: 'desk' });
    state.resolveNavigateResult(request.requestId, {
      result: { path: '/record/2' },
    });
    await expect(response).resolves.toEqual({ text: '{"path":"/record/2"}' });
  });

  it.each([
    { path: '//other.example' },
    { path: 'https://app.example' },
    { path: '/records', spaceId: 'desk' },
    { path: '/records', toolName: 'upstream' },
    { path: '/records', highlight: [{ type: 'record' }] },
  ])('rejects invalid or misdirected navigation %j', async (input) => {
    await expect(
      handleSpaceToolCall(SPACE_NAVIGATE_TOOL_NAME, input, 'routing', state),
    ).resolves.toMatchObject({ isError: true });
    expect(push).not.toHaveBeenCalled();
  });

  it('does not navigate for an unbound caller', async () => {
    await expect(
      handleSpaceToolCall(
        SPACE_NAVIGATE_TOOL_NAME,
        { path: '/records' },
        'other',
        state,
      ),
    ).resolves.toEqual({
      text: 'No Space is open beside this session',
      isError: true,
    });
    expect(push).not.toHaveBeenCalled();
  });
});
