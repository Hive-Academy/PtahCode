import type {
  McpCallerBinding,
  McpCallerCapability,
} from '@ptah-extension/platform-core';
import type { McpToolProfile } from '@ptah-extension/shared';
import type { MCPToolDefinition } from '../types';
import type { McpCaller } from './mcp-caller';
import {
  isCronWriteDenied,
  isDesktopControlDenied,
  isToolPermitted,
  nativeToolKind,
} from './mcp-caller-policy';
import { applyPhaseToolFilter } from './mcp-caller-phase-filter';
import { APPS_ONLY_TOOL_NAMES } from './mcp-tool-profile';

import { buildRunCheckTool } from './run-check.tool';
import { buildRunCheckWaitTool } from './run-check-wait.tool';
import {
  buildExecuteCodeTool,
  buildApprovalPromptTool,
  buildWorkspaceAnalyzeTool,
  buildSearchFilesTool,
  buildReadSymbolTool,
  buildGrepTool,
  buildInspectTool,
  buildGetDiagnosticsTool,
  buildLspReferencesTool,
  buildLspDefinitionsTool,
  buildGetDirtyFilesTool,
  buildCountTokensTool,
  buildAgentSpawnTool,
  buildAgentStatusTool,
  buildAgentReadTool,
  buildAgentMessageTool,
  buildAgentMessageStatusTool,
  buildAgentMessageControlTool,
  buildAgentMessageAckTool,
  buildAgentReportTool,
  buildAgentListTool,
  buildAgentStopTool,
  buildWebSearchTool,
  buildWorktreeListTool,
  buildWorktreeAddTool,
  buildWorktreeRemoveTool,
  buildJsonValidateTool,
  buildBrowserNavigateTool,
  buildBrowserScreenshotTool,
  buildBrowserEvaluateTool,
  buildBrowserClickTool,
  buildBrowserTypeTool,
  buildBrowserContentTool,
  buildBrowserNetworkTool,
  buildBrowserCloseTool,
  buildBrowserStatusTool,
  buildBrowserRecordStartTool,
  buildBrowserRecordStopTool,
  buildHarnessSearchSkillsTool,
  buildHarnessCreateSkillTool,
  buildHarnessSearchMcpRegistryTool,
  buildHarnessListInstalledMcpTool,
  buildHarnessInstallMcpTool,
  buildHarnessProposeConfigTool,
  buildAstAnalyzeTool,
  buildContextEnrichFileTool,
  buildGetDependentsTool,
  buildGetDependenciesTool,
  buildCodeSearchSymbolsTool,
  buildCodeReindexTool,
  buildKnowledgeSearchTool,
  buildMemorySearchTool,
  buildRelevanceRankFilesTool,
  buildProjectDetectMonorepoTool,
  buildGetSymbolIndexTool,
  buildTaskCreateTool,
  buildTaskUpdateTool,
  buildTaskGetTool,
  buildTaskListTool,
  buildTaskCheckTool,
} from './tool-description.builder';
import { buildDashboardProposeSpecTool } from './dashboard-propose-spec.tool';
import {
  buildSurfaceGetStateTool,
  buildSurfaceUpdateTool,
} from './surface-tools';
import { buildDesktopTools, isDesktopGroupEnabled } from './desktop-tools';
import {
  buildSpaceGetStateTool,
  buildSpaceNavigateTool,
  isSpaceTool,
} from './space-tools';
import { buildArtifactPublishTool } from './artifact-tools';
import { buildProjectStateUpdateTool } from './project-state-tool';
import {
  buildSessionLinkTaskTool,
  buildSessionUnlinkTaskTool,
} from './session-organization-tools';
import {
  buildSessionClearFinishedTool,
  buildSessionCloseTool,
  buildSessionHandoffTool,
  buildSessionReadTool,
  buildSessionSendTool,
  buildSessionStartTool,
  buildSessionStatusTool,
  buildSessionStopTool,
} from './session-tools';
import { lifecycleTools } from './lifecycle-tools';
import { buildRouteDecideTool } from './route-tools';
import { buildOutcomeReportTool } from './tools/outcome-report.tool';
import { buildLaneUsageTool } from './tools/lane-usage.tool';

