/**
 * Class of each `execute_code` API path while an agent holds the desktop.
 *
 * The call bridge of `execute_code` (`createBridge`) is the one host entry of
 * every `ptah.<path>(...)` call. During a grant it refuses a path without a
 * class (fail closed). A refused path names the guard name it uses: the MCP
 * tool that does the same, or the RPC method when no tool does. The bridge
 * calls `desktopApprovalGuard.assert(guardName, params)`, so the action-aware
 * passes of the guard (a cron job turned off, a message cancel) hold here
 * too. With no grant nothing is refused.
 *
 * The record is keyed by `DesktopGrantApiPath`, the dotted paths of the
 * callable members of `PtahAPI`: the compiler rejects a path without a class
 * and a key that is no path. The namespace builders keep their own asserts of
 * the same guard names (a second check), and a spec holds the two together
 * and against `DESKTOP_GRANT_TOOL_POLICY`.
 */

import {
  desktopApprovalGuard,
  type DesktopGrantRefusedToolName,
} from '@ptah-extension/vscode-core';
import type { PtahAPI } from '../types';

type AnyFunction = (...args: never[]) => unknown;

/** Dotted paths of the callable members of `T`, nested namespaces included. */
type CallablePaths<T, Prefix extends string = ''> = {
  [K in keyof T & string]-?: NonNullable<T[K]> extends AnyFunction
    ? `${Prefix}${K}`
    : NonNullable<T[K]> extends object
      ? CallablePaths<NonNullable<T[K]>, `${Prefix}${K}.`>
      : never;
}[keyof T & string];

/** Each callable path of the ptah API, as `describeApi` lists it. */
export type DesktopGrantApiPath = CallablePaths<PtahAPI>;

/**
 * Guard names of refused paths: a refused MCP tool, or an RPC method of the
 * same effect where no tool exists.
 */
export type DesktopGrantApiGuardName =
  | DesktopGrantRefusedToolName
  // Priming opens an agent session.
  | 'corpus:prime'
  // IDE code actions write files.
  | 'file:saveContent';

/** `allowed`, or the guard name of a refused path. */
export type DesktopGrantApiClass = 'allowed' | DesktopGrantApiGuardName;

/**
 * A typed literal, not an argument of `Object.freeze`: only a literal gets
 * the check for a key that is no path.
 */
