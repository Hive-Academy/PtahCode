import 'reflect-metadata';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  DESKTOP_GRANT_APPROVAL_METHODS,
  DesktopApprovalGuard,
  desktopApprovalGuard,
} from '@ptah-extension/vscode-core';
import { describeApi } from './code-execution.engine';
import {
  DESKTOP_GRANT_API_POLICY,
  assertDesktopGrantApiCall,
  type DesktopGrantApiPath,
} from './desktop-grant-api-policy';
import { DESKTOP_GRANT_TOOL_POLICY } from './desktop-grant-tool-policy';

/**
 * Each API path that does what one MCP tool does, and that tool. A path and
 * its tool are refused together or allowed together.
 */
const PATH_TOOLS: Readonly<Partial<Record<DesktopGrantApiPath, string>>> = {
  'agent.spawn': 'ptah_agent_spawn',
  'agent.beginSpawn': 'ptah_agent_spawn',
  'agent.executeSpawn': 'ptah_agent_spawn',
  'agent.message': 'ptah_agent_message',
  'agent.control': 'ptah_agent_message_control',
  'agent.ack': 'ptah_agent_message_ack',
  'agent.status': 'ptah_agent_status',
  'agent.read': 'ptah_agent_read',
  'agent.messageStatus': 'ptah_agent_message_status',
  'agent.report': 'ptah_agent_report',
  'agent.stop': 'ptah_agent_stop',
  'agent.list': 'ptah_agent_list',
  'agent.usage': 'ptah_lane_usage',
  'session.start': 'ptah_session_start',
  'session.send': 'ptah_session_send',
  'session.handoff': 'ptah_session_handoff',
  'session.acknowledge': 'ptah_session_handoff_ack',
  'session.status': 'ptah_session_status',
  'session.read': 'ptah_session_read',
  'session.stop': 'ptah_session_stop',
  'session.close': 'ptah_session_close',
  'session.clearFinished': 'ptah_session_clear_finished',
  'sessionOrganization.linkTask': 'ptah_session_link_task',
  'cron.create': 'ptah_cron_create',
  'cron.update': 'ptah_cron_update',
  'cron.toggle': 'ptah_cron_toggle',
  'cron.runNow': 'ptah_cron_run_now',
  'cron.delete': 'ptah_cron_delete',
  'cron.get': 'ptah_cron_get',
  'cron.list': 'ptah_cron_list',
  'cron.nextFire': 'ptah_cron_next_fire',
  'cron.runs': 'ptah_cron_runs',
  'harness.createSkill': 'ptah_harness_create_skill',
  'harness.installMcpServer': 'ptah_harness_install_mcp_server',
  'harness.proposeConfig': 'ptah_harness_propose_config',
  'harness.listInstalledMcpServers': 'ptah_harness_list_installed_mcp',
  'harness.searchMcpRegistry': 'ptah_harness_search_mcp_registry',
  'harness.searchSkills': 'ptah_harness_search_skills',
  'git.worktreeAdd': 'ptah_git_worktree_add',
  'git.worktreeRemove': 'ptah_git_worktree_remove',
  'git.worktreeList': 'ptah_git_worktree_list',
  'tasks.create': 'ptah_task_create',
  'tasks.update': 'ptah_task_update',
  'tasks.get': 'ptah_task_get',
  'tasks.list': 'ptah_task_list',
  'tasks.check': 'ptah_task_check',
  'tasks.closeOut': 'ptah_task_close_out',
  'tasks.closeOutStatus': 'ptah_task_close_out_status',
  'tasks.cleanupCompleted': 'ptah_task_cleanup_completed',
  'code.reindex': 'ptah_code_reindex',
  'code.searchSymbols': 'ptah_code_search_symbols',
  'code.grep': 'ptah_grep',
  'code.readSymbol': 'ptah_read_symbol',
  'ast.analyze': 'ptah_ast_analyze',
  'context.enrichFile': 'ptah_context_enrich_file',
  'context.countTokens': 'ptah_count_tokens',
  'dependencies.getDependents': 'ptah_get_dependents',
  'dependencies.getDependencies': 'ptah_get_dependencies',
  'dependencies.getSymbolIndex': 'ptah_get_symbol_index',
  'diagnostics.getAll': 'ptah_get_diagnostics',
  'ide.lsp.getReferences': 'ptah_lsp_references',
  'ide.lsp.getDefinition': 'ptah_lsp_definitions',
  'ide.editor.getDirtyFiles': 'ptah_get_dirty_files',
  'json.validate': 'ptah_json_validate',
  'knowledge.search': 'ptah_knowledge_search',
  'memory.search': 'ptah_memory_search',
  'relevance.rankFiles': 'ptah_relevance_rank_files',
  'project.detectMonorepo': 'ptah_project_detect_monorepo',
  'workspace.analyze': 'ptah_workspace_analyze',
  'search.findFiles': 'ptah_search_files',
  'webSearch.search': 'ptah_web_search',
  'route.decide': 'ptah_route_decide',
  'skill.describe': 'ptah_skill_read',
  'dashboard.proposeSpec': 'ptah_dashboard_propose_spec',
  'surface.update': 'ptah_surface_update',
  'surface.getState': 'ptah_surface_get_state',
  'browser.navigate': 'ptah_browser_navigate',
  'browser.screenshot': 'ptah_browser_screenshot',
  'browser.evaluate': 'ptah_browser_evaluate',
  'browser.click': 'ptah_browser_click',
  'browser.type': 'ptah_browser_type',
  'browser.getContent': 'ptah_browser_content',
  'browser.networkRequests': 'ptah_browser_network',
  'browser.close': 'ptah_browser_close',
  'browser.status': 'ptah_browser_status',
  'browser.recordStart': 'ptah_browser_record_start',
  'browser.recordStop': 'ptah_browser_record_stop',
  'desktop.getCapabilities': 'ptah_desktop_capabilities',
  'desktop.listMonitors': 'ptah_desktop_list_monitors',
  'desktop.captureScreen': 'ptah_desktop_capture_screen',
  'desktop.captureRegion': 'ptah_desktop_capture_region',
  'desktop.movePointer': 'ptah_desktop_move_pointer',
  'desktop.click': 'ptah_desktop_click',
  'desktop.drag': 'ptah_desktop_drag',
  'desktop.scroll': 'ptah_desktop_scroll',
  'desktop.typeText': 'ptah_desktop_type_text',
  'desktop.pressKeys': 'ptah_desktop_press_keys',
};

