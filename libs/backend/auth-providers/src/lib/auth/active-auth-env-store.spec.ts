/**
 * `ActiveAuthEnvStore` (#1715, B14a): frozen values, a monotonic revision,
 * and entries that disappear when their provider is dropped.
 */

import 'reflect-metadata';
import type { AuthEnv } from '@ptah-extension/shared';
import { ActiveAuthEnvStore } from './active-auth-env-store';

// Provider ids as constants: a literal first argument to `publish` reads as
// an event type to the repository's lint rule.
const A = 'provider-a';
const B = 'provider-b';

describe('ActiveAuthEnvStore', () => {
  it('returns null for a provider that was never published', () => {
    const store = new ActiveAuthEnvStore();
    expect(store.get(A)).toBeNull();
    expect(store.revision()).toBe(0);
  });

  it('publishes a frozen copy that later writes to the source cannot reach', () => {
    const store = new ActiveAuthEnvStore();
    const source: AuthEnv = { ANTHROPIC_BASE_URL: 'https://openrouter.ai/api' };
    store.publish(A, source);
    source.ANTHROPIC_BASE_URL = 'http://elsewhere';

    const view = store.get(A);
    expect(view).toEqual({ ANTHROPIC_BASE_URL: 'https://openrouter.ai/api' });
    expect(Object.isFrozen(view)).toBe(true);
  });

  it('keeps only AuthEnv names that hold a value', () => {
    const store = new ActiveAuthEnvStore();
    const source = {
      ANTHROPIC_BASE_URL: 'https://api.z.ai/api/anthropic',
      ANTHROPIC_API_KEY: '',
      ANTHROPIC_AUTH_TOKEN: undefined,
      PATH: '/bin',
    } as AuthEnv;
    store.publish(A, source);
    expect(store.get(A)).toEqual({
      ANTHROPIC_BASE_URL: 'https://api.z.ai/api/anthropic',
    });
  });

  it('replaces an entry on republish without changing the value a reader holds', () => {
    const store = new ActiveAuthEnvStore();
    store.publish(A, { ANTHROPIC_DEFAULT_HAIKU_MODEL: 'old' });
    const held = store.get(A);
    store.publish(A, { ANTHROPIC_DEFAULT_HAIKU_MODEL: 'new' });

    expect(held).toEqual({ ANTHROPIC_DEFAULT_HAIKU_MODEL: 'old' });
    expect(store.get(A)).toEqual({
      ANTHROPIC_DEFAULT_HAIKU_MODEL: 'new',
    });
  });

  it('keys entries by provider, so one publish never touches another', () => {
    const store = new ActiveAuthEnvStore();
    store.publish(A, { ANTHROPIC_BASE_URL: 'https://a' });
    store.publish(B, { ANTHROPIC_BASE_URL: 'https://b' });
    expect(store.get(A)).toEqual({ ANTHROPIC_BASE_URL: 'https://a' });
    expect(store.get(B)).toEqual({ ANTHROPIC_BASE_URL: 'https://b' });
  });

  it('bumps the revision on every publish, including an identical republish', () => {
    const store = new ActiveAuthEnvStore();
    store.publish(A, { ANTHROPIC_BASE_URL: 'https://a' });
    const first = store.revision();
    store.publish(A, { ANTHROPIC_BASE_URL: 'https://a' });
    expect(store.revision()).toBeGreaterThan(first);
  });

  it('drops one provider on teardown and bumps the revision', () => {
    const store = new ActiveAuthEnvStore();
    store.publish(A, { ANTHROPIC_BASE_URL: 'https://a' });
    store.publish(B, { ANTHROPIC_BASE_URL: 'https://b' });
    const before = store.revision();

    store.drop(A);

    expect(store.get(A)).toBeNull();
    expect(store.get(B)).toEqual({ ANTHROPIC_BASE_URL: 'https://b' });
    expect(store.revision()).toBeGreaterThan(before);
  });

  it('drops every provider with dropAll', () => {
    const store = new ActiveAuthEnvStore();
    store.publish(A, { ANTHROPIC_BASE_URL: 'https://a' });
    store.publish(B, { ANTHROPIC_BASE_URL: 'https://b' });
    const before = store.revision();

    store.dropAll();

    expect(store.get(A)).toBeNull();
    expect(store.get(B)).toBeNull();
    expect(store.revision()).toBeGreaterThan(before);
  });

  it('never moves the revision backwards, and a no-op drop leaves it alone', () => {
    const store = new ActiveAuthEnvStore();
    store.drop(B);
    store.dropAll();
    expect(store.revision()).toBe(0);

    const seen: number[] = [];
    store.publish(A, {});
    seen.push(store.revision());
    store.drop(A);
    seen.push(store.revision());
    store.publish(A, {});
    seen.push(store.revision());
    store.dropAll();
    seen.push(store.revision());
    expect(seen).toEqual([...seen].sort((x, y) => x - y));
    expect(new Set(seen).size).toBe(seen.length);
  });

  it('exposes the last published provider as active until it is dropped', () => {
    const store = new ActiveAuthEnvStore();
    expect(store.active()).toBeNull();
    store.publish(A, { ANTHROPIC_BASE_URL: 'https://a.example' });
    store.publish(B, { ANTHROPIC_BASE_URL: 'https://b.example' });
    expect(store.active()).toEqual({ ANTHROPIC_BASE_URL: 'https://b.example' });

    // Dropping another provider leaves the active one alone.
    store.drop(A);
    expect(store.active()).toEqual({ ANTHROPIC_BASE_URL: 'https://b.example' });
    store.drop(B);
    expect(store.active()).toBeNull();

    store.publish(A, { ANTHROPIC_BASE_URL: 'https://a.example' });
    store.dropAll();
    expect(store.active()).toBeNull();
  });
});