export interface EffectiveToolListDependencies {
  readonly hasIDECapabilities?: boolean;
  readonly disabledMcpNamespaces?: readonly string[];
  readonly desktopControlEnabled?: boolean;
}

/** Ordered definitions visible to the exact caller and phase credential. */
export function composeEffectiveToolList(
  caller: McpCaller,
  profile: McpToolProfile,
  capability: McpCallerCapability,
  binding: McpCallerBinding | undefined,
  deps: EffectiveToolListDependencies,
): MCPToolDefinition[] {
  return applyPhaseToolFilter(
    buildToolSet(caller, profile, deps).filter(
      (tool) =>
        isToolPermitted(tool.name, capability) &&
        // Listed means callable: `tools/call` rejects these with the same test.
        !isCronWriteDenied(tool.name, binding) &&
        !isDesktopControlDenied(tool.name, binding) &&
        (!isSpaceTool(tool.name) ||
          (profile === 'apps' &&
            binding?.kind === 'session' &&
            binding.capability === 'privileged' &&
            Boolean(binding.sessionId))),
    ),
    binding,
  );
}

/**
 * The ordered tool list for one caller — the single composition point for
 * per-caller tool sets.
 *
 * The profile keys the per-caller set: coding drops the Apps-only tools.
 * Every caller kind receives a byte-stable list within its profile, keeping
 * the order produced by buildToolDefinitions for prompt-cache stability.
 */
function buildToolSet(
  caller: McpCaller,
  profile: McpToolProfile,
  deps: EffectiveToolListDependencies,
): MCPToolDefinition[] {
  const all = buildToolDefinitions(deps);
  return profile === 'apps'
    ? all
    : all.filter((tool) => !APPS_ONLY_TOOL_NAMES.has(tool.name));
}