const POLICY: { readonly [P in DesktopGrantApiPath]: DesktopGrantApiClass } = {
  help: 'allowed',
  // Agents: starting and messaging is refused, reads and stops are allowed.
  'agent.spawn': 'ptah_agent_spawn',
  'agent.beginSpawn': 'ptah_agent_spawn',
  'agent.executeSpawn': 'ptah_agent_spawn',
  'agent.markSpawnReplied': 'ptah_agent_spawn',
  'agent.failSpawn': 'allowed',
  'agent.message': 'ptah_agent_message',
  'agent.control': 'ptah_agent_message_control',
  'agent.ack': 'allowed',
  'agent.hasConfiguredSpawnLane': 'allowed',
  'agent.isLimitedChildCaller': 'allowed',
  'agent.limits': 'allowed',
  'agent.list': 'allowed',
  'agent.listRoles': 'allowed',
  'agent.messageStatus': 'allowed',
  'agent.read': 'allowed',
  'agent.report': 'allowed',
  'agent.resolveCallerParentId': 'allowed',
  'agent.resumeRecord': 'allowed',
  'agent.spawnLimitModel': 'allowed',
  'agent.status': 'allowed',
  'agent.stop': 'allowed',
  'agent.usage': 'allowed',
  'agent.waitFor': 'allowed',
  'agent.waitForAgents': 'allowed',
  // Child sessions: starting, sending and handoff are refused.
  'session.start': 'ptah_session_start',
  'session.send': 'ptah_session_send',
  'session.handoff': 'ptah_session_handoff',
  'session.acknowledge': 'allowed',
  'session.clearFinished': 'allowed',
  'session.close': 'allowed',
  'session.read': 'allowed',
  'session.status': 'allowed',
  'session.stop': 'allowed',
  'session.takeHeldCompletions': 'allowed',
  'sessionOrganization.linkTask': 'allowed',
  // Scheduled jobs: writes are refused (turning one off passes).
  'cron.create': 'ptah_cron_create',
  'cron.update': 'ptah_cron_update',
  'cron.toggle': 'ptah_cron_toggle',
  'cron.runNow': 'ptah_cron_run_now',
  'cron.delete': 'allowed',
  'cron.get': 'allowed',
  'cron.list': 'allowed',
  'cron.nextFire': 'allowed',
  'cron.runs': 'allowed',
  // Harness: installs and proposals are refused, searches are allowed.
  'harness.createSkill': 'ptah_harness_create_skill',
  'harness.installMcpServer': 'ptah_harness_install_mcp_server',
  'harness.proposeConfig': 'ptah_harness_propose_config',
  'harness.listInstalledMcpServers': 'allowed',
  'harness.searchMcpRegistry': 'allowed',
  'harness.searchSkills': 'allowed',
  // Git worktrees: adding and removing are refused.
  'git.worktreeAdd': 'ptah_git_worktree_add',
  'git.worktreeRemove': 'ptah_git_worktree_remove',
  'git.worktreeList': 'allowed',
  // Tasks: notes of the agent are allowed; close-out and cleanup are refused.
  'tasks.closeOut': 'ptah_task_close_out',
  'tasks.cleanupCompleted': 'ptah_task_cleanup_completed',
  'tasks.check': 'allowed',
  'tasks.closeOutStatus': 'allowed',
  'tasks.create': 'allowed',
  'tasks.get': 'allowed',
  'tasks.list': 'allowed',
  'tasks.update': 'allowed',
  // Code index: a full reindex is refused, reads are allowed.
  'code.reindex': 'ptah_code_reindex',
  'code.ensureIndexFresh': 'allowed',
  'code.grep': 'allowed',
  'code.readSymbol': 'allowed',
  'code.searchSymbols': 'allowed',
  // Corpus: priming opens an agent session; the corpus files are notes.
  'corpus.prime': 'corpus:prime',
  'corpus.build': 'allowed',
  'corpus.list': 'allowed',
  'corpus.rebuild': 'allowed',
  // IDE: code actions write files; reads and test runs are allowed.
  'ide.actions.apply': 'file:saveContent',
  'ide.actions.fixAll': 'file:saveContent',
  'ide.actions.organizeImports': 'file:saveContent',
  'ide.actions.rename': 'file:saveContent',
  'ide.actions.getAvailable': 'allowed',
  'ide.editor.getActive': 'allowed',
  'ide.editor.getDirtyFiles': 'allowed',
  'ide.editor.getOpenFiles': 'allowed',
  'ide.editor.getRecentFiles': 'allowed',
  'ide.editor.getVisibleRange': 'allowed',
  'ide.lsp.getDefinition': 'allowed',
  'ide.lsp.getDefinitionReport': 'allowed',
  'ide.lsp.getHover': 'allowed',
  'ide.lsp.getReferences': 'allowed',
  'ide.lsp.getReferencesReport': 'allowed',
  'ide.lsp.getSignatureHelp': 'allowed',
  'ide.lsp.getTypeDefinition': 'allowed',
  'ide.testing.discover': 'allowed',
  'ide.testing.getCoverage': 'allowed',
  'ide.testing.getLastResults': 'allowed',
  'ide.testing.run': 'allowed',
  // Reads of the workspace, the files and the code.
  'ast.analyze': 'allowed',
  'ast.getSupportedLanguages': 'allowed',
  'ast.parse': 'allowed',
  'ast.queryClasses': 'allowed',
  'ast.queryExports': 'allowed',
  'ast.queryFunctions': 'allowed',
  'ast.queryImports': 'allowed',
  'context.countTokens': 'allowed',
  'context.enrichFile': 'allowed',
  'context.getRecommendedBudget': 'allowed',
  'context.optimize': 'allowed',
  'dependencies.buildGraph': 'allowed',
  'dependencies.discoverSourceFiles': 'allowed',
  'dependencies.getDependencies': 'allowed',
  'dependencies.getDependents': 'allowed',
  'dependencies.getGraphBuildState': 'allowed',
  'dependencies.getGraphCoverage': 'allowed',
  'dependencies.getGraphCoverageForFile': 'allowed',
  'dependencies.getSymbolIndex': 'allowed',
  'dependencies.isBuilt': 'allowed',
  'dependencies.reserveGraphBuild': 'allowed',
  'dependencies.unsupportedGraphLanguage': 'allowed',
  'diagnostics.getAll': 'allowed',
  'diagnostics.getErrors': 'allowed',
  'diagnostics.getWarnings': 'allowed',
  'files.list': 'allowed',
  'files.read': 'allowed',
  'files.readJson': 'allowed',
  'json.validate': 'allowed',
  'knowledge.search': 'allowed',
  'project.analyzeDependencies': 'allowed',
  'project.detectMonorepo': 'allowed',
  'project.detectType': 'allowed',
  'relevance.rankFiles': 'allowed',
  'relevance.scoreFile': 'allowed',
  'search.findFiles': 'allowed',
  'search.getRelevantFiles': 'allowed',
  'skill.describe': 'allowed',
  'skill.list': 'allowed',
  'webSearch.search': 'allowed',
  'workspace.analyze': 'allowed',
  'workspace.getFrameworks': 'allowed',
  'workspace.getInfo': 'allowed',
  'workspace.getProjectType': 'allowed',
  // Notes of the agent: memory and orchestration state.
  'memory.list': 'allowed',
  'memory.purgeBySubjectPattern': 'allowed',
  'memory.search': 'allowed',
  'orchestration.getNextAction': 'allowed',
  'orchestration.getState': 'allowed',
  'orchestration.setState': 'allowed',
  // Routing: decisions and the evidence of the calling agent.
  'route.decide': 'allowed',
  'route.fallbackAllowed': 'allowed',
  'route.hasSpawnLane': 'allowed',
  'route.markPrimaryDispatched': 'allowed',
  'route.noteBypassDropped': 'allowed',
  'route.rankForSpawn': 'allowed',
  'route.readSpawnRoutingPolicy': 'allowed',
  'route.recordBypass': 'allowed',
  'route.routeOwnership': 'allowed',
  'route.sessionPhaseContext': 'allowed',
  'route.spawnContext': 'allowed',
  'route.spawnFacts': 'allowed',
  'route.verifyUserPin': 'allowed',
  // The page, the browser and the desktop of the agent.
  'dashboard.proposeSpec': 'allowed',
  'surface.getState': 'allowed',
  'surface.update': 'allowed',
  'browser.click': 'allowed',
  'browser.close': 'allowed',
  'browser.evaluate': 'allowed',
  'browser.getContent': 'allowed',
  'browser.navigate': 'allowed',
  'browser.networkRequests': 'allowed',
  'browser.recordStart': 'allowed',
  'browser.recordStop': 'allowed',
  'browser.screenshot': 'allowed',
  'browser.status': 'allowed',
  'browser.type': 'allowed',
  'desktop.captureRegion': 'allowed',
  'desktop.captureScreen': 'allowed',
  'desktop.click': 'allowed',
  'desktop.drag': 'allowed',
  'desktop.getCapabilities': 'allowed',
  'desktop.listMonitors': 'allowed',
  'desktop.movePointer': 'allowed',
  'desktop.pressKeys': 'allowed',
  'desktop.scroll': 'allowed',
  'desktop.typeText': 'allowed',
};

