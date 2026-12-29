import { injectable, inject } from 'tsyringe';
import { redactDesktopToolInput } from '@ptah-extension/shared';
import type { Logger } from '@ptah-extension/vscode-core';
import { TOKENS } from '@ptah-extension/vscode-core';
import type {
  HookCallbackMatcher,
  HookEvent,
  HookJSONOutput,
  HookInput,
} from '../types/sdk-types/claude-sdk.types';
import { isPostToolUseFailureHook } from '../types/sdk-types/claude-sdk.types';
import { SDK_TOKENS } from '../di/tokens';
import { resolveHookSessionId } from './hook-session-resolver';
import { ToolFailureCallbackRegistry } from './tool-failure-callback-registry';

const PTAH_MCP_PREFIX = 'mcp__ptah__';
const DESKTOP_TOOL_FAILURE_MESSAGE = 'Desktop control tool failed';

function isDesktopControlTool(toolName: string): boolean {
  const base = toolName.startsWith(PTAH_MCP_PREFIX)
    ? toolName.slice(PTAH_MCP_PREFIX.length)
    : toolName;
  return base.startsWith('ptah_desktop_');
}

function scrubDesktopFailureError(toolName: string, errorText: string): string {
  return isDesktopControlTool(toolName)
    ? DESKTOP_TOOL_FAILURE_MESSAGE
    : errorText;
}

@injectable()
export class ToolFailureHookHandler {
  constructor(
    @inject(TOKENS.LOGGER) private readonly logger: Logger,
    @inject(SDK_TOKENS.SDK_TOOL_FAILURE_CALLBACK_REGISTRY)
    private readonly callbackRegistry: ToolFailureCallbackRegistry,
  ) {}

  createHooks(
    sessionId: string | undefined,
    cwd: string,
  ): Partial<Record<HookEvent, HookCallbackMatcher[]>> {
    return {
      PostToolUseFailure: [
        {
          hooks: [
            async (
              input: HookInput,
              _toolUseId: string | undefined,
              _options: { signal: AbortSignal },
            ): Promise<HookJSONOutput> => {
              try {
                if (!isPostToolUseFailureHook(input)) {
                  return { continue: true };
                }
                if (this.callbackRegistry.size === 0) {
                  return { continue: true };
                }
                const resolvedSessionId = resolveHookSessionId(
                  input.session_id,
                  sessionId,
                );
                if (!resolvedSessionId) {
                  this.logger.warn(
                    '[ToolFailureHookHandler] PostToolUseFailure missing sessionId, skipping fan-out',
                    { toolName: input.tool_name },
                  );
                  return { continue: true };
                }
                this.callbackRegistry.notifyAll({
                  toolName: input.tool_name,
                  toolInput: redactDesktopToolInput(
                    input.tool_name,
                    input.tool_input,
                  ),
                  error: scrubDesktopFailureError(input.tool_name, input.error),
                  isInterrupt: input.is_interrupt ?? false,
                  sessionId: resolvedSessionId,
                  workspaceRoot: cwd,
                  timestamp: Date.now(),
                });
              } catch (error: unknown) {
                this.logger.warn(
                  '[ToolFailureHookHandler] hook fan-out threw, swallowing',
                  {
                    error:
                      error instanceof Error ? error.message : String(error),
                    sessionId,
                  },
                );
              }
              return { continue: true };
            },
          ],
        },
      ],
    };
  }
}
