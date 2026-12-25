import {
  authenticateWithoutRegistry,
  extractAuthToken,
  isAllowedHost,
  isJsonContentType,
  isRejectedOrigin,
  resetMcpGateRegistryLog,
  splitCredential,
} from './mcp-http-gate';
import {
  MCP_AUTH_REQUIRED_CODE,
  MCP_AUTH_REQUIRED_MESSAGE,
} from '../mcp-core/mcp-caller-auth.types';

const TOKEN = 'a'.repeat(43);
const OTHER = 'b'.repeat(43);

describe('mcp http gate', () => {
  it('accepts only loopback hosts on the bound port', () => {
    expect(isAllowedHost('localhost:51820', 51820)).toBe(true);
    expect(isAllowedHost(' 127.0.0.1:51820 ', 51820)).toBe(true);
    expect(isAllowedHost('[::1]:51820', 51820)).toBe(true);
    expect(isAllowedHost('localhost:51821', 51820)).toBe(false);
    expect(isAllowedHost('evil.example:51820', 51820)).toBe(false);
    expect(isAllowedHost(undefined, 51820)).toBe(false);
    expect(isAllowedHost(['localhost:51820'], 51820)).toBe(false);
    expect(isAllowedHost('localhost:1', 0)).toBe(false);
  });

  it('rejects any present Origin and ignores a missing one', () => {
    expect(isRejectedOrigin(undefined)).toBe(false);
    expect(isRejectedOrigin('')).toBe(false);
    expect(isRejectedOrigin('   ')).toBe(false);
    expect(isRejectedOrigin('http://localhost')).toBe(true);
    expect(isRejectedOrigin('http://evil.test')).toBe(true);
    expect(isRejectedOrigin(['http://localhost'])).toBe(true);
  });

  it('accepts application/json with an optional charset', () => {
    expect(isJsonContentType('application/json')).toBe(true);
    expect(isJsonContentType('application/json; charset=utf-8')).toBe(true);
    expect(isJsonContentType('Application/JSON;charset=UTF-8')).toBe(true);
    expect(isJsonContentType('text/plain')).toBe(false);
    expect(isJsonContentType(undefined)).toBe(false);
  });

  it('strips a leading auth segment and ignores a query token', () => {
    const split = splitCredential(undefined, `/auth/${TOKEN}/session/tab-1?token=nope`);
    expect(split).toEqual({
      ok: true,
      token: TOKEN,
      identityUrl: '/session/tab-1?token=nope',
    });
  });

  it('fails when bearer and path tokens differ', () => {
    expect(splitCredential(`Bearer ${TOKEN}`, `/auth/${OTHER}/`)).toEqual({
      ok: false,
    });
  });

  it('fails a malformed Authorization instead of treating it as legacy', () => {
    expect(splitCredential('Bearer short', '/')).toEqual({ ok: false });
    expect(splitCredential('Basic abc', '/')).toEqual({ ok: false });
  });

  it('reads a single file token and ignores zero or several', () => {
    expect(extractAuthToken(`http://localhost/auth/${TOKEN}/workspace/x`)).toBe(
      TOKEN,
    );
    expect(extractAuthToken('http://localhost/workspace/x')).toBeUndefined();
    expect(
      extractAuthToken(`/auth/${TOKEN}/x /auth/${OTHER}/y`),
    ).toBeUndefined();
  });

  // TASK_2026_2498: with a token required, a server started without a registry
  // refuses every request. That is the one availability risk of the change, so
  // the refusal names its cause once, and not once per request.
  describe('authenticateWithoutRegistry', () => {
    beforeEach(() => resetMcpGateRegistryLog());

    const failure = {
      ok: false,
      failure: {
        httpStatus: 401,
        jsonRpcCode: MCP_AUTH_REQUIRED_CODE,
        message: MCP_AUTH_REQUIRED_MESSAGE,
      },
    };

    it('refuses a tokened and an untokened request alike', () => {
      expect(authenticateWithoutRegistry({ token: TOKEN })).toEqual(failure);
      expect(authenticateWithoutRegistry({ agentId: 'lane-a' })).toEqual(
        failure,
      );
    });

    it('logs the missing registry once, naming the cause', () => {
      const error = jest.fn();
      authenticateWithoutRegistry({ agentId: 'lane-a' }, { error });
      authenticateWithoutRegistry({ token: TOKEN }, { error });
      authenticateWithoutRegistry({}, { error });
      expect(error).toHaveBeenCalledTimes(1);
      const [message, context] = error.mock.calls[0] ?? [];
      expect(message).toContain('no caller token registry');
      expect(message).toContain('dependency-injection failure');
      expect(context).toEqual({ tokenPresented: false });
      // The token itself is never logged.
      expect(JSON.stringify(error.mock.calls)).not.toContain(TOKEN);
    });

    it('refuses with no logger at all', () => {
      expect(authenticateWithoutRegistry({ agentId: 'lane-a' })).toEqual(
        failure,
      );
    });
  });
});
