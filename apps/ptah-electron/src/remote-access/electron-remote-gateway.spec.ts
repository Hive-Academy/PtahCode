import 'reflect-metadata';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { container } from 'tsyringe';
import {
  CLI_AGENT_RUNTIME_TOKENS,
  type AgentMessageCoordinator,
} from '@ptah-extension/cli-agent-runtime';
import { PLATFORM_TOKENS } from '@ptah-extension/platform-core';
import { isValidSendMessageParams } from '@ptah-extension/rpc-handlers';
import { RpcHandler, TOKENS, type Logger } from '@ptah-extension/vscode-core';
import {
  REMOTE_ACCESS_SERVICE,
  dispatchRemoteRpc,
  type ClaimResult,
  type MessageRefs,
  type RemoteAccessService,
} from '@ptah-extension/remote-access';
import { IpcBridge } from '../ipc/ipc-bridge';
import {
  ElectronRemoteGateway,
  type GatewayUploadClaims,
} from './electron-remote-gateway';
import {
  registerRemoteAccess,
  wireRemoteAccess,
} from './register-remote-access';
import { rewriteRemoteAttachments } from './remote-attachment-refs';

jest.mock('./remote-attachment-refs', () => {
  const actual = jest.requireActual<typeof import('./remote-attachment-refs')>(
    './remote-attachment-refs',
  );
  return {
    ...actual,
    rewriteRemoteAttachments: jest.fn(actual.rewriteRemoteAttachments),
  };
});

const listeners = new Map<string, (...args: unknown[]) => unknown>();
jest.mock('electron', () => ({
  app: { getVersion: () => 'test', getPath: () => __dirname },
  ipcMain: {
    on: (channel: string, listener: (...args: unknown[]) => unknown) =>
      listeners.set(channel, listener),
    handle: jest.fn(),
    removeHandler: jest.fn(),
    removeAllListeners: jest.fn(),
  },
}));

const correlationId = 'abcdefab-1234-4567-8abc-abcdefabcdef';
const TAB = '11111111-1111-4111-8111-111111111111';
const SESSION = '22222222-2222-4222-8222-222222222222';
const FILE = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const IMAGE = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const call = (method: string, params: unknown = {}) => ({
  type: 'rpc:call',
  payload: { method, params, correlationId },
});
const forbidden = {
  type: 'rpc:response',
  success: false,
  correlationId,
  error: 'Invalid request.',
  errorCode: 'REMOTE_FORBIDDEN',
};

function fakeClaims(dir: string) {
  return {
    deviceRef: jest.fn((deviceId: string) => `ref-${deviceId}`),
    claimMessage: jest.fn<ClaimResult, [string, MessageRefs]>(
      (_deviceRef, refs) => ({
        ok: true,
        claimId: 'claim-1',
        files: refs.files.map((uploadId) => ({
          uploadId,
          path: join(dir, uploadId),
          size: 5,
        })),
        images: refs.images.map((uploadId) => ({
          uploadId,
          path: join(dir, uploadId),
          size: PNG.length,
          mediaType: 'image/png',
        })),
      }),
    ),
    admit: jest.fn(() => true),
    releaseClaim: jest.fn(),
    resolveUploadPath: jest.fn(async (path: string) => path),
    observeDispatch: jest.fn(),
  } satisfies GatewayUploadClaims;
}

