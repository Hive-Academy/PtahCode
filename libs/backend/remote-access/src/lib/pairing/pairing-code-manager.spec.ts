import crypto from 'node:crypto';
import { PairingCodeManager } from './pairing-code-manager';
const local = { kind: 'loopback' } as const;
const authority = { host: 'node.ts.net', port: 443 };
const tail = { kind: 'tailnet', authority } as const;
const ctx = {
  authorityClass: 'loopback',
  authority: { host: 'localhost', port: 47811 },
} as const;
let now = 0;
let manager: PairingCodeManager;
beforeEach(() => {
  now = 0;
  let n = 0;
  manager = new PairingCodeManager({ now: () => now }, (size) =>
    Buffer.alloc(size, n++),
  );
});
it('normalizes and consumes once, keeping the generation until cancellation', () => {
  const compare = jest.spyOn(crypto, 'timingSafeEqual');
  try {
    expect(manager.attempt('0000-0000', ctx)).toEqual({
      ok: false,
      paused: false,
    });
    expect(compare).toHaveBeenCalledTimes(1);
  } finally {
    compare.mockRestore();
  }
  const { code, expiresAt } = manager.create(undefined, local);
  expect(code).toBe('0000-0000');
  expect(expiresAt).toBe(300000);
  const generation = manager.generation;
  expect(manager.attempt('oooo oooo', ctx)).toEqual({
    ok: true,
    scope: local,
    generation,
  });
  expect(manager.generation).toBe(generation);
  expect(manager.attempt(code, ctx).ok).toBe(false);
  manager.cancel('user');
  expect(manager.generation).toBeGreaterThan(generation);
});
it('enforces bounds, expiry and replacement', () => {
  for (const ttl of [59, 901, 60.5, NaN])
    expect(() => manager.create(ttl, local)).toThrow();
  const old = manager.create(900, local);
  const fresh = manager.create(60, local);
  expect(manager.attempt(old.code, ctx).ok).toBe(false);
  now = 60000;
  expect(manager.active).toBeNull();
  expect(manager.attempt(fresh.code, ctx).ok).toBe(false);
});
it('redeems a tailnet-scoped code from loopback, already authenticated at the HTTP layer', () => {
  const { code } = manager.create(60, tail);
  expect(manager.attempt(code, ctx)).toEqual({
    ok: true,
    scope: tail,
    generation: manager.generation,
  });
});
it('counts scope and code failures once and expires on the fifth', () => {
  const other = { authorityClass: 'tailnet', authority } as const;
  // A loopback-scoped code stays out of reach from a tailnet authority.
  expect(manager.attempt(manager.create(60, local).code, other).ok).toBe(false);
  const { code } = manager.create(60, tail);
  // Loopback is always accepted now, so a wrong code (not a scope mismatch) drives
  // the first 4 failures here.
  for (let i = 0; i < 4; i++)
    expect(manager.attempt('0000-0000', ctx).ok).toBe(false);
  expect(manager.active).not.toBeNull();
  expect(
    manager.attempt(code, { ...other, authority: { ...authority, port: 444 } })
      .ok,
  ).toBe(false);
  expect(manager.attempt(code, other).ok).toBe(false);
  expect(manager.attempt(manager.create(60, tail).code, other).ok).toBe(true);
});
it.each([true, false])(
  'pauses across codes until resume or timeout %s',
  (resume) => {
    for (let i = 0; i < 9; i++) {
      manager.create(900, local);
      expect(manager.attempt('bad', ctx)).toEqual({ ok: false, paused: false });
    }
    const { code } = manager.create(900, local);
    expect(manager.attempt('bad', ctx)).toEqual({ ok: false, paused: true });
    expect(manager.attempt(code, ctx).ok).toBe(false);
    expect(() => manager.create(60, local)).toThrow();
    if (resume) manager.resume();
    else now = 600000;
    expect(manager.attempt(code, ctx).ok).toBe(true);
  },
);