/** The tool definitions this host lists, after namespace and capability gating. */
export function buildToolDefinitions(
  deps: EffectiveToolListDependencies,
): MCPToolDefinition[] {
  const disabled = new Set(deps.disabledMcpNamespaces ?? []);

  return [
    buildWorkspaceAnalyzeTool(),
    buildSearchFilesTool(),
    buildReadSymbolTool(),
    buildGrepTool(),
    buildInspectTool(),
    buildGetDiagnosticsTool(),
    buildCountTokensTool(),
    buildWebSearchTool(),
    buildExecuteCodeTool(),
    buildApprovalPromptTool(),
    // Always-on: deliberately NOT wrapped in a `disabled.has(...)` guard.
    buildTaskCreateTool(),
    buildTaskUpdateTool(),
    buildTaskGetTool(),
    buildTaskListTool(),
    buildTaskCheckTool(),
    // Always-on beside the task tools (TASK_2026_580, D12): an agent that
    // cannot rely on it would leave its session unlinked from the task.
    buildSessionLinkTaskTool(),
    // Always-on beside the link tool (TASK_2027_066): an agent must be able to
    // remove a stale link of its own or of a session it started.
    buildSessionUnlinkTaskTool(),
    // Always-on (TASK_2026_655): the budget banner's handoff action relies on
    // it, so the `agent` toggle must not remove it.
    buildSessionHandoffTool(),
    ...lifecycleTools.map((tool) => tool.definition),
    // Always-on (TASK_2026_646): staffing one request stays listed when the
    // `agent` toggle is off. Not eager — see ALWAYS_EAGER_TOOLS.
    buildRouteDecideTool(),
    // Listed on every tools/list, not eager (TASK_2026_646): markEagerTools
    // leaves it deferred, the same way as execute_code.
    buildOutcomeReportTool(),
    // Listed only under the apps profile (TASK_2026_595 / issue 2016), filtered in buildToolSet.
    buildDashboardProposeSpecTool(),
    buildSurfaceUpdateTool(),
    buildSurfaceGetStateTool(),
    buildSpaceGetStateTool(),
    buildSpaceNavigateTool(),
    buildArtifactPublishTool(),
    // Always-on: the New Project wizard writes its page through it (TASK_2026_2581).
    buildProjectStateUpdateTool(),
    ...(deps.hasIDECapabilities === true && !disabled.has('ide')
      ? [
          buildLspReferencesTool(),
          buildLspDefinitionsTool(),
          buildGetDirtyFilesTool(),
        ]
      : []),
    ...(!disabled.has('agent')
      ? [
          buildAgentSpawnTool(),
          buildAgentStatusTool(),
          buildAgentReadTool(),
          buildAgentMessageTool(),
          buildAgentMessageStatusTool(),
          buildAgentMessageControlTool(),
          buildAgentMessageAckTool(),
          buildAgentReportTool(),
          buildAgentStopTool(),
          buildAgentListTool(),
          buildLaneUsageTool(),
          // Child chat sessions (TASK_2026_584): the same group, so the one
          // `agent` toggle governs every way to start delegated work.
          buildSessionStartTool(),
          buildSessionSendTool(),
          buildSessionStatusTool(),
          buildSessionReadTool(),
          buildSessionStopTool(),
          buildSessionCloseTool(),
          buildSessionClearFinishedTool(),
          // Nx checks (TASK_2026_597, D13): ptah_run_check blocks until the
          // check ends, and ptah_run_check_wait collects a longer HTTP run.
          // Both are orchestration steps, so the `agent` toggle governs them.
          buildRunCheckTool({ transport: 'http' }),
          buildRunCheckWaitTool(),
        ]
      : []),
    ...(!disabled.has('git')
      ? [
          buildWorktreeListTool(),
          buildWorktreeAddTool(),
          buildWorktreeRemoveTool(),
        ]
      : []),
    ...(!disabled.has('json') ? [buildJsonValidateTool()] : []),
    ...(!disabled.has('browser')
      ? [
          buildBrowserNavigateTool(),
          buildBrowserScreenshotTool(),
          buildBrowserEvaluateTool(),
          buildBrowserClickTool(),
          buildBrowserTypeTool(),
          buildBrowserContentTool(),
          buildBrowserNetworkTool(),
          buildBrowserCloseTool(),
          buildBrowserStatusTool(),
          buildBrowserRecordStartTool(),
          buildBrowserRecordStopTool(),
        ]
      : []),
    ...(isDesktopGroupEnabled(deps) ? buildDesktopTools() : []),
    ...(!disabled.has('harness')
      ? [
          buildHarnessSearchSkillsTool(),
          buildHarnessCreateSkillTool(),
          buildHarnessSearchMcpRegistryTool(),
          buildHarnessListInstalledMcpTool(),
          buildHarnessInstallMcpTool(),
          buildHarnessProposeConfigTool(),
        ]
      : []),
    ...(!disabled.has('code')
      ? [
          buildAstAnalyzeTool(),
          buildContextEnrichFileTool(),
          buildGetDependentsTool(),
          buildGetDependenciesTool(),
          buildGetSymbolIndexTool(),
          buildCodeSearchSymbolsTool(),
          buildCodeReindexTool(),
          buildMemorySearchTool(),
          buildRelevanceRankFilesTool(),
          buildProjectDetectMonorepoTool(),
        ]
      : []),
    // Its own namespace, not part of `code`: a user who turns the code tools
    // off has said nothing about the documents they prepared themselves.
    ...(!disabled.has('knowledge') ? [buildKnowledgeSearchTool()] : []),
  ];
}

export function nativeEffectiveTools(
  caller: McpCaller,
  profile: McpToolProfile,
  binding: McpCallerBinding,
  deps: EffectiveToolListDependencies,
  skills: readonly string[],
) {
  const tools = composeEffectiveToolList(
    caller,
    profile,
    binding.capability,
    binding,
    deps,
  ).filter((tool) => nativeToolKind(tool.name) !== undefined);
  if (skills.length && !deps.disabledMcpNamespaces?.includes('skill')) {
    tools.push(
      ...applyPhaseToolFilter(
        [
          {
            name: 'ptah_skill_read',
            description: 'Read one enabled skill by name.',
            inputSchema: {
              type: 'object' as const,
              properties: { name: { type: 'string', enum: [...skills] } },
              required: ['name'],
              additionalProperties: false,
            },
          },
        ],
        binding,
      ),
    );
  }
  return tools.map(nativeToolDefinition);
}