async function setup() {
  const dir = await mkdtemp(join(tmpdir(), 'ptah-gateway-refs-'));
  await writeFile(join(dir, FILE), 'alpha');
  await writeFile(join(dir, IMAGE), PNG);
  const setUploadClaims = jest.spyOn(
    ElectronRemoteGateway.prototype,
    'setUploadClaims',
  );
  const scope = container.createChildContainer();
  const logger = {
    debug: jest.fn(),
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
  };
  const rpc = new RpcHandler(logger as unknown as Logger, undefined, undefined);
  scope.registerInstance(TOKENS.RPC_HANDLER, rpc);
  scope.registerInstance(TOKENS.LOGGER, logger);
  scope.registerInstance(PLATFORM_TOKENS.WORKSPACE_STATE_STORAGE, {});
  const agentMessages: Pick<AgentMessageCoordinator, 'findDuplicate'> = {
    findDuplicate: jest.fn(async () => undefined),
  };
  scope.registerInstance(
    CLI_AGENT_RUNTIME_TOKENS.AGENT_MESSAGE_COORDINATOR,
    agentMessages,
  );
  registerRemoteAccess(scope);
  const path = resolve(__dirname, '../renderer/index.html');
  const sender = {
    id: 1,
    mainFrame: { url: pathToFileURL(path).href },
    isDestroyed: () => false,
    send: jest.fn(),
  };
  const bridge = new IpcBridge(scope, () => ({ webContents: sender }), [path]);
  bridge.initialize();
  wireRemoteAccess(scope, bridge);
  const service = scope.resolve<RemoteAccessService>(REMOTE_ACCESS_SERVICE);
  const claims = fakeClaims(dir);
  const gateway = new ElectronRemoteGateway(scope, bridge);
  gateway.setUploadClaims(claims);
  const unwired = new ElectronRemoteGateway(scope, bridge);
  const messages: unknown[] = [];
  const client = service.hub.open({
    readyState: 1,
    bufferedAmount: 0,
    ping: jest.fn(),
    terminate: jest.fn(),
    close: jest.fn(),
    send: jest.fn().mockImplementation((raw: string) => {
      messages.push(JSON.parse(raw));
    }),
  });
  service.hub.authenticate(client, {
    deviceId: 'phone',
    lastSeenAt: Date.now(),
    absoluteExpiresAt: Date.now() + 60000,
  });
  return {
    dir,
    rpc,
    bridge,
    sender,
    service,
    claims,
    agentMessages,
    setUploadClaims,
    messages,
    gateway,
    run: (frame: unknown, via = gateway) =>
      dispatchRemoteRpc(frame, client, service.hub, via),
    unwired,
    desktop: (frame: unknown) =>
      listeners.get('rpc')?.({ sender, senderFrame: sender.mainFrame }, frame),
    dispose: async () => {
      setUploadClaims.mockRestore();
      client.dispose();
      service.closeNow();
      bridge.dispose();
      await rm(dir, { recursive: true, force: true });
    },
  };
}

