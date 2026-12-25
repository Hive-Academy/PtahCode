import type { Session, WebContents } from 'electron';
import {
  applySpaceWebRtcPolicy,
  clearSpaceOriginData,
  installSpaceSessionHooks,
} from './space-session-hooks';

type Listener = (
  details: Record<string, unknown>,
  callback: (response: Record<string, unknown>) => void,
) => void;

describe('Space session hooks', () => {
  let onRequest: Listener;
  let onResponse: Listener;

  beforeEach(() => {
    installSpaceSessionHooks({
      webRequest: {
        onBeforeSendHeaders: (listener: Listener) => (onRequest = listener),
        onHeadersReceived: (listener: Listener) => (onResponse = listener),
      },
    } as unknown as Session);
  });

  const run = (listener: Listener, details: Record<string, unknown>) => {
    let result: Record<string, unknown> = {};
    listener(details, (response) => (result = response));
    return result;
  };
  const request = { Cookie: 'a=1', cookie: 'b=2', Accept: '*/*' };
  const response = { 'Set-Cookie': ['a=1'], 'set-cookie': ['b=2'], X: ['1'] };
  const disposed = {
    get parent(): never {
      throw new Error('Render frame was disposed');
    },
  };

  it.each([
    ['a child frame', { frame: { parent: {} } }],
    ['no frame', {}],
    ['a null frame', { frame: null }],
    ['a disposed frame', { frame: disposed }],
  ])('removes cookies for %s', (_name, extra) => {
    expect(run(onRequest, { ...extra, requestHeaders: request })).toEqual({
      requestHeaders: { Accept: '*/*' },
    });
    expect(run(onResponse, { ...extra, responseHeaders: response })).toEqual({
      responseHeaders: { X: ['1'] },
    });
  });

  it('keeps cookies for the top frame of an app window', () => {
    const frame = { parent: null };

    expect(run(onRequest, { frame, requestHeaders: request })).toEqual({});
    expect(run(onResponse, { frame, responseHeaders: response })).toEqual({});
  });

  it('keeps the WebRTC traffic of a window on proxied paths', () => {
    const setWebRTCIPHandlingPolicy = jest.fn();
    applySpaceWebRtcPolicy({
      setWebRTCIPHandlingPolicy,
    } as unknown as WebContents);

    expect(setWebRTCIPHandlingPolicy).toHaveBeenCalledWith(
      'disable_non_proxied_udp',
    );
  });

  it('clears the stored data of one Space origin', async () => {
    const clearStorageData = jest.fn().mockResolvedValue(undefined);
    const host = 'a'.repeat(26);

    await clearSpaceOriginData(
      { clearStorageData } as unknown as Session,
      host,
    );

    expect(clearStorageData).toHaveBeenCalledWith({
      origin: `ptah-space://${host}`,
    });
  });
});
