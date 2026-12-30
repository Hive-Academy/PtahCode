/**
 * Permission Prompt Service
 *
 * Manages permission requests for MCP approval_prompt tool integration.
 * Responsibilities:
 * - Create and track pending permission requests
 * - Apply "Always Allow" rules for automatic approval
 * - Settle unanswered requests at a finite deadline
 * - Persist permission rules to workspace state
 *
 * Permission requests expire even if the renderer disappears.
 */

import { injectable, inject } from 'tsyringe';
import { minimatch } from 'minimatch';
import type { Logger } from '@ptah-extension/vscode-core';
import { TOKENS } from '@ptah-extension/vscode-core';
import { PLATFORM_TOKENS } from '@ptah-extension/platform-core';
import type { IStateStorage } from '@ptah-extension/platform-core';
import {
  PERMISSION_ID_REFERENCE,
  isBashToolInput,
  isEditToolInput,
  isGlobToolInput,
  isGrepToolInput,
  isReadToolInput,
  isWriteToolInput,
  isDesktopControlToolName,
  redactDesktopToolInput,
} from '@ptah-extension/shared';
import type {
  PermissionRequest,
  PermissionResponse,
  PermissionRule,
} from '@ptah-extension/shared';
import type { ApprovalPromptParams } from '../code-execution/types';

/**
 * Storage key for permission rules in workspace state
 */
const RULES_STORAGE_KEY = 'ptah.permission.rules';
export const MCP_PERMISSION_TIMEOUT_MS = 60_000;
export const MCP_PERMISSION_TIMED_OUT_REASON = 'Permission request timed out';

/**
 * Pending request state with Promise resolver
 */
interface PendingRequest {
  /** Promise resolver for the request */
  resolve: (response: PermissionResponse) => void;

  /** Original request data for rule creation */
  request: PermissionRequest;
  timer: ReturnType<typeof setTimeout>;
}

@injectable()
export class PermissionPromptService {
  /**
   * Map of pending permission requests by request ID
   * Each request has a Promise resolver for the pending response
   */
  private readonly pendingRequests = new Map<string, PendingRequest>();

  constructor(
    @inject(TOKENS.LOGGER) private readonly logger: Logger,
    @inject(PLATFORM_TOKENS.WORKSPACE_STATE_STORAGE)
    private readonly workspaceState: IStateStorage,
    @inject(PERMISSION_ID_REFERENCE, { isOptional: true })
    private readonly referenceId?: (id: string) => string,
  ) {}

  /**
   * Check if a tool execution is pre-authorized by permission rules
   *
   * @param toolName - Name of the tool (e.g., "Bash", "Write", "Read")
   * @param toolInput - Tool input parameters
   * @returns 'allow' if pre-authorized, 'deny' if blocked, 'ask' if no matching rule
   */
  checkRules(
    toolName: string,
    toolInput: Record<string, unknown>,
  ): 'allow' | 'deny' | 'ask' {
    const rules = this.getRules();
    if (isDesktopControlToolName(toolName)) {
      for (const rule of rules) {
        if (rule.toolName !== toolName || rule.action !== 'deny') {
          continue;
        }
        if (minimatch(`${toolName}:`, rule.pattern)) {
          this.logger.debug('Permission deny rule matched for desktop tool', {
            toolName,
            action: rule.action,
          });
          return 'deny';
        }
      }
      return 'ask';
    }
    const matchString = `${toolName}:${JSON.stringify(toolInput)}`;

    for (const rule of rules) {
      if (rule.toolName !== toolName) {
        continue;
      }
      if (minimatch(matchString, rule.pattern)) {
        this.logger.debug('Permission rule matched', {
          toolName,
          pattern: rule.pattern,
          action: rule.action,
        });
        return rule.action;
      }
    }
    return 'ask';
  }

