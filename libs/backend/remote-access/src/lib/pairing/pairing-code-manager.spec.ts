import crypto from 'node:crypto';
import { PAIRING } from '../remote-access.constants';
import { PairingCodeManager } from './pairing-code-manager';
const local = { kind: 'loopback' } as const;
const authority = { host: 'node.ts.net', port: 443 };
const tail = { kind: 'tailnet', authority } as const;
const ctx = {
  authorityClass: 'loopback',
  authority: { host: 'localhost', port: 47811 },
} as const;
const peer = { authorityClass: 'tailnet', authority } as const;
/** A wrong code: nothing to keep, so the attempt budget shrinks. */
const wrongCode = { ok: false, paused: false, mismatch: 'code' } as const;
/** The right code at the wrong address: the code itself stays usable. */
const wrongScope = { ok: false, paused: false, mismatch: 'scope' } as const;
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
    expect(manager.attempt('0000-0000', ctx)).toEqual(wrongCode);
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
it('counts a wrong code once and expires the code on the fifth', () => {
  const { code } = manager.create(60, local);
  for (let i = 1; i < PAIRING.attemptsPerCode; i++) {
    expect(manager.attempt('bad', ctx)).toEqual(wrongCode);
    expect(manager.active).not.toBeNull();
  }
  expect(manager.attempt('bad', ctx)).toEqual(wrongCode);
  expect(manager.active).toBeNull();
  expect(manager.attempt(code, ctx).ok).toBe(false);
});
it('TASK_2026_2468_8d81 refuses a scope mismatch without spending the code', () => {
  const { code } = manager.create(60, local);
  expect(manager.attempt(code, peer)).toEqual(wrongScope);
  expect(manager.active).not.toBeNull();
  // The same characters pair at the address the code was scoped to.
  expect(manager.attempt(code, ctx).ok).toBe(true);
});
it('TASK_2026_2468_8d81 refuses a tailnet code at another authority and keeps it', () => {
  const { code } = manager.create(60, tail);
  for (const other of [
    { ...peer, authority: { ...authority, port: 444 } },
    { ...peer, authority: { ...authority, host: 'other.ts.net' } },
    ctx,
  ])
    expect(manager.attempt(code, other)).toEqual(wrongScope);
  expect(manager.active).not.toBeNull();
  expect(manager.attempt(code, peer).ok).toBe(true);
});
it('TASK_2026_2468_8d81 survives a full attempt budget of scope mismatches', () => {
  const { code } = manager.create(60, tail);
  for (let i = 0; i < PAIRING.attemptsPerCode; i++)
    expect(manager.attempt(code, ctx)).toEqual(wrongScope);
  expect(manager.active).not.toBeNull();
  expect(manager.attempt(code, peer).ok).toBe(true);
});
it('TASK_2026_2468_8d81 never pauses on scope mismatches alone', () => {
  const { code } = manager.create(900, tail);
  for (let i = 0; i <= PAIRING.globalFailureLimit; i++)
    expect(manager.attempt(code, ctx)).toEqual(wrongScope);
  expect(manager.paused).toBe(false);
  expect(manager.attempt(code, peer).ok).toBe(true);
});
it.each([true, false])(
  'pauses across codes until resume or timeout %s',
  (resume) => {
    for (let i = 0; i < 9; i++) {
      manager.create(900, local);
      expect(manager.attempt('bad', ctx)).toEqual(wrongCode);
    }
    const { code } = manager.create(900, local);
    expect(manager.attempt('bad', ctx)).toEqual({
      ok: false,
      paused: true,
      mismatch: 'code',
    });
    expect(manager.attempt(code, ctx).ok).toBe(false);
    expect(() => manager.create(60, local)).toThrow();
    if (resume) manager.resume();
    else now = 600000;
    expect(manager.attempt(code, ctx).ok).toBe(true);
  },
);