export const DESKTOP_GRANT_API_POLICY: Readonly<
  Record<DesktopGrantApiPath, DesktopGrantApiClass>
> = Object.freeze(POLICY);

/**
 * The params the guard checks for a refused path, where they are not the
 * first argument. `control(agentId, messageId, action)` carries its action
 * third, and only a `cancel` passes.
 */
const GUARD_PARAMS: Readonly<
  Partial<Record<DesktopGrantApiPath, (args: readonly unknown[]) => unknown>>
> = Object.freeze({
  'agent.control': (args: readonly unknown[]) => ({ action: args[2] }),
});

function isApiPath(path: string): path is DesktopGrantApiPath {
  return Object.hasOwn(DESKTOP_GRANT_API_POLICY, path);
}

/**
 * Checks one `execute_code` call before it runs. During a grant a path
 * without a class is refused, and a refused path is checked by the guard
 * with its guard name.
 *
 * @throws RpcUserError with code `DESKTOP_GRANT_ACTIVE`
 */
export function assertDesktopGrantApiCall(
  path: string,
  args: readonly unknown[],
): void {
  const known = isApiPath(path);
  desktopApprovalGuard.assertClassified(known);
  if (!known) return;
  const apiClass = DESKTOP_GRANT_API_POLICY[path];
  if (apiClass === 'allowed') return;
  const toParams = GUARD_PARAMS[path];
  desktopApprovalGuard.assert(apiClass, toParams ? toParams(args) : args[0]);
}
