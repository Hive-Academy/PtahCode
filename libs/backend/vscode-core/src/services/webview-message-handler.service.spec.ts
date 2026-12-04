import 'reflect-metadata';
import { MESSAGE_TYPES } from '@ptah-extension/shared';
import { WebviewMessageHandlerService } from './webview-message-handler.service';

it('forwards the structured background pin refusal to the webview', async () => {
  const refusal = {
    success: false,
    error: 'Pin refused',
    errorCode: 'AUTH_REQUIRED',
    cause: 'signed-out',
    blockingCell: 'memory-curator',
    correlationId: 'curator-pin',
  };
  const handleMessage = jest.fn().mockResolvedValue(refusal);
  const postMessage = jest.fn();
  const service = new WebviewMessageHandlerService(
    { debug: jest.fn() } as never,
    { handleMessage } as never,
    { resolveRequest: jest.fn() },
    {} as never,
  );

  await service.handleMessage({ webviewId: 'chat', webview: { postMessage } as never }, {
    type: MESSAGE_TYPES.RPC_CALL,
    payload: { method: 'memory:setTriggers', params: {}, correlationId: refusal.correlationId },
  });

  expect(postMessage).toHaveBeenCalledWith({
    type: MESSAGE_TYPES.RPC_RESPONSE,
    data: undefined,
    ...refusal,
  });
});

describe('WebviewMessageHandlerService permission replies', () => {
  const logger = {
    debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn(), trace: jest.fn(),
  };
  const resolveRequest = jest.fn();
  const handleResponse = jest.fn();
  const cancelRequest = jest.fn();
  const runtimeContainer = {
    isRegistered: jest.fn(() => true),
    resolve: jest.fn(() => ({ handleResponse, cancelRequest })),
  };
  const handler = new WebviewMessageHandlerService(
    logger as never,
    {} as never,
    { resolveRequest },
    runtimeContainer as never,
  );
  const config = { webviewId: 'chat', webview: {} as never };

  beforeEach(() => jest.clearAllMocks());

  it('consumes an MCP card answer sent through the SDK message path', async () => {
    resolveRequest.mockReturnValueOnce(true);
    const response = { id: 'mcp-1', decision: 'allow' };
    await handler.handleMessage(config, { type: MESSAGE_TYPES.SDK_PERMISSION_RESPONSE, response });
    expect(resolveRequest).toHaveBeenCalledWith(response);
    expect(handleResponse).not.toHaveBeenCalled();
  });

  it('passes a non-MCP answer to the SDK handler', async () => {
    resolveRequest.mockReturnValueOnce(false);
    await handler.handleMessage(config, {
      type: MESSAGE_TYPES.SDK_PERMISSION_RESPONSE,
      response: { id: 'sdk-1', decision: 'deny', origin: 'host-disposal' },
    });
    expect(handleResponse).toHaveBeenCalledWith('sdk-1', { id: 'sdk-1', decision: 'deny' });
  });

  it('drops a legacy response with a missing decision and leaves the request pending', async () => {
    await handler.handleMessage(config, {
      type: MESSAGE_TYPES.SDK_PERMISSION_RESPONSE,
      response: { id: 'sdk-1' },
    });
    expect(logger.warn).toHaveBeenCalledWith(expect.any(String), { requestId: 'sdk-1' });
    expect(cancelRequest).not.toHaveBeenCalled();
    expect(resolveRequest).not.toHaveBeenCalled();
    expect(handleResponse).not.toHaveBeenCalled();
  });

  it('assigns the host timeout origin to a dedicated expiry message', async () => {
    await handler.handleMessage(config, {
      type: MESSAGE_TYPES.SDK_PERMISSION_CLOSE,
      payload: { id: 'sdk-1', kind: 'expired', decision: 'deny', origin: 'host-disposal' },
    });
    expect(cancelRequest).toHaveBeenCalledWith('sdk-1', 'host-timeout');
    expect(handleResponse).not.toHaveBeenCalled();
  });
});