// Keep listing, argument validation and worker declarations in sync.
export function nativeToolDefinition(
  tool: MCPToolDefinition,
): MCPToolDefinition {
  if (nativeToolKind(tool.name) === 'session') {
    const start = tool.name === 'ptah_session_start';
    const send = tool.name === 'ptah_session_send';
    const allowed = start
      ? ['task', 'branch', 'model']
      : send
        ? ['sessionId', 'message']
        : ['sessionId'];
    const properties = Object.fromEntries(
      Object.entries(tool.inputSchema.properties ?? {}).filter(([key]) =>
        allowed.includes(key),
      ),
    );
    if (send) properties['mode'] = { type: 'string', enum: ['if-idle'] };
    return {
      ...tool,
      description: start
        ? 'Start a child chat in a new worktree.'
        : send
          ? 'Send a message only when the child is idle.'
          : tool.name === 'ptah_session_stop'
            ? 'Stop a child of this chat.'
            : 'Close a child of this chat.',
      inputSchema: {
        type: 'object',
        properties,
        required: allowed.slice(0, 2),
        additionalProperties: false,
      },
    };
  }
  // A retry would dispatch another instruction without a fresh lane card.
  if (tool.name === 'ptah_agent_message_control') {
    return {
      ...tool,
      description: 'Cancel a pending lane message sent by this chat.',
      inputSchema: {
        type: 'object',
        properties: {
          agentId: { type: 'string', minLength: 1 },
          messageId: { type: 'string', minLength: 1 },
          action: { type: 'string', enum: ['cancel'] },
        },
        required: ['agentId', 'messageId', 'action'],
        additionalProperties: false,
      },
    };
  }
  if (
    tool.name === 'ptah_agent_message_status' ||
    tool.name === 'ptah_agent_message'
  ) {
    return {
      ...tool,
      inputSchema: {
        ...tool.inputSchema,
        properties: Object.fromEntries(
          Object.entries(tool.inputSchema.properties ?? {}).filter(
            // Pi messages have no envelope that could match a repeated key.
            ([key]) => key !== 'delivery' && key !== 'idempotencyKey',
          ),
        ),
        additionalProperties: false,
      },
      description:
        (tool.name === 'ptah_agent_message'
          ? 'Send a lane message'
          : 'Check lane message delivery') +
        ' (Pi can cancel pending messages but cannot retry or acknowledge messages).',
    };
  }
  if (tool.name !== 'ptah_agent_spawn') return tool;
  const allowed = new Set([
    'task',
    'cli',
    'ptahCliId',
    'workingDirectory',
    'permission',
    'network',
    'timeout',
    'files',
    'taskFolder',
    'deliverables',
    'model',
    'modelTier',
    'resume_session_id',
    'role',
    'effort',
    'idempotencyKey',
  ]);
  const properties = Object.fromEntries(
    Object.entries(tool.inputSchema.properties).filter(([key]) =>
      allowed.has(key),
    ),
  );
  const cli = properties['cli'] as { enum: string[] };
  properties['cli'] = {
    type: 'string',
    enum: cli.enum.filter((value) => value !== 'ptah-cli'),
    description: 'Installed CLI from ptah_agent_list.',
  };
  properties['permission'] = {
    type: 'string',
    enum: ['plan', 'ask', 'auto-edit', 'yolo'],
    description: 'Plan is read-only and cannot have deliverables.',
  };
  return {
    ...tool,
    description:
      'Provide task, cli or ptahCliId, permission and network for a new lane, or task and resume_session_id to resume an owned lane.',
    inputSchema: {
      type: 'object',
      properties,
      required: ['task'],
      additionalProperties: false,
    },
  };
}
