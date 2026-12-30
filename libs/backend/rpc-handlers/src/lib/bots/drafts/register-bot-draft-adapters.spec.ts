jest.mock('@ptah-extension/workspace-intelligence', () =>
  require('../../../test-utils/heavy-module-mocks').workspaceIntelligenceMock(),
);

import 'reflect-metadata';
import { EventEmitter } from 'node:events';
import { container } from 'tsyringe';
import { SDK_TOKENS } from '@ptah-extension/agent-sdk';
import {
  BOTS_TOKENS,
  BOT_DRAFT_TOKENS,
  type BotDraftRepositoryPort,
  type BotDraftService,
} from '@ptah-extension/bots';
import { SessionChildRegistry } from '@ptah-extension/cli-agent-runtime';
import { MEMORY_CONTRACT_TOKENS } from '@ptah-extension/memory-contracts';
import { PERSISTENCE_TOKENS } from '@ptah-extension/persistence-sqlite';
import { PLATFORM_TOKENS } from '@ptah-extension/platform-core';
import type { SessionMetadataChangedNotification } from '@ptah-extension/shared';
import { TOKENS } from '@ptah-extension/vscode-core';
import {
  BOT_DRAFT_SESSION_LOOKUP_TOKEN,
  BOT_DRAFT_TOOLS_TOKEN,
  BOT_SESSION_PROBE_TOKEN,
} from '@ptah-extension/vscode-lm-tools';
import { BotDraftSessionLookupAdapter } from './bot-draft-session-lookup';
import {
  expireDueBotDrafts,
  registerBotDraftAdapters,
  registerBotDraftToolBindings,
} from './register-bot-draft-adapters';

