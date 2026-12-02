import 'reflect-metadata';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { container } from 'tsyringe';
import { TOKENS, type Logger } from '@ptah-extension/vscode-core';
import {
  SDK_TOKENS,
  PostToolUseCallbackRegistry,
  SubagentToolStartCallbackRegistry,
} from '@ptah-extension/agent-sdk';
import {
  LANE_OUTCOME_TOKENS,
  registerLaneOutcomeServices,
  startAndRegisterLaneOutcomes,
  type LaneOutcomesDisposer,
  type RoutingBypassReaderPort,
} from '@ptah-extension/lane-outcomes';
import { MIGRATIONS, PERSISTENCE_TOKENS, registerPersistenceSqliteServices } from '@ptah-extension/persistence-sqlite';
import { PLATFORM_TOKENS } from '@ptah-extension/platform-core';
import { LANE_ROUTING_TOKENS } from '@ptah-extension/lane-routing';
import { bindRoutingBypassPorts, ROUTING_BYPASS_READER, ROUTING_BYPASS_RECORDER } from './routing-bypass-composition';

it('shares the routing bypass DI tokens with lane-routing', () => {
  expect(LANE_ROUTING_TOKENS.ROUTING_BYPASS_RECORDER).toBe(ROUTING_BYPASS_RECORDER);
  expect(LANE_ROUTING_TOKENS.ROUTING_BYPASS_READER).toBe(ROUTING_BYPASS_READER);
});

it.each([true, false])('wires optional audit ports and SDK subscriptions in Electron phase order (SQLite: %s)', async (sqlite) => {
  const phase = readFileSync(join(__dirname, 'phase-2-libraries.ts'), 'utf8');
  expect(phase).toMatch(/registerPersistenceSqliteServices\(container, logger\);\s*bindRoutingBypassPorts\(container, logger\);/);
  const setup = readFileSync(join(__dirname, 'container.ts'), 'utf8');
  const libraries = setup.indexOf('registerPhase2Libraries(root, logger);');
  expect(libraries).toBeGreaterThanOrEqual(0);
  expect(setup.indexOf('startAndRegisterLaneOutcomes(root, logger,')).toBeGreaterThan(libraries);

  const c = container.createChildContainer();
  const logger = { debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() } as unknown as Logger;
  const db = new DatabaseSync(':memory:');
  c.registerInstance(TOKENS.LOGGER, logger);
  c.registerInstance(PLATFORM_TOKENS.STATE_STORAGE, { get: () => undefined, update: async () => undefined, keys: () => [] });
  c.registerInstance(PLATFORM_TOKENS.WORKSPACE_PROVIDER, {
    getWorkspaceRoot: () => '/open/sub',
    getWorkspaceFolders: () => ['/open', '/open/sub'],
  });
  const start = new SubagentToolStartCallbackRegistry(logger);
  const post = new PostToolUseCallbackRegistry(logger);
  c.registerInstance(SDK_TOKENS.SDK_SUBAGENT_TOOL_START_CALLBACK_REGISTRY, start);
  c.registerInstance(SDK_TOKENS.SDK_POST_TOOL_USE_CALLBACK_REGISTRY, post);
  registerLaneOutcomeServices(c, logger);
  expect(c.isRegistered(ROUTING_BYPASS_READER)).toBe(false);
  if (sqlite) {
    c.registerInstance(PERSISTENCE_TOKENS.SQLITE_DB_PATH, ':memory:');
    registerPersistenceSqliteServices(c, logger);
    for (const migration of MIGRATIONS) {
      if ((migration.version === 54 || migration.version === 85) && migration.sql) db.exec(migration.sql);
    }
    c.registerInstance(PERSISTENCE_TOKENS.SQLITE_CONNECTION, {
      db: {
        prepare: db.prepare.bind(db),
        transaction: <T>(run: () => T) => run,
      },
      isOpen: true,
      onDidOpen: () => ({ dispose: () => undefined }),
    });
  }
  bindRoutingBypassPorts(c, logger);
  startAndRegisterLaneOutcomes(c, logger);
  const disposer = c.resolve<LaneOutcomesDisposer>(LANE_OUTCOME_TOKENS.DISPOSER);
  try {
    expect(start.size).toBe(sqlite ? 1 : 0);
    expect(post.size).toBe(sqlite ? 1 : 0);
    expect(c.isRegistered(ROUTING_BYPASS_RECORDER)).toBe(sqlite);
    expect(c.isRegistered(ROUTING_BYPASS_READER)).toBe(sqlite);
    if (!sqlite) return;
    expect(c.resolve(ROUTING_BYPASS_RECORDER)).toBe(c.resolve(LANE_OUTCOME_TOKENS.BYPASS_RECORDER));
    const reader = c.resolve<RoutingBypassReaderPort>(ROUTING_BYPASS_READER);
    expect(reader).toBe(c.resolve(LANE_OUTCOME_TOKENS.BYPASS_READER));

    const payload = { toolUseId: 'tool-1', sessionId: 'parent', workspaceRoot: '/open/sub/.worktrees/run', timestamp: 10 };
    start.notifyAll(payload);
    const completion = { ...payload, toolName: 'Agent', toolInput: {}, toolOutput: {}, exitCode: null, success: true, agentId: 'child' };
    post.notifyAll(completion);
    post.notifyAll({ ...completion, toolName: 'Task', toolUseId: 'tool-2' });
    post.notifyAll({ ...completion, toolName: 'Read', toolUseId: 'read' });
    post.notifyAll({ ...completion, toolUseId: 'failed', success: false });
    post.notifyAll({ ...completion, toolUseId: 'unknown', workspaceRoot: '/outside' });
    expect((await reader.readBypass({ sinceMs: 10 })).sessions).toEqual([]);
    await disposer.dispose();
    expect((await reader.readBypass({ sinceMs: 10 })).sessions).toEqual([
      expect.objectContaining({ sessionId: 'parent', unroutedSubagentRuns: 2 }),
    ]);
    expect(start.size).toBe(0);
    expect(post.size).toBe(0);
  } finally {
    await disposer.dispose();
    db.close();
  }
});
