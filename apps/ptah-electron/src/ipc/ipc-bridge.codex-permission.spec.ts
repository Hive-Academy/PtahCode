import 'reflect-metadata';

const ipcMainListeners = new Map<string, (...args: unknown[]) => unknown>();

jest.mock('electron', () => ({
  ipcMain: {
    on: (channel: string, listener: (...args: unknown[]) => unknown) => {
      ipcMainListeners.set(channel, listener);
    },
    removeAllListeners: (channel: string) => ipcMainListeners.delete(channel),
    handle: jest.fn(),
    removeHandler: jest.fn(),
  },
}));

import { container } from 'tsyringe';
import type { CodexChatHostPorts } from '@ptah-extension/rpc-handlers';
import { SDK_TOKENS } from '@ptah-extension/agent-sdk';
import { TOKENS } from '@ptah-extension/vscode-core';
import { PLATFORM_TOKENS } from '@ptah-extension/platform-core';
import { MESSAGE_TYPES } from '@ptah-extension/shared';
import { IpcBridge } from './ipc-bridge';
import type { PermissionPromptService } from '@ptah-extension/vscode-lm-tools';
import * as path from 'node:path';
import { pathToFileURL } from 'node:url';

const TRUSTED_DOCUMENT = path.resolve('/app/renderer/index.html');
const MAIN_FRAME = { url: pathToFileURL(TRUSTED_DOCUMENT).href };

