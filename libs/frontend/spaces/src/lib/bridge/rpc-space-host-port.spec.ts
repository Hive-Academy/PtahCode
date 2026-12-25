import { TestBed } from '@angular/core/testing';
import { ClaudeRpcService } from '@ptah-extension/core';
import { flush, HOST, SPACE_KEY } from '../../testing/fake-space-host';
import { SPACE_HOST_PORT } from './space-host-port';

it('calls the typed webview RPCs and persists only accepted location reports', async () => {
  const data = { ok: true, result: { content: [] } };
  const call = jest.fn().mockResolvedValue({ success: true, data });
  TestBed.configureTestingModule({
    providers: [{ provide: ClaudeRpcService, useValue: { call } }],
  });
  const port = TestBed.inject(SPACE_HOST_PORT);
  const ref = {
    host: HOST,
    spaceKey: SPACE_KEY,
    spaceId: 'connection:launch',
    instanceId: 'instance',
  };

  await port.list('connection');
  await port.open(ref.spaceId, '/last');
  expect(
    await port.appRequest(ref, {
      method: 'tools/call',
      params: { name: 'read' },
    }),
  ).toBe(data);
  port.report(ref, { kind: 'location', path: '/records', title: 'Records' });
  port.report(ref, { kind: 'selection', items: [] });
  await expect(port.refreshManifest(ref.spaceId)).resolves.toBe(data);
  await port.saveConnection('connection', 'test-key');
  await port.close(ref.instanceId);
  await flush();

  expect(call.mock.calls.map(([method, params]) => [method, params])).toEqual([
    ['space:list', { connectionId: 'connection' }],
    ['space:open', { spaceId: ref.spaceId, path: '/last' }],
    [
      'space:appRequest',
      {
        instanceId: ref.instanceId,
        method: 'tools/call',
        params: { name: 'read' },
      },
    ],
    ['space:reportState', { spaceId: ref.spaceId, path: '/records' }],
    ['space:reportState', { spaceId: ref.spaceId, menuChanged: true }],
    ['space:saveConnection', { connectionId: 'connection', key: 'test-key' }],
    ['space:close', { instanceId: ref.instanceId }],
  ]);
});

it('returns a closed offline error when the app request RPC fails', async () => {
  const call = jest.fn().mockResolvedValue({
    success: false,
    error: 'RPC deadline reached',
  });
  TestBed.configureTestingModule({
    providers: [{ provide: ClaudeRpcService, useValue: { call } }],
  });
  const port = TestBed.inject(SPACE_HOST_PORT);

  await expect(
    port.appRequest(
      { host: HOST, spaceKey: SPACE_KEY, instanceId: 'instance' },
      { method: 'tools/call', params: { name: 'read' } },
    ),
  ).resolves.toEqual({
    ok: false,
    error: {
      code: -32002,
      message: 'App server unreachable',
      data: { reason: 'network' },
    },
  });
});

it('matches trusted teardown pushes by instance or document and unsubscribes', () => {
  TestBed.configureTestingModule({
    providers: [{ provide: ClaudeRpcService, useValue: { call: jest.fn() } }],
  });
  const port = TestBed.inject(SPACE_HOST_PORT);
  const ref = { host: HOST, spaceKey: SPACE_KEY, instanceId: 'instance' };
  const teardown = jest.fn();
  const unsubscribe = port.onTeardown?.(ref, teardown);
  const push = (payload: unknown, source: Window | null = null) =>
    window.dispatchEvent(
      new MessageEvent('message', {
        source,
        data: { type: 'space:teardown', payload },
      }),
    );
  push(ref, window);
  push({ ...ref, host: 'another-host' });
  push({ ...ref, spaceKey: 'another-space' });
  push({ ...ref, instanceId: 'stale-instance' });
  expect(teardown).not.toHaveBeenCalled();
  push(ref);
  push({ host: HOST, spaceKey: SPACE_KEY });
  expect(teardown).toHaveBeenCalledTimes(2);
  unsubscribe?.();
  push(ref);
  expect(teardown).toHaveBeenCalledTimes(2);
});
