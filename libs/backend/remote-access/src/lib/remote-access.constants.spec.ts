import {
  MESSAGE_TYPES,
  REMOTE_ACCESS_RPC_METHOD_NAMES,
  REMOTE_ACCESS_RPC_PARAMS_SCHEMAS,
  isDesktopOnlyMessageType,
} from '@ptah-extension/shared';
import { REMOTE_FIRE_AND_FORGET_TYPES } from './ports';
import {
  BIND_HOST,
  EXPOSURE,
  HTTP_LIMITS,
  PAIRING,
  REMOTE_ACCESS_PORTS,
  REMOTE_CLOSE,
  REMOTE_PING,
  SAFE_ID_PATTERN,
  SERVE_HOST_HEADER,
  STATUS_PUSH,
  TOKENS,
  WS_LIMITS,
} from './remote-access.constants';

describe('remote access contracts', () => {
  it('uses distinct unprivileged ports and binds only IPv4 loopback', () => {
    expect(BIND_HOST).toBe('127.0.0.1');
    const ports = Object.values(REMOTE_ACCESS_PORTS).flatMap(
      ({ local, tailnet }) => {
        expect([41873, 51820]).not.toContain(local);
        expect(tailnet).not.toBe(443);
        return [local, tailnet];
      },
    );
    expect(new Set(ports).size).toBe(4);
    for (const port of ports) {
      expect(Number.isInteger(port)).toBe(true);
      expect(port).toBeGreaterThanOrEqual(1024);
      expect(port).toBeLessThanOrEqual(65535);
    }
    // S0/E1/E2 measured on 2026-12-13: tailscale serve keeps the Host header.
    expect(SERVE_HOST_HEADER).toBe('preserved');
  });

  it('bounds pairing, global failures and credential lifetime', () => {
    expect(PAIRING).toEqual({
      codeTtlDefaultSec: 300,
      codeTtlMinSec: 60,
      codeTtlMaxSec: 900,
      attemptsPerCode: 5,
      globalFailureWindowMs: 600000,
      globalFailureLimit: 10,
      pauseMs: 600000,
      bodyMaxBytes: 4096,
      labelMaxChars: 64,
      revocationSettleMaxMs: 5000,
    });
    expect(TOKENS).toEqual({
      prefix: 'ptr1',
      idChars: 12,
      secretBytes: 32,
      absoluteLifetimeMs: 30 * 86400000,
      idleLifetimeMs: 14 * 86400000,
      lastSeenSaveIntervalMs: 60000,
    });
  });

  it('keeps strict admin schemas aligned with the pairing limits', () => {
    expect(Object.keys(REMOTE_ACCESS_RPC_PARAMS_SCHEMAS)).toEqual(
      REMOTE_ACCESS_RPC_METHOD_NAMES,
    );
    for (const schema of Object.values(REMOTE_ACCESS_RPC_PARAMS_SCHEMAS)) {
      expect(schema.safeParse({ unexpected: true }).success).toBe(false);
    }
    const create =
      REMOTE_ACCESS_RPC_PARAMS_SCHEMAS['remoteAccess:createPairingCode'];
    expect(create.safeParse({}).success).toBe(true);
    for (const ttlSec of [PAIRING.codeTtlMinSec, PAIRING.codeTtlMaxSec]) {
      expect(create.safeParse({ ttlSec }).success).toBe(true);
    }
    for (const ttlSec of [59, 900.1, 901, 60.5, '300']) {
      expect(create.safeParse({ ttlSec }).success).toBe(false);
    }
    expect(
      REMOTE_ACCESS_RPC_PARAMS_SCHEMAS[
        'remoteAccess:signOutAllDevices'
      ].safeParse({ resetUnreadableStore: false }).success,
    ).toBe(false);
  });

  it('caps connections, frames and exposure checks', () => {
    expect(HTTP_LIMITS).toEqual({
      requestTimeoutMs: 10000,
      headersTimeoutMs: 10000,
      keepAliveTimeoutMs: 5000,
      maxHeadersCount: 64,
      maxConnections: 64,
    });
    expect(WS_LIMITS).toEqual({
      preAuthRawBytes: 4096,
      authTimeoutMs: 5000,
      maxPayloadBytes: 33554432,
      backlogCloseBytes: 8388608,
      outboundWarnBytes: 4194304,
      maxAuthenticated: 8,
      maxPendingAuth: 4,
      pingIntervalMs: 30000,
      pongTimeoutMs: 10000,
      closeGraceMs: 2000,
      revokeCloseWithinMs: 1000,
    });
    expect(REMOTE_CLOSE).toEqual({
      PROTOCOL: 4400,
      UNAUTHORIZED: 4401,
      SLOW_CLIENT: 4408,
      DISABLED: 4410,
      TOO_MANY: 4429,
      OPENED_ELSEWHERE: 4411,
      MESSAGE_TOO_BIG: 1009,
    });
    expect(EXPOSURE).toEqual({
      checkIntervalMs: 60000,
      freshnessMs: 180000,
      cliTimeoutMs: 5000,
      cliOutputMaxBytes: 1048576,
      quitRemovalBudgetMs: 5000,
      minCliVersion: { major: 1, minor: 52 },
    });
    expect(STATUS_PUSH.maxWaitMs).toBe(250);
    expect(REMOTE_PING).toEqual({
      feature: 'ping',
      hostRateLimitMs: 1000,
      wakeBurstMs: 250,
      minIntervalMs: 1250,
      timeoutMinMs: 4000,
      timeoutInitialMs: 5000,
      timeoutMaxMs: 8000,
      timeoutMultiplier: 3,
      stormCooldownMs: 30000,
    });
  });

  it('validates protocol IDs structurally even when they contain code-shaped text', () => {
    for (const id of [
      'a',
      'a'.repeat(128),
      'a._:-Z9',
      '12345678-abcd-4abc-8abc-abcdefabcdef',
      'abcdefab-1234-4567-8abc-abcdefabcdef',
    ]) {
      expect(id).toMatch(SAFE_ID_PATTERN);
    }
    for (const id of [
      '',
      'a'.repeat(129),
      'a b',
      'a\nb',
      'id\n',
      'a\0',
      'a/b',
    ]) {
      expect(id).not.toMatch(SAFE_ID_PATTERN);
    }
  });

  it('reserves all admin pushes and permits only the four prompt message types', () => {
    for (const type of [
      MESSAGE_TYPES.REMOTE_ACCESS_STATUS_CHANGED,
      MESSAGE_TYPES.REMOTE_ACCESS_DEVICE_PAIRED,
      MESSAGE_TYPES.REMOTE_ACCESS_PAIRING_CODE_ENDED,
      'remoteAccess:future',
      'space:future',
    ]) {
      expect(isDesktopOnlyMessageType(type)).toBe(true);
    }
    expect(isDesktopOnlyMessageType('other:remoteAccess:future')).toBe(false);
    expect(REMOTE_FIRE_AND_FORGET_TYPES).toEqual([
      MESSAGE_TYPES.SDK_PERMISSION_RESPONSE,
      MESSAGE_TYPES.SDK_PERMISSION_CLOSE,
      MESSAGE_TYPES.ASK_USER_QUESTION_RESPONSE,
      MESSAGE_TYPES.AGENT_MONITOR_PERMISSION_RESPONSE,
    ]);
  });
});