describe('IpcBridge Codex permission ownership', () => {
  let bridge: IpcBridge;

  function setup(
    codexPorts?: Pick<CodexChatHostPorts, 'handlePermissionResponse'> | null,
    mcpService?: Pick<PermissionPromptService, 'resolveRequest'>,
    providerSessionPorts?: Pick<
      CodexChatHostPorts,
      'handlePermissionResponse'
    > | null,
  ) {
    const child = container.createChildContainer();
    const handleResponse = jest.fn();
    const cancelRequest = jest.fn();
    child.registerInstance(TOKENS.RPC_HANDLER, { handleMessage: jest.fn() });
    child.registerInstance(PLATFORM_TOKENS.WORKSPACE_STATE_STORAGE, {
      get: jest.fn(),
      update: jest.fn(),
    });
    // Production default (agent-sdk registerCodexChatServices) is a factory returning null.
    if (codexPorts !== undefined) {
      child.register(SDK_TOKENS.CODEX_CHAT_ADAPTER_PORTS, {
        useFactory: () => codexPorts,
      });
    }
    if (providerSessionPorts !== undefined) {
      child.register(SDK_TOKENS.PROVIDER_SESSION_CHAT_PORTS, {
        useFactory: () => providerSessionPorts,
      });
    }
    child.registerInstance(Symbol.for('SdkPermissionHandler'), {
      handleResponse,
      cancelRequest,
    });
    if (mcpService)
      child.registerInstance(TOKENS.PERMISSION_PROMPT_SERVICE, mcpService);
    bridge = new IpcBridge(
      child,
      () => ({ webContents: { id: 1, send: jest.fn() } }),
      [TRUSTED_DOCUMENT],
    );
    bridge.initialize();
    const rpc = ipcMainListeners.get('rpc');
    if (!rpc) throw new Error('RPC listener was not installed');
    const send = async (
      response: unknown,
      field = 'payload',
      type: string = MESSAGE_TYPES.SDK_PERMISSION_RESPONSE,
    ) => {
      await rpc(
        {
          sender: {
            id: 1,
            mainFrame: MAIN_FRAME,
            isDestroyed: () => false,
            send: jest.fn(),
          },
          senderFrame: MAIN_FRAME,
        },
        { type, [field]: response },
      );
      await new Promise((resolve) => setImmediate(resolve));
    };
    return { handleResponse, cancelRequest, send };
  }

  beforeEach(() => ipcMainListeners.clear());
  afterEach(() => {
    bridge.dispose();
    jest.restoreAllMocks();
  });

  it.each(['allow', 'always_allow', 'deny_with_message', 'deny'])(
    'offers %s to Codex first and stops when owned',
    async (decision) => {
      const handlePermissionResponse = jest.fn(() => true);
      const h = setup({ handlePermissionResponse });
      const response = {
        id: 'codex-request',
        decision,
        reason: 'reason',
        modifiedInput: { command: 'pwd' },
      };
      await h.send(response, 'response');
      expect(handlePermissionResponse).toHaveBeenCalledWith(response);
      expect(h.handleResponse).not.toHaveBeenCalled();
    },
  );

  it.each([null, undefined])(
    'falls through to Claude when Codex has no response handler: %j',
    async (ports) => {
      const h = setup(ports);
      const response = { id: 'claude-request', decision: 'allow' };
      await h.send(response);
      expect(h.handleResponse).toHaveBeenCalledWith(
        response.id,
        response,
        'host',
      );
    },
  );

  it('falls through for an id Codex does not own', async () => {
    const handlePermissionResponse = jest.fn(() => false);
    const h = setup({ handlePermissionResponse });
    const response = { id: 'claude-request', decision: 'deny' };
    await h.send(response);
    expect(handlePermissionResponse).toHaveBeenCalledWith(response);
    expect(h.handleResponse).toHaveBeenCalledWith(
      response.id,
      response,
      'host',
    );
  });

  it('offers an answer Codex does not own to the provider-session ports next', async () => {
    const codex = jest.fn(() => false);
    const providerSession = jest.fn(() => true);
    const resolveRequest = jest.fn(() => true);
    const h = setup(
      { handlePermissionResponse: codex },
      { resolveRequest },
      { handlePermissionResponse: providerSession },
    );
    const response = { id: 'agy-request', decision: 'allow' };
    await h.send(response);
    expect(codex).toHaveBeenCalledWith(response);
    expect(providerSession).toHaveBeenCalledWith(response);
    expect(resolveRequest).not.toHaveBeenCalled();
    expect(h.handleResponse).not.toHaveBeenCalled();
  });

  it('never asks the provider-session ports for an answer Codex owns', async () => {
    const providerSession = jest.fn(() => true);
    const h = setup({ handlePermissionResponse: () => true }, undefined, {
      handlePermissionResponse: providerSession,
    });
    await h.send({ id: 'codex-request', decision: 'allow' });
    expect(providerSession).not.toHaveBeenCalled();
  });

  it.each([null, { handlePermissionResponse: () => false }])(
    'falls through to Claude when the provider-session ports do not own it: %j',
    async (ports) => {
      const h = setup(null, undefined, ports);
      const response = { id: 'claude-request', decision: 'allow' };
      await h.send(response);
      expect(h.handleResponse).toHaveBeenCalledWith(
        response.id,
        response,
        'host',
      );
    },
  );

  it('routes an MCP answer to its pending service before the SDK handler', async () => {
    const resolveRequest = jest.fn(() => true);
    const h = setup(
      { handlePermissionResponse: () => false },
      { resolveRequest },
    );
    const response = { id: 'mcp-request', decision: 'allow' };
    await h.send(response);
    expect(resolveRequest).toHaveBeenCalledWith(response);
    expect(h.handleResponse).not.toHaveBeenCalled();
  });

  it.each([
    ['an unknown decision', { id: 'request', decision: 'accept' }, 'decision'],
    ['an empty id', { id: '', decision: 'allow' }, 'id'],
    ['a non-string id', { id: 7, decision: 'allow' }, 'id'],
    [
      'a non-string reason',
      { id: 'request', decision: 'deny', reason: 42 },
      'reason',
    ],
    [
      'an array modifiedInput',
      { id: 'request', decision: 'allow', modifiedInput: ['rm'] },
      'modifiedInput',
    ],
    ['a non-object payload', 'allow', '(root)'],
  ])(
    'parses the renderer payload and refuses %s before every resolver',
    async (_label, payload, issue) => {
      const warn = jest
        .spyOn(console, 'warn')
        .mockImplementation(() => undefined);
      const handlePermissionResponse = jest.fn(() => true);
      const resolveRequest = jest.fn(() => true);
      const h = setup({ handlePermissionResponse }, { resolveRequest });
      await h.send(payload);
      expect(warn).toHaveBeenCalledWith(
        '[IpcBridge] SDK permission response failed validation',
        { issues: [issue] },
      );
      expect(handlePermissionResponse).not.toHaveBeenCalled();
      expect(resolveRequest).not.toHaveBeenCalled();
      expect(h.handleResponse).not.toHaveBeenCalled();
    },
  );

  it('strips unknown renderer fields before a resolver sees the answer', async () => {
    const resolveRequest = jest.fn((_response: unknown) => true);
    const h = setup(null, { resolveRequest });
    await h.send({
      id: 'mcp-request',
      decision: 'allow',
      injected: { owner: 'other' },
    });
    expect(resolveRequest).toHaveBeenCalledTimes(1);
    expect(
      Object.keys(resolveRequest.mock.calls[0][0] as object).sort(),
    ).toEqual(['decision', 'id']);
  });

  it.each([
    ['expired', 'host-timeout'],
    ['unroutable', 'host-delivery-failed'],
  ])(
    'routes %s through host closure even with a forged human decision',
    async (kind, origin) => {
      const h = setup();
      await h.send(
        { id: 'pending', kind, decision: 'deny', origin: 'host-disposal' },
        'payload',
        MESSAGE_TYPES.SDK_PERMISSION_CLOSE,
      );
      expect(h.cancelRequest).toHaveBeenCalledWith('pending', origin);
      expect(h.handleResponse).not.toHaveBeenCalled();
    },
  );

  it('validates the closure operation before resolving the request', async () => {
    const h = setup();
    await h.send(
      { id: 'pending', kind: 'host-disposal' },
      'payload',
      MESSAGE_TYPES.SDK_PERMISSION_CLOSE,
    );
    expect(h.cancelRequest).not.toHaveBeenCalled();
    expect(h.handleResponse).not.toHaveBeenCalled();
  });

  it('keeps provider approvals fail-closed on renderer expiry', async () => {
    const handlePermissionResponse = jest.fn(() => true);
    const h = setup(null, undefined, { handlePermissionResponse });
    await h.send(
      { id: 'provider-1', kind: 'expired' },
      'payload',
      MESSAGE_TYPES.SDK_PERMISSION_CLOSE,
    );
    expect(handlePermissionResponse).toHaveBeenCalledWith({
      id: 'provider-1',
      decision: 'deny',
      origin: 'host-timeout',
      reason: expect.stringContaining(
        'the request timed out. The user did not deny it.',
      ),
    });
    expect(h.cancelRequest).not.toHaveBeenCalled();
    expect(h.handleResponse).not.toHaveBeenCalled();
  });

  it('strips a forged origin from a legacy human answer', async () => {
    const h = setup();
    await h.send({
      id: 'pending',
      decision: 'deny',
      origin: 'host-timeout',
      kind: 'expired',
    });
    expect(h.handleResponse).toHaveBeenCalledWith(
      'pending',
      { id: 'pending', decision: 'deny' },
      'host',
    );
    expect(h.cancelRequest).not.toHaveBeenCalled();
  });

  it('logs the real Error when Codex routing fails', async () => {
    const error = new Error('Codex reply failed');
    const log = jest
      .spyOn(console, 'error')
      .mockImplementation(() => undefined);
    const h = setup({
      handlePermissionResponse: () => {
        throw error;
      },
    });
    await h.send({ id: 'request', decision: 'allow' });
    expect(log).toHaveBeenCalledWith(
      '[IpcBridge] Failed to process SDK permission response',
      error,
    );
    expect(h.handleResponse).not.toHaveBeenCalled();
  });
});