  /**
   * Create a new permission request
   *
   * @param params - Approval prompt parameters from Claude CLI
   * @param timeoutMs - Time that the person has for an answer
   * @returns Permission request with unique ID and finite deadline
   */
  createRequest(
    params: ApprovalPromptParams,
    ownerId?: string,
    timeoutMs = MCP_PERMISSION_TIMEOUT_MS,
  ): PermissionRequest {
    const requestId = crypto.randomUUID();
    const timestamp = Date.now();
    const redactedInput = redactDesktopToolInput(
      params.tool_name,
      params.input as Record<string, unknown>,
    );
    const description = this.buildDescription(params.tool_name, redactedInput);

    const request: PermissionRequest = {
      id: requestId,
      toolName: params.tool_name,
      toolInput: redactedInput,
      toolUseId: params.tool_use_id,
      timestamp,
      description,
      timeoutAt: timestamp + timeoutMs,
      ...(isDesktopControlToolName(params.tool_name)
        ? { canAlwaysAllow: false }
        : {}),
      ...(ownerId ? { sessionId: ownerId, tabId: ownerId } : {}),
    };

    this.logger.info('Permission request created', {
      id: requestId,
      toolName:
        typeof params?.tool_name === 'string' ? params.tool_name : 'unknown',
    });

    return request;
  }

  /**
   * Store a pending request resolver for later resolution
   *
   * Called by MCP server after creating request and sending to webview.
   * The resolver will be invoked when the user responds or cleanup resolves it.
   * Denies the request when its deadline passes.
   *
   * @param id - Request ID
   * @param resolve - Promise resolver function
   * @param request - Original request data for rule creation
   */
  setPendingResolver(
    id: string,
    resolve: (response: PermissionResponse) => void,
    request: PermissionRequest,
  ): void {
    const timer = setTimeout(
      () => {
        this.resolveRequest({
          id,
          decision: 'deny',
          reason: MCP_PERMISSION_TIMED_OUT_REASON,
        });
      },
      Math.max(
        0,
        (request.timeoutAt || Date.now() + MCP_PERMISSION_TIMEOUT_MS) -
          Date.now(),
      ),
    );
    timer.unref?.();
    this.pendingRequests.set(id, { resolve, request, timer });
    this.logger.debug('Pending resolver stored', { id });
  }

  /**
   * Remove a pending resolver without resolving it.
   *
   * Used for cleanup when a request times out or is cancelled
   * before the user responds. Prevents stale entries from
   * accumulating in the pending map.
   *
   * @param id - Request ID to remove
   * @returns true if the entry was found and removed, false if not found
   */
  removePendingResolver(id: string): boolean {
    const pending = this.pendingRequests.get(id);
    if (pending) {
      clearTimeout(pending.timer);
      this.pendingRequests.delete(id);
      this.logger.debug('Pending resolver removed (cleanup)', { id });
    }
    return pending !== undefined;
  }

  /**
   * Resolve a pending permission request with user response
   *
   * Called when the webview sends back the user's decision.
   * Removes from pending map and resolves the Promise.
   *
   * @param response - User's permission decision
   * @returns true if request was found and resolved, false if not found
   */
  resolveRequest(response: PermissionResponse): boolean {
    const logId = this.referenceId?.(response.id) ?? response.id;
    const pending = this.pendingRequests.get(response.id);

    if (!pending) {
      this.logger.warn('No pending request found for response', {
        id: logId,
      });
      return false;
    }
    this.pendingRequests.delete(response.id);
    clearTimeout(pending.timer);
    // A request that forbids it (or targets a desktop control tool) is approved
    // once and stores no rule.
    if (
      response.decision === 'always_allow' &&
      pending.request.canAlwaysAllow !== false &&
      !isDesktopControlToolName(pending.request.toolName)
    ) {
      this.createRuleFromRequest(pending.request);
      this.logger.info('Permission rule saved', {
        id: logId,
        toolName: pending.request.toolName,
      });
    }
    pending.resolve(response);

    this.logger.info('Permission request resolved', {
      id: logId,
    });

    return true;
  }