/** A fake ptah API with a method at each path of the record. */
function apiOfPolicy(): Record<string, unknown> {
  const api: Record<string, unknown> = {};
  for (const path of Object.keys(DESKTOP_GRANT_API_POLICY)) {
    const parts = path.split('.');
    let node = api;
    for (const part of parts.slice(0, -1)) {
      node[part] ??= {};
      node = node[part] as Record<string, unknown>;
    }
    node[parts[parts.length - 1]] = () => undefined;
  }
  return api;
}

/** The guard names that the namespace builders assert themselves. */
function builderGuardNames(): string[] {
  const dir = join(__dirname, '..', 'namespace-builders');
  const names = new Set<string>();
  for (const file of readdirSync(dir)) {
    if (!file.endsWith('.ts') || file.endsWith('.spec.ts')) continue;
    const source = readFileSync(join(dir, file), 'utf8');
    for (const match of source.matchAll(
      /desktopApprovalGuard\.assert\(\s*'([^']+)'/g,
    )) {
      names.add(match[1]);
    }
  }
  return [...names].sort();
}

describe('desktop grant API policy', () => {
  it('names each path in the form describeApi lists', () => {
    const { scope } = describeApi(apiOfPolicy());
    expect([...scope].sort()).toEqual(
      Object.keys(DESKTOP_GRANT_API_POLICY).sort(),
    );
  });

  it('names a guard that refuses during a grant for each refused path', () => {
    const guard = new DesktopApprovalGuard();
    guard.bindGrantActivity(() => true);
    for (const [path, apiClass] of Object.entries(DESKTOP_GRANT_API_POLICY)) {
      if (apiClass === 'allowed') continue;
      expect([
        path,
        Object.hasOwn(DESKTOP_GRANT_APPROVAL_METHODS, apiClass),
      ]).toEqual([path, true]);
      expect(() => guard.assert(apiClass, {})).toThrow(
        expect.objectContaining({ errorCode: 'DESKTOP_GRANT_ACTIVE' }),
      );
    }
  });

  it('refuses a path iff the MCP tool of the same effect is refused', () => {
    const mismatches: string[] = [];
    for (const [path, tool] of Object.entries(PATH_TOOLS)) {
      const toolClass = DESKTOP_GRANT_TOOL_POLICY[tool];
      const apiClass = DESKTOP_GRANT_API_POLICY[path as DesktopGrantApiPath];
      expect([tool, toolClass === undefined]).toEqual([tool, false]);
      const agrees =
        toolClass === 'allowed' ? apiClass === 'allowed' : apiClass === tool;
      if (!agrees)
        mismatches.push(`${path} -> ${apiClass}, ${tool} -> ${toolClass}`);
    }
    expect(mismatches).toEqual([]);
  });

  it('maps each refused tool name it names to a refused tool', () => {
    for (const apiClass of Object.values(DESKTOP_GRANT_API_POLICY)) {
      if (apiClass === 'allowed' || !apiClass.startsWith('ptah_')) continue;
      expect([apiClass, DESKTOP_GRANT_TOOL_POLICY[apiClass]]).toEqual([
        apiClass,
        expect.not.stringMatching(/^allowed$/),
      ]);
    }
  });

  it('agrees with the guard names that the namespace builders assert', () => {
    const used = new Set<string>(Object.values(DESKTOP_GRANT_API_POLICY));
    const names = builderGuardNames();
    expect(names.length).toBeGreaterThan(5);
    expect(names.filter((name) => !used.has(name))).toEqual([]);
  });
});