describe('ElectronRemoteGateway attachment refs', () => {
  let h: Awaited<ReturnType<typeof setup>>;
  beforeEach(async () => {
    jest.mocked(rewriteRemoteAttachments).mockClear();
    h = await setup();
  });
  afterEach(() => h.dispose());

  const inlinePng = { data: PNG.toString('base64'), mediaType: 'image/png' };

  it('wires the service upload claims into the gateway it builds', () => {
    expect(h.setUploadClaims).toHaveBeenCalledWith(h.service.uploadClaims);
  });

  it('rewrites a chat:start frame and binds the reply session to the claim', async () => {
    const handler = jest.fn(async (_params: unknown) => ({
      success: true,
      sessionId: SESSION,
    }));
    h.rpc.registerMethod('chat:start', handler);
    await h.run(
      call('chat:start', {
        tabId: TAB,
        prompt: 'look',
        options: {
          files: [`ptah-upload:${FILE}`],
          images: [{ uploadId: IMAGE }],
        },
      }),
    );
    // D1: the host mints the start's client message id and dispatches it.
    const startId = (handler.mock.calls[0][0] as { clientMessageId?: string })
      .clientMessageId;
    expect(startId).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
    );
    expect(handler).toHaveBeenCalledWith({
      tabId: TAB,
      prompt: 'look',
      options: { files: [join(h.dir, FILE)], images: [inlinePng] },
      clientMessageId: startId,
    });
    expect(h.claims.deviceRef).toHaveBeenCalledWith('phone');
    expect(h.claims.admit).toHaveBeenCalledWith('claim-1', {
      method: 'chat:start',
      tabId: TAB,
      clientMessageId: startId,
    });
    expect(h.claims.observeDispatch).toHaveBeenCalledWith('claim-1', {
      kind: 'replied',
      sessionId: SESSION,
    });
    expect(h.messages.at(-1)).toMatchObject({ success: true, correlationId });
  });

  it('rewrites a chat:continue frame and reports an already settled reply', async () => {
    const handler = jest.fn(async (_params: unknown) => ({
      success: true,
      sessionId: SESSION,
      settled: true,
    }));
    h.rpc.registerMethod('chat:continue', handler);
    await h.run(
      call('chat:continue', {
        tabId: TAB,
        sessionId: SESSION,
        clientMessageId: 'msg-1',
        prompt: 'more',
        files: [`ptah-upload:${FILE}`],
      }),
    );
    expect(handler).toHaveBeenCalledWith({
      tabId: TAB,
      sessionId: SESSION,
      clientMessageId: 'msg-1',
      prompt: 'more',
      files: [join(h.dir, FILE)],
    });
    expect(h.claims.admit).toHaveBeenCalledWith('claim-1', {
      method: 'chat:continue',
      tabId: TAB,
      sessionId: SESSION,
      clientMessageId: 'msg-1',
    });
    expect(h.claims.observeDispatch).toHaveBeenCalledWith('claim-1', {
      kind: 'replied',
      sessionId: SESSION,
      settled: true,
    });
  });

  it('passes a held or deduplicated chat:continue reply on', async () => {
    h.rpc.registerMethod('chat:continue', async () => ({
      success: true,
      sessionId: SESSION,
      enqueued: true,
      deduplicated: true,
    }));
    await h.run(
      call('chat:continue', {
        tabId: TAB,
        sessionId: SESSION,
        clientMessageId: 'msg-1',
        prompt: 'more',
        files: [`ptah-upload:${FILE}`],
      }),
    );
    expect(h.claims.observeDispatch).toHaveBeenCalledWith('claim-1', {
      kind: 'replied',
      sessionId: SESSION,
      enqueued: true,
      deduplicated: true,
    });
  });

  it.each([
    [
      'binds the stored envelope and its receipt state',
      {
        mode: 'queue-next-turn',
        messageId: 'env-1',
        receipt: { id: 'env-1', state: 'accepted' },
      },
      { kind: 'lane', envelopeId: 'env-1', state: 'not-started' },
    ],
    [
      'maps an interrupted-undelivered receipt to a failed envelope',
      {
        mode: 'queue-next-turn',
        messageId: 'env-1',
        receipt: { id: 'env-1', state: 'interrupted-undelivered' },
      },
      { kind: 'lane', envelopeId: 'env-1', state: 'failed' },
    ],
    [
      'reports a deduplicated reply and ignores a receipt of another envelope',
      {
        mode: 'queue-next-turn',
        messageId: 'env-1',
        deduplicated: true,
        receipt: { id: 'env-2', state: 'settled' },
      },
      { kind: 'lane', envelopeId: 'env-1', deduplicated: true },
    ],
    [
      'reports a reply that stored nothing without an envelope',
      { mode: 'unsupported', reasonCode: 'no-session' },
      { kind: 'lane' },
    ],
  ])('agent:sendMessage %s', async (_name, reply, outcome) => {
    h.rpc.registerMethod('agent:sendMessage', async () => reply);
    await h.run(
      call('agent:sendMessage', {
        agentId: 'agent-1',
        message: '',
        turn: { images: [{ uploadId: IMAGE }] },
      }),
    );
    expect(h.claims.observeDispatch).toHaveBeenCalledWith('claim-1', outcome);
  });

  it('rewrites an agent:sendMessage turn and binds the reply envelope', async () => {
    const handler = jest.fn(async (_params: unknown) => ({
      mode: 'queue-next-turn',
      messageId: 'env-1',
    }));
    h.rpc.registerMethod('agent:sendMessage', handler);
    await h.run(
      call('agent:sendMessage', {
        agentId: 'agent-1',
        message: '',
        turn: { images: [{ uploadId: IMAGE }] },
      }),
    );
    expect(handler).toHaveBeenCalledWith({
      agentId: 'agent-1',
      message: '',
      turn: { images: [inlinePng] },
    });
    expect(h.claims.admit).toHaveBeenCalledWith('claim-1', {
      method: 'agent:sendMessage',
    });
    expect(h.claims.observeDispatch).toHaveBeenCalledWith('claim-1', {
      kind: 'lane',
      envelopeId: 'env-1',
    });
  });

  it('recovers an agent:sendMessage retry from its own receipt instead of reclaiming attachments', async () => {
    const agentId = '33333333-3333-4333-8333-333333333333';
    const duplicate = {
      mode: 'queue-next-turn' as const,
      deduplicated: true,
      messageId: 'env-1',
    };
    jest.mocked(h.agentMessages.findDuplicate).mockResolvedValueOnce(duplicate);
    const handler = jest.fn(async () => ({ mode: 'queue-next-turn', messageId: 'env-1' }));
    h.rpc.registerMethod('agent:sendMessage', handler);
    await h.run(
      call('agent:sendMessage', {
        agentId,
        message: '',
        idempotencyKey: 'retry-1',
        turn: { images: [{ uploadId: IMAGE }] },
      }),
    );
    // The device's own key, namespaced (P2 round 9): the client in `setup()`
    // authenticates as device "phone".
    expect(h.agentMessages.findDuplicate).toHaveBeenCalledWith(
      agentId,
      'phone:retry-1',
      { kind: 'user' },
    );
    expect(h.messages.at(-1)).toMatchObject({ success: true, data: duplicate });
    expect(handler).not.toHaveBeenCalled();
    expect(rewriteRemoteAttachments).not.toHaveBeenCalled();
    expect(h.claims.claimMessage).not.toHaveBeenCalled();
    expect(h.claims.observeDispatch).not.toHaveBeenCalled();
  });

  it('namespaces the idempotency key per device, so two devices sharing a key never collide', async () => {
    const agentId = '44444444-4444-4444-8444-444444444444';
    const handler = jest.fn(async (params: unknown) => ({
      mode: 'queue-next-turn',
      messageId: 'env-2',
      params,
    }));
    h.rpc.registerMethod('agent:sendMessage', handler);
    const other = {
      deviceId: 'laptop',
      lastSeenAt: Date.now(),
      absoluteExpiresAt: Date.now() + 60000,
    };
    const messages: unknown[] = [];
    const client = h.service.hub.open({
      readyState: 1,
      bufferedAmount: 0,
      ping: jest.fn(),
      terminate: jest.fn(),
      close: jest.fn(),
      send: jest.fn().mockImplementation((raw: string) => {
        messages.push(JSON.parse(raw));
      }),
    });
    h.service.hub.authenticate(client, other);
    await dispatchRemoteRpc(
      call('agent:sendMessage', {
        agentId,
        message: 'from laptop',
        idempotencyKey: 'shared-key',
      }),
      client,
      h.service.hub,
      h.gateway,
    );
    client.dispose();
    expect(h.agentMessages.findDuplicate).toHaveBeenCalledWith(
      agentId,
      'laptop:shared-key',
      { kind: 'user' },
    );
    expect(handler).toHaveBeenCalledWith(
      expect.objectContaining({ idempotencyKey: 'laptop:shared-key' }),
    );
  });

  it('skips the duplicate pre-check for params the sendMessage schema itself would refuse, and falls through', async () => {
    const agentId = '55555555-5555-4555-8555-555555555555';
    const handler = jest.fn(async () => ({ mode: 'queue-next-turn', messageId: 'env-3' }));
    h.rpc.registerMethod('agent:sendMessage', handler);
    await h.run(
      call('agent:sendMessage', {
        agentId,
        message: '',
        idempotencyKey: 'retry-1',
        turn: { images: [{ uploadId: IMAGE }], unexpectedField: true },
      }),
    );
    expect(h.agentMessages.findDuplicate).not.toHaveBeenCalled();
    expect(handler).toHaveBeenCalled();
  });

  it('still runs the duplicate pre-check for a retry carrying a real image ref', async () => {
    const agentId = '66666666-6666-4666-8666-666666666666';
    const duplicate = {
      mode: 'queue-next-turn' as const,
      deduplicated: true,
      messageId: 'env-6',
    };
    jest.mocked(h.agentMessages.findDuplicate).mockResolvedValueOnce(duplicate);
    const handler = jest.fn(async () => ({ mode: 'queue-next-turn', messageId: 'env-6' }));
    h.rpc.registerMethod('agent:sendMessage', handler);
    await h.run(
      call('agent:sendMessage', {
        agentId,
        message: '',
        idempotencyKey: 'retry-3',
        turn: { images: [{ uploadId: IMAGE }] },
      }),
    );
    expect(h.agentMessages.findDuplicate).toHaveBeenCalledWith(
      agentId,
      'phone:retry-3',
      { kind: 'user' },
    );
    expect(h.messages.at(-1)).toMatchObject({ success: true, data: duplicate });
    expect(handler).not.toHaveBeenCalled();
  });

  it('refuses an agent:sendMessage call before dispatch when its key cannot fit the device namespace', async () => {
    const handler = jest.fn(async () => ({ mode: 'queue-next-turn', messageId: 'env-4' }));
    h.rpc.registerMethod('agent:sendMessage', handler);
    await h.run(
      call('agent:sendMessage', {
        agentId: 'agent-1',
        message: 'hi',
        idempotencyKey: 'k'.repeat(123),
      }),
    );
    expect(h.messages.at(-1)).toEqual(forbidden);
    expect(handler).not.toHaveBeenCalled();
    expect(h.agentMessages.findDuplicate).not.toHaveBeenCalled();
  });

  it('refuses an empty idempotency key remotely exactly as the desktop does, without namespacing it', async () => {
    const received: unknown[] = [];
    // Stands in for the real handler's schema check, which refuses an empty key.
    const handler = jest.fn(async (params: unknown) => {
      received.push(params);
      if (!isValidSendMessageParams(params)) throw new Error('invalid');
      return { mode: 'queue-next-turn', messageId: 'env-7' };
    });
    h.rpc.registerMethod('agent:sendMessage', handler);
    const params = {
      agentId: '88888888-8888-4888-8888-888888888888',
      message: 'hi',
      idempotencyKey: '',
    };
    await h.desktop(call('agent:sendMessage', params));
    await h.run(call('agent:sendMessage', params));
    expect(received).toEqual([params, params]);
    expect(h.agentMessages.findDuplicate).not.toHaveBeenCalled();
    expect(h.messages.at(-1)).toMatchObject({ success: false });
  });

  it('falls through to the normal dispatch path when the duplicate pre-check itself rejects', async () => {
    const agentId = '77777777-7777-4777-8777-777777777777';
    jest.mocked(h.agentMessages.findDuplicate).mockRejectedValueOnce(new Error('store unavailable'));
    const handler = jest.fn(async () => ({ mode: 'queue-next-turn', messageId: 'env-5' }));
    h.rpc.registerMethod('agent:sendMessage', handler);
    await h.run(
      call('agent:sendMessage', {
        agentId,
        message: '',
        idempotencyKey: 'retry-2',
        turn: { images: [{ uploadId: IMAGE }] },
      }),
    );
    expect(h.agentMessages.findDuplicate).toHaveBeenCalledWith(
      agentId,
      'phone:retry-2',
      { kind: 'user' },
    );
    expect(handler).toHaveBeenCalled();
    expect(h.messages.at(-1)).toMatchObject({ success: true });
  });

  it.each([
    ['a failed reply', { success: false, error: 'no' }, { kind: 'failed' }],
    [
      'a cancelled reply',
      { success: false, cancelled: true },
      { kind: 'cancelled' },
    ],
  ])('reports %s as T1', async (_name, reply, outcome) => {
    h.rpc.registerMethod('chat:start', async () => reply);
    await h.run(
      call('chat:start', {
        tabId: TAB,
        options: { files: [`ptah-upload:${FILE}`] },
      }),
    );
    expect(h.claims.observeDispatch).toHaveBeenCalledWith('claim-1', outcome);
  });

  it('reports a handler error as a failed dispatch', async () => {
    h.rpc.registerMethod('chat:start', async () => {
      throw new Error('boom');
    });
    await h.run(
      call('chat:start', {
        tabId: TAB,
        options: { files: [`ptah-upload:${FILE}`] },
      }),
    );
    expect(h.claims.observeDispatch).toHaveBeenCalledWith('claim-1', {
      kind: 'failed',
    });
    expect(h.messages.at(-1)).toMatchObject({ success: false });
  });

  it('reports a throwing dispatcher as failed and still answers the caller', async () => {
    jest
      .spyOn(h.bridge.dispatcher, 'dispatchRpc')
      .mockRejectedValueOnce(new Error('boom'));
    await h.run(
      call('chat:start', {
        tabId: TAB,
        options: { images: [{ uploadId: IMAGE }] },
      }),
    );
    expect(h.claims.observeDispatch).toHaveBeenCalledWith('claim-1', {
      kind: 'failed',
    });
    expect(h.messages.at(-1)).toMatchObject({
      success: false,
      error: 'Request failed',
    });
  });

  it.each([
    [
      'a ref at the wrong location',
      call('chat:start', { tabId: TAB, files: [`ptah-upload:${FILE}`] }),
    ],
    [
      'a raw path',
      call('chat:continue', {
        tabId: TAB,
        sessionId: SESSION,
        clientMessageId: 'm',
        files: ['/etc/passwd'],
      }),
    ],
    [
      'inline image data',
      call('agent:sendMessage', {
        agentId: 'a',
        message: '',
        turn: { images: [{ uploadId: IMAGE, data: 'AAAA' }] },
      }),
    ],
    [
      'a duplicate id',
      call('chat:start', {
        tabId: TAB,
        options: { images: [{ uploadId: IMAGE }, { uploadId: IMAGE }] },
      }),
    ],
    [
      'chat:continue refs without a clientMessageId',
      call('chat:continue', {
        tabId: TAB,
        sessionId: SESSION,
        images: [{ uploadId: IMAGE }],
      }),
    ],
  ])('refuses %s before dispatch with nothing claimed', async (_name, frame) => {
    const handler = jest.fn(async () => ({ success: true }));
    h.rpc.registerMethod(frame.payload.method, handler);
    await h.run(frame);
    expect(h.messages.at(-1)).toEqual(forbidden);
    expect(handler).not.toHaveBeenCalled();
    expect(h.claims.claimMessage).not.toHaveBeenCalled();
    expect(h.claims.observeDispatch).not.toHaveBeenCalled();
  });

  it('refuses a wrong-kind ref the store rejects, with the same response', async () => {
    h.claims.claimMessage.mockReturnValueOnce({
      ok: false,
      reason: 'wrong-kind',
    });
    const handler = jest.fn(async () => ({ success: true }));
    h.rpc.registerMethod('chat:start', handler);
    await h.run(
      call('chat:start', { tabId: TAB, options: { images: [{ uploadId: FILE }] } }),
    );
    expect(h.messages.at(-1)).toEqual(forbidden);
    expect(h.claims.claimMessage).toHaveBeenCalledWith('ref-phone', {
      files: [],
      images: [FILE],
    });
    expect(handler).not.toHaveBeenCalled();
    expect(h.claims.admit).not.toHaveBeenCalled();
    expect(h.claims.observeDispatch).not.toHaveBeenCalled();
  });

  it('refuses refs on a gateway whose upload claims were never set', async () => {
    const handler = jest.fn(async () => ({ success: true }));
    h.rpc.registerMethod('chat:start', handler);
    await h.run(
      call('chat:start', {
        tabId: TAB,
        options: { files: [`ptah-upload:${FILE}`] },
      }),
      h.unwired,
    );
    expect(h.messages.at(-1)).toEqual(forbidden);
    expect(handler).not.toHaveBeenCalled();
  });

  it('dispatches a call without refs unchanged and never reports an outcome', async () => {
    const handler = jest.fn(async (_params: unknown) => ({ success: true }));
    h.rpc.registerMethod('chat:start', handler);
    const params = { tabId: TAB, prompt: 'hi', options: { model: 'm' } };
    await h.run(call('chat:start', params));
    expect(handler).toHaveBeenCalledWith(params);
    expect(h.claims.claimMessage).not.toHaveBeenCalled();
    expect(h.claims.observeDispatch).not.toHaveBeenCalled();
  });

  it('leaves desktop frames untouched: raw paths and inline images reach the handler', async () => {
    const handler = jest.fn(async (_params: unknown) => ({ success: true }));
    h.rpc.registerMethod('chat:start', handler);
    const params = {
      tabId: TAB,
      options: {
        files: ['/home/user/notes.md'],
        images: [{ data: 'AAAA', mediaType: 'image/png' }],
      },
    };
    await h.desktop(call('chat:start', params));
    expect(handler).toHaveBeenCalledWith(params);
    expect(rewriteRemoteAttachments).not.toHaveBeenCalled();
    expect(h.claims.claimMessage).not.toHaveBeenCalled();
    await h.run(call('chat:start', params));
    expect(rewriteRemoteAttachments).toHaveBeenCalledTimes(1);
    expect(h.messages.at(-1)).toEqual(forbidden);
    expect(handler).toHaveBeenCalledTimes(1);
  });
});