  /**
   * Add a new permission rule for automatic approval
   *
   * @param rule - Rule data (without id and createdAt)
   * @returns Complete rule with generated id and timestamp
   */
  addRule(rule: Omit<PermissionRule, 'id' | 'createdAt'>): PermissionRule {
    const completeRule: PermissionRule = {
      ...rule,
      id: crypto.randomUUID(),
      createdAt: Date.now(),
    };
    const rules = this.getRules();
    rules.push(completeRule);
    this.saveRules(rules);

    this.logger.info('Permission rule added', {
      id: completeRule.id,
      pattern: completeRule.pattern,
      toolName: completeRule.toolName,
    });

    return completeRule;
  }

  /**
   * Get all permission rules from workspace state
   *
   * @returns Array of permission rules (empty array if none exist)
   */
  getRules(): PermissionRule[] {
    return this.workspaceState.get<PermissionRule[]>(RULES_STORAGE_KEY) ?? [];
  }

  /**
   * Delete a permission rule by ID
   *
   * @param ruleId - Rule ID to delete
   * @returns true if rule was found and deleted, false otherwise
   */
  deleteRule(ruleId: string): boolean {
    const rules = this.getRules();
    const filteredRules = rules.filter((r) => r.id !== ruleId);

    if (filteredRules.length === rules.length) {
      this.logger.warn('Rule not found for deletion', { ruleId });
      return false;
    }

    this.saveRules(filteredRules);

    this.logger.info('Permission rule deleted', { ruleId });
    return true;
  }

  /**
   * Clear all permission rules
   */
  clearRules(): void {
    this.saveRules([]);
    this.logger.info('All permission rules cleared');
  }

  /**
   * Save permission rules to workspace state
   *
   * @param rules - Rules array to persist
   */
  private saveRules(rules: PermissionRule[]): void {
    this.workspaceState.update(RULES_STORAGE_KEY, rules);
  }

  /**
   * Create a permission rule from a request (for "Always Allow")
   *
   * Generates a pattern that matches the exact tool and input structure.
   *
   * @param request - Original permission request
   */
  private createRuleFromRequest(request: PermissionRequest): void {
    const pattern = `${request.toolName}:*`;

    this.addRule({
      pattern,
      toolName: request.toolName,
      action: 'allow',
      description: `Auto-generated from request at ${new Date(
        request.timestamp,
      ).toISOString()}`,
    });
  }

  /**
   * Build human-readable description from tool name and input
   *
   * @param toolName - Tool name
   * @param toolInput - Tool input parameters
   * @returns Human-readable description
   */
  private buildDescription(
    toolName: string,
    toolInput: Record<string, unknown>,
  ): string {
    switch (toolName) {
      case 'Bash': {
        if (isBashToolInput(toolInput)) {
          return `Execute bash command: ${toolInput.command}`;
        }
        return `Execute bash command: unknown`;
      }
      case 'Write': {
        if (isWriteToolInput(toolInput)) {
          return `Write file: ${toolInput.file_path}`;
        }
        return `Write file: unknown`;
      }
      case 'Read': {
        if (isReadToolInput(toolInput)) {
          return `Read file: ${toolInput.file_path}`;
        }
        return `Read file: unknown`;
      }
      case 'Edit': {
        if (isEditToolInput(toolInput)) {
          return `Edit file: ${toolInput.file_path}`;
        }
        return `Edit file: unknown`;
      }
      case 'Glob': {
        if (isGlobToolInput(toolInput)) {
          return `Search files: ${toolInput.pattern}`;
        }
        return `Search files: unknown`;
      }
      case 'Grep': {
        if (isGrepToolInput(toolInput)) {
          return `Search content: ${toolInput.pattern}`;
        }
        return `Search content: unknown`;
      }
      default:
        return `Execute ${toolName} with ${
          Object.keys(toolInput).length
        } parameters`;
    }
  }
}