describe('assertDesktopGrantApiCall', () => {
  let active = true;
  let release: () => void;
  beforeEach(() => {
    active = true;
    release = desktopApprovalGuard.bindGrantActivity(() => active);
  });
  afterEach(() => release());

  const refused = expect.objectContaining({
    errorCode: 'DESKTOP_GRANT_ACTIVE',
  });

  it('refuses a path without a class during a grant only', () => {
    expect(() => assertDesktopGrantApiCall('extra.run', [])).toThrow(refused);
    expect(() => assertDesktopGrantApiCall('toString', [])).toThrow(refused);
    active = false;
    expect(() => assertDesktopGrantApiCall('extra.run', [])).not.toThrow();
  });

  it('passes an allowed path during a grant', () => {
    for (const path of ['files.read', 'tasks.create', 'desktop.click']) {
      expect(() => assertDesktopGrantApiCall(path, ['a'])).not.toThrow();
    }
  });

  it('refuses a refused path during a grant and passes it without one', () => {
    for (const path of ['agent.spawn', 'session.start', 'tasks.closeOut']) {
      expect(() => assertDesktopGrantApiCall(path, [{}])).toThrow(refused);
    }
    active = false;
    expect(() => assertDesktopGrantApiCall('agent.spawn', [{}])).not.toThrow();
  });

  it('keeps the action-aware passes of the guard', () => {
    expect(() =>
      assertDesktopGrantApiCall('agent.control', ['a1', 'm1', 'cancel']),
    ).not.toThrow();
    expect(() =>
      assertDesktopGrantApiCall('agent.control', ['a1', 'm1', 'retry']),
    ).toThrow(refused);
    expect(() =>
      assertDesktopGrantApiCall('agent.control', [{ action: 'cancel' }]),
    ).toThrow(refused);
    expect(() =>
      assertDesktopGrantApiCall('cron.toggle', [{ id: 'j1', enabled: false }]),
    ).not.toThrow();
    expect(() =>
      assertDesktopGrantApiCall('cron.toggle', [{ id: 'j1', enabled: true }]),
    ).toThrow(refused);
  });
});