describe('registerBotDraftAdapters & BotDraftSessionLookupAdapter', () => {
  it('registers all tokens lazily without resolving dependencies at registration time', () => {
    const child = container.createChildContainer();
    const resolveSpy = jest.spyOn(child, 'resolve');

    registerBotDraftAdapters(child);

    expect(resolveSpy).not.toHaveBeenCalled();
    expect(child.isRegistered(BOT_DRAFT_TOKENS.DESKTOP_CONTROL)).toBe(true);
    expect(child.isRegistered(BOT_DRAFT_TOKENS.BOTS_PORT)).toBe(true);
    expect(child.isRegistered(BOT_DRAFT_TOKENS.SERVICE)).toBe(true);
  });

  it('leaves the MCP tool ports unbound until the host binds them on purpose', () => {
    const child = container.createChildContainer();
    registerBotDraftAdapters(child);

    expect(child.isRegistered(BOT_DRAFT_TOOLS_TOKEN)).toBe(false);
    expect(child.isRegistered(BOT_SESSION_PROBE_TOKEN)).toBe(false);
    expect(child.isRegistered(BOT_DRAFT_SESSION_LOOKUP_TOKEN)).toBe(false);

    const resolveSpy = jest.spyOn(child, 'resolve');
    registerBotDraftToolBindings(child);
    expect(resolveSpy).not.toHaveBeenCalled();
    expect(child.isRegistered(BOT_DRAFT_TOOLS_TOKEN)).toBe(true);
    expect(child.isRegistered(BOT_SESSION_PROBE_TOKEN)).toBe(true);
    expect(child.isRegistered(BOT_DRAFT_SESSION_LOOKUP_TOKEN)).toBe(true);
  });

  it('expires session drafts on metadata deleted events, ignores other kinds, logs failures, and unsubscribes on dispose', async () => {
    const child = container.createChildContainer();
    const events = new EventEmitter();
    const expireSession = jest.fn((id: string) =>
      id === 's-1' ? ['draft-1'] : [],
    );
    const expireDue = jest.fn(() => []);
    const notifier = jest.fn();
    const logger = {
      info: jest.fn(),
      warn: jest.fn(),
      error: jest.fn(),
      debug: jest.fn(),
    };

    child.registerInstance(TOKENS.LOGGER, logger);
    child.registerInstance(PLATFORM_TOKENS.WORKSPACE_PROVIDER, {
      getWorkspaceFolders: () => ['/repo'],
      getConfiguration: () => false,
    });
    child.registerInstance(BOTS_TOKENS.APPLICATION, {});
    child.registerInstance(BOTS_TOKENS.CATALOG, {});
    child.registerInstance(BOTS_TOKENS.WORKSPACE_AUTHORIZATION, {
      authorize: async (r: string) => r,
    });
    child.registerInstance(PERSISTENCE_TOKENS.BOT_REPOSITORY, {
      list: () => [],
    });
    child.registerInstance(PERSISTENCE_TOKENS.BOT_DRAFT_REPOSITORY, {
      expireSession,
      expireDue,
      listStaleAccepting: () => [],
    } as unknown as BotDraftRepositoryPort);
    child.registerInstance(BOT_DRAFT_TOKENS.CHANGE_NOTIFIER, notifier);
    child.registerInstance(MEMORY_CONTRACT_TOKENS.MEMORY_OWNER_RESOLVER, {
      resolveForSession: () => ({ kind: 'none' }),
    });
    child.registerInstance(SDK_TOKENS.SDK_SESSION_METADATA_STORE, {
      onMetadataChanged: (
        listener: (payload: SessionMetadataChangedNotification) => void,
      ) => {
        events.on('changed', listener);
        return () => events.off('changed', listener);
      },
      get: async () => null,
    });

    registerBotDraftAdapters(child);
    const service = child.resolve<BotDraftService>(BOT_DRAFT_TOKENS.SERVICE);

    events.emit('changed', {
      kind: 'updated',
      sessionId: 's-1',
      workspaceId: '/repo',
    });
    events.emit('changed', {
      kind: 'created',
      sessionId: 's-1',
      workspaceId: '/repo',
    });
    expect(expireSession).not.toHaveBeenCalled();

    child.registerInstance(SDK_TOKENS.SDK_SESSION_LIFECYCLE_MANAGER, {
      find: (id: string) =>
        id === 's-1'
          ? { realSessionId: 's-1', tabId: 'tab-1', config: { tabId: 'tab-1' } }
          : undefined,
    });
    events.emit('changed', {
      kind: 'deleted',
      sessionId: 's-1',
      workspaceId: '/repo',
    });
    await Promise.resolve();
    expect(expireSession).toHaveBeenCalledWith('s-1', expect.any(Number));
    expect(expireSession).not.toHaveBeenCalledWith('tab-1', expect.any(Number));
    expect(expireSession).toHaveBeenCalledTimes(1);
    expect(notifier).toHaveBeenCalledWith('draft-1');

    expireSession.mockImplementationOnce(() => {
      throw new Error('sqlite busy');
    });
    events.emit('changed', {
      kind: 'deleted',
      sessionId: 's-2',
      workspaceId: '/repo',
    });
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(logger.warn).toHaveBeenCalledWith(
      '[BotDrafts] Failed to expire drafts for deleted session',
      expect.objectContaining({ sessionId: 's-2' }),
    );

    await expireDueBotDrafts(child);
    expect(expireDue).toHaveBeenCalledTimes(1);

    await child.dispose();
    expireSession.mockClear();
    events.emit('changed', {
      kind: 'deleted',
      sessionId: 's-3',
      workspaceId: '/repo',
    });
    expect(expireSession).not.toHaveBeenCalled();
    expect(service).toBeDefined();
  });

  it('resolves child, parent, and title lazily and optionally via SessionChildRegistry and SessionMetadataStore', async () => {
    const registry = new SessionChildRegistry();
    const reservation = registry.reserveSlot(0);
    if (!reservation) throw new Error('Expected reservation');
    registry.add(
      {
        childSessionId: 'child-1',
        parentSessionId: 'parent-1',
        label: 'Child 1',
        workspaceRoot: '/repo',
        worktreePath: '/repo/.worktree',
        branch: 'feat/x',
        baseRef: 'HEAD',
        deliverables: [],
        subagentPtahTools: 'available',
        task: 'Do work',
        startedAt: new Date().toISOString(),
        reportsDelivered: 0,
        reportsRefused: 0,
        turnsSettled: 0,
      },
      reservation,
    );
    const metadataMap = new Map<
      string,
      { name: string; isChildSession?: boolean }
    >([
      ['parent-1', { name: 'Main Tab' }],
      ['persisted-child', { name: 'Old Child', isChildSession: true }],
    ]);

    const lookup = new BotDraftSessionLookupAdapter({
      resolveChildRegistry: () => registry,
      resolveMetadataStore: () => ({
        get: async (id: string) => (metadataMap.get(id) as never) ?? null,
      }),
    });

    await expect(lookup.isChildCaller('child-1')).resolves.toBe(true);
    await expect(lookup.isChildCaller('persisted-child')).resolves.toBe(true);
    await expect(lookup.isChildCaller('parent-1')).resolves.toBe(false);
    expect(lookup.getParentSessionId('child-1')).toBe('parent-1');
    expect(lookup.getParentSessionId('parent-1')).toBeNull();
    await expect(lookup.getSessionTitle('parent-1')).resolves.toBe('Main Tab');
    await expect(lookup.getSessionTitle('missing')).resolves.toBeNull();

    const emptyLookup = new BotDraftSessionLookupAdapter({
      resolveChildRegistry: () => null,
      resolveMetadataStore: () => null,
    });
    await expect(emptyLookup.isChildCaller('child-1')).resolves.toBe(false);
    expect(emptyLookup.getParentSessionId('child-1')).toBeNull();
    await expect(emptyLookup.getSessionTitle('parent-1')).resolves.toBeNull();
  });
});
