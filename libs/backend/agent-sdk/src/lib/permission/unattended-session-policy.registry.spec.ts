import 'reflect-metadata';
import { container } from 'tsyringe';
import { createMockLogger } from '@ptah-extension/shared/testing';
import { TOKENS, type Logger } from '@ptah-extension/vscode-core';
import {
  UNATTENDED_DENY_WINDOW_MAX_MS,
  UnattendedSessionPolicyRegistry,
  type UnattendedSessionPolicy,
} from './unattended-session-policy.registry';
import { SdkError } from '../errors';

const TAB_ID = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';

function makePolicy(
  overrides: Partial<UnattendedSessionPolicy> = {},
): UnattendedSessionPolicy {
  return {
    bashAllowlist: ['git status'],
    writableRoot: '/root/.claude-worktrees/child',
    denyWindowMs: 30_000,
    ownerLabel: 'parent tab',
    childLabel: 'child (branch)',
    ...overrides,
  };
}

describe('UnattendedSessionPolicyRegistry', () => {
  let registry: UnattendedSessionPolicyRegistry;

  beforeEach(() => {
    registry = new UnattendedSessionPolicyRegistry();
  });

  it('returns the registered policy for its routing id', () => {
    registry.register(TAB_ID, makePolicy());
    expect(registry.get(TAB_ID)).toMatchObject({
      bashAllowlist: ['git status'],
      writableRoot: '/root/.claude-worktrees/child',
      denyWindowMs: 30_000,
      ownerLabel: 'parent tab',
    });
  });

  it('keeps the limited-by-child marker only when it is set', () => {
    registry.register(TAB_ID, makePolicy({ limitedByChild: true }));
    expect(registry.get(TAB_ID)?.limitedByChild).toBe(true);
    registry.register(TAB_ID, makePolicy());
    expect(registry.get(TAB_ID)).not.toHaveProperty('limitedByChild');
  });

  it('returns undefined for an unknown or undefined id', () => {
    registry.register(TAB_ID, makePolicy());
    expect(registry.get('other-tab')).toBeUndefined();
    expect(registry.get(undefined)).toBeUndefined();
  });

  it('the disposer removes the registration and is idempotent', () => {
    const dispose = registry.register(TAB_ID, makePolicy());
    dispose();
    expect(registry.get(TAB_ID)).toBeUndefined();
    expect(() => dispose()).not.toThrow();
  });

  it('a stale disposer does not remove a newer registration under the same id', () => {
    const disposeOld = registry.register(
      TAB_ID,
      makePolicy({ ownerLabel: 'old' }),
    );
    registry.register(TAB_ID, makePolicy({ ownerLabel: 'new' }));

    disposeOld();

    expect(registry.get(TAB_ID)?.ownerLabel).toBe('new');
  });

  it.each([
    ['negative', -5, 0],
    ['zero', 0, 0],
    ['NaN', Number.NaN, 0],
    ['infinite', Number.POSITIVE_INFINITY, 0],
    ['in range', 45_000, 45_000],
    ['above the ceiling', 3_600_000, UNATTENDED_DENY_WINDOW_MAX_MS],
  ])('clamps a %s deny window', (_label, input, expected) => {
    registry.register(TAB_ID, makePolicy({ denyWindowMs: input }));
    expect(registry.get(TAB_ID)?.denyWindowMs).toBe(expected);
  });

  it('stores a copy, so mutating the caller array does not change the policy', () => {
    const allowlist = ['git status'];
    registry.register(TAB_ID, makePolicy({ bashAllowlist: allowlist }));
    allowlist.push('rm -rf');
    expect(registry.get(TAB_ID)?.bashAllowlist).toEqual(['git status']);
  });

  it.each(['', '   '])('refuses a blank routing id %p', (id) => {
    expect(() => registry.register(id, makePolicy())).toThrow(SdkError);
  });

  describe('parent level resolver', () => {
    it('answers undefined with no resolver, for an unknown id and for a throwing resolver', () => {
      const registry = new UnattendedSessionPolicyRegistry();
      expect(registry.parentLevelOf('tab-p')).toBeUndefined();
      registry.setParentLevelResolver((id) => {
        if (id === 'boom') throw new Error('x');
        return id === 'tab-p' ? 'yolo' : undefined;
      });
      expect(registry.parentLevelOf('tab-p')).toBe('yolo');
      expect(registry.parentLevelOf('other')).toBeUndefined();
      expect(registry.parentLevelOf('boom')).toBeUndefined();
      expect(registry.parentLevelOf(undefined)).toBeUndefined();
    });
  });

  describe('level change listener', () => {
    const sources = ['user', 'rollback', 'live-only', 'parent-follow'] as const;

    it('does nothing with no listener', () => {
      expect(() => registry.notifyLevelChange(TAB_ID, 'plan', 'user')).not.toThrow();
    });

    it.each(sources)('passes the id, the level and the source %s', (source) => {
      const listener = jest.fn();
      registry.setLevelChangeListener(listener);
      registry.notifyLevelChange(TAB_ID, 'yolo', source);
      expect(listener.mock.calls).toEqual([[TAB_ID, 'yolo', source]]);
    });

    it('keeps one listener and removes it with undefined', () => {
      const first = jest.fn();
      const second = jest.fn();
      registry.setLevelChangeListener(first);
      registry.setLevelChangeListener(second);
      registry.notifyLevelChange(TAB_ID, 'ask', 'user');
      registry.setLevelChangeListener(undefined);
      registry.notifyLevelChange(TAB_ID, 'plan', 'user');
      expect(first).not.toHaveBeenCalled();
      expect(second).toHaveBeenCalledTimes(1);
    });

    it.each([
      ['throws', () => { throw new Error('listener down'); }],
      ['rejects', () => Promise.reject(new Error('listener down'))],
      ['throws a plain value', () => { throw 'listener down'; }],
    ] as const)('logs a listener that %s and does not throw', async (_case, listener) => {
      const logger = createMockLogger();
      const reporting = new UnattendedSessionPolicyRegistry(logger as unknown as Logger);
      reporting.setLevelChangeListener(listener);
      expect(() => reporting.notifyLevelChange(TAB_ID, 'plan', 'user')).not.toThrow();
      await Promise.resolve();
      await Promise.resolve();
      expect(logger.error.mock.calls).toEqual([
        [
          expect.stringContaining('level change listener failed'),
          expect.objectContaining({ message: 'listener down' }),
        ],
      ]);
    });

    it('takes the host logger from the container and also builds without one', () => {
      const scope = container.createChildContainer();
      scope.resolve(UnattendedSessionPolicyRegistry).notifyLevelChange(TAB_ID, 'plan', 'user');
      const logger = createMockLogger();
      scope.registerInstance(TOKENS.LOGGER, logger);
      const resolved = scope.resolve(UnattendedSessionPolicyRegistry);
      resolved.setLevelChangeListener(() => { throw new Error('listener down'); });
      resolved.notifyLevelChange(TAB_ID, 'plan', 'user');
      expect(logger.error).toHaveBeenCalledTimes(1);
    });
  });

  describe('releaseIfCurrent', () => {
    const policy = {
      bashAllowlist: [], writableRoot: '/w', denyWindowMs: 0,
      ownerLabel: 'o', childLabel: 'c', limitedByChild: true,
    };

    it('releases the registration that the caller read', () => {
      const own = new UnattendedSessionPolicyRegistry();
      own.register(TAB_ID, policy);
      const read = own.get(TAB_ID);
      if (!read) throw new Error('no policy');
      expect(own.releaseIfCurrent(TAB_ID, read)).toBe(true);
      expect(own.get(TAB_ID)).toBeUndefined();
      expect(own.releaseIfCurrent(TAB_ID, read)).toBe(false);
    });

    it('does not release a newer registration with the same content', () => {
      const own = new UnattendedSessionPolicyRegistry();
      own.register(TAB_ID, policy);
      const read = own.get(TAB_ID);
      if (!read) throw new Error('no policy');
      own.register(TAB_ID, policy);
      expect(own.releaseIfCurrent(TAB_ID, read)).toBe(false);
      expect(own.get(TAB_ID)?.limitedByChild).toBe(true);
    });
  });
});
