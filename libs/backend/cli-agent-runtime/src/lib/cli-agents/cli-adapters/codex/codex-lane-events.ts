import {
  presentCodexTool,
  presentCodexToolResult,
  type CodexReportedUsage,
  type CodexRuntimeEvent,
} from '@ptah-extension/codex-runtime';
import {
  completedTurnTelemetry,
  isDesktopSecretTool,
  redactDesktopToolInput,
  turnIdentity,
  type CliOutputSegment,
} from '@ptah-extension/shared';

export type CodexLaneTurnIdentity = Pick<
  CodexRuntimeEvent,
  'contextId' | 'processGeneration' | 'threadId' | 'turnId'
>;
export interface CodexLaneEventOutput {
  readonly segments: readonly CliOutputSegment[];
  /** Settle the lane immediately on this result; process exit is not required. */
  readonly terminal?: 'completed' | 'interrupted' | 'failed';
  readonly awaitingUsage?: boolean;
}

/** One mapper per turn. The owner discards it on terminal or abort. */
export class CodexLaneEvents {
  private terminal = false;
  private sequence = -1;
  private readonly text = new Map<string, string>();
  private readonly reasoning = new Map<string, string>();
  /** toolId -> raw Codex tool name and the name its tool-call row showed. */
  private readonly tools = new Map<
    string,
    { readonly raw: string; readonly presented: string }
  >();
  private usage?: CodexReportedUsage;
  private usageModelId?: string;
  private pendingTerminal = false;
  private sawError = false;

  constructor(private readonly identity: CodexLaneTurnIdentity) {}

  finishPendingUsage(): CliOutputSegment | undefined {
    if (!this.pendingTerminal) return undefined;
    this.pendingTerminal = false;
    this.terminal = true;
    return this.unavailableTelemetry();
  }

  private unavailableTelemetry(
    usage?: CodexReportedUsage,
    modelId?: string,
  ): CliOutputSegment {
    return {
      type: 'info',
      content: 'Codex turn telemetry unavailable.',
      turnTelemetry: completedTurnTelemetry({
        ...turnIdentity({
          provider: 'codex',
          turnId: this.identity.turnId,
          modelId: modelId ?? this.usageModelId,
          source: 'stream',
        }),
        ...(usage ? { usage: laneUsage(usage) } : {}),
      }),
    };
  }

  map(event: CodexRuntimeEvent): CodexLaneEventOutput {
    if (
      (this.terminal && !this.pendingTerminal) ||
      event.sequence <= this.sequence ||
      event.contextId !== this.identity.contextId ||
      event.processGeneration !== this.identity.processGeneration ||
      event.threadId !== this.identity.threadId ||
      event.turnId !== this.identity.turnId
    ) {
      return { segments: [] };
    }
    this.sequence = event.sequence;
    if (this.pendingTerminal) {
      if (event.type !== 'usage') return { segments: [] };
      this.pendingTerminal = false;
      this.terminal = true;
      if (
        event.usage.inputTokens === undefined ||
        event.usage.outputTokens === undefined ||
        !Number.isSafeInteger(event.usage.inputTokens) ||
        !Number.isSafeInteger(event.usage.outputTokens) ||
        event.usage.inputTokens < 0 ||
        event.usage.outputTokens < 0
      )
        return {
          segments: [
            this.unavailableTelemetry(event.usage, event.evidence?.modelId),
          ],
          terminal: 'completed',
        };
      const modelId = event.evidence?.modelId ?? this.usageModelId;
      return {
        segments: [
          {
            type: 'info',
            content: 'Codex turn usage.',
            usageScope: 'turn',
            usage: laneUsage(event.usage, modelId),
            turnTelemetry: completedTurnTelemetry({
              ...turnIdentity({
                provider: 'codex',
                turnId: this.identity.turnId,
                modelId,
                source: 'stream',
              }),
              usage: laneUsage(event.usage),
            }),
          },
        ],
        terminal: 'completed',
      };
    }
    switch (event.type) {
      case 'textDelta':
        return this.content(
          this.text,
          event.itemId,
          event.delta,
          false,
          'text',
        );
      case 'textFinal':
      case 'userInputAsync':
        return this.content(this.text, event.itemId, event.text, true, 'text');
      case 'reasoning':
        return this.content(
          this.reasoning,
          event.itemId,
          event.text,
          event.phase === 'final',
          'thinking',
        );
      case 'toolStarted': {
        const safeRawInput = redactDesktopToolInput(
          event.toolName,
          event.input,
        );
        const inputForPresentation =
          safeRawInput !== null &&
          typeof safeRawInput === 'object' &&
          !Array.isArray(safeRawInput)
            ? { ...(safeRawInput as Record<string, unknown>) }
            : undefined;
        const presented = presentCodexTool(
          event.toolName,
          inputForPresentation,
        );
        const safePresentedInput =
          presented.toolInput === undefined
            ? undefined
            : redactDesktopToolInput(
                presented.toolName,
                redactDesktopToolInput(event.toolName, presented.toolInput),
              );
        const safeToolArgsInput = redactDesktopToolInput(
          presented.toolName,
          safeRawInput,
        );
        // The result row must carry the presented name from the call row;
        // completions do not carry the original file-change input.
        this.tools.set(event.toolId, {
          raw: event.toolName,
          presented: presented.toolName,
        });
        return {
          segments: [
            {
              type: 'tool-call',
              content: presented.toolName,
              toolName: presented.toolName,
              toolCallId: event.toolId,
              // The raw native input (e.g. the wrapped command); the renderer
              // uses toolArgs only when toolInput is absent.
              toolArgs: JSON.stringify(safeToolArgsInput),
              ...(safePresentedInput === undefined
                ? {}
                : { toolInput: safePresentedInput }),
            },
          ],
        };
      }
      case 'toolCompleted': {
        const tool = this.tools.get(event.toolId);
        this.tools.delete(event.toolId);
        const result = presentCodexToolResult({
          toolName: tool?.raw,
          status: event.status,
          output: event.output,
          exitCode: event.exitCode,
          errorText: event.errorText,
        });
        const presentedName = tool?.presented;
        const isSecretDesktop =
          isDesktopSecretTool(tool?.raw) || isDesktopSecretTool(presentedName);
        const content = isSecretDesktop
          ? event.status === 'failed'
            ? 'Tool call failed'
            : ''
          : result.output == null
            ? event.status === 'failed'
              ? 'Tool call failed'
              : ''
            : typeof result.output === 'string'
              ? result.output
              : JSON.stringify(result.output);
        return {
          segments: [
            {
              type:
                event.status === 'cancelled'
                  ? 'tool-result'
                  : result.isError
                    ? 'tool-result-error'
                    : 'tool-result',
              content,
              toolCallId: event.toolId,
              ...(presentedName === undefined
                ? {}
                : { toolName: presentedName }),
            },
          ],
        };
      }
      case 'file':
        return {
          segments: [
            {
              type: 'file-change',
              content: event.path,
              toolCallId: event.itemId,
              changeKind: {
                add: 'added',
                update: 'modified',
                delete: 'deleted',
              }[event.operation],
            },
          ],
        };
      case 'image':
        return {
          segments: [
            {
              type: 'info',
              content:
                'Codex produced an image (lane output does not render images).',
            },
          ],
        };
      case 'compaction':
        return {
          segments: [
            { type: 'info', content: `Codex compaction ${event.phase}.` },
          ],
        };
      case 'approvalRequested':
        return {
          segments: [
            { type: 'info', content: 'Codex is waiting for approval.' },
          ],
        };
      case 'approvalSettled':
        return {
          segments: [
            { type: 'info', content: `Codex approval: ${event.decision}.` },
          ],
        };
      case 'usage':
        // Core reports turn-scoped snapshots (E25). Each valid snapshot goes out
        // as `cumulative`, so the host turns it into an increment; the terminal
        // total is the `turn` correction (B4).
        this.usage = event.usage;
        this.usageModelId = event.evidence?.modelId ?? this.usageModelId;
        return validUsage(event.usage)
          ? {
              segments: [
                {
                  type: 'info',
                  content: 'Codex usage update.',
                  usageScope: 'cumulative',
                  usage: laneUsage(event.usage),
                },
              ],
            }
          : { segments: [] };
      case 'error':
        // The terminal can supply a more specific quota error for this turn.
        this.sawError = true;
        return { segments: [] };
      case 'subagentActivity':
      case 'steeredUserMessage':
        // These events supply structure to the chat transcript.
        return { segments: [] };
      case 'terminal': {
        this.terminal = true;
        const usage = event.usage ?? this.usage;
        const modelId = event.evidence?.modelId ?? this.usageModelId;
        const segments: CliOutputSegment[] =
          this.sawError || event.error || event.status === 'failed'
            ? this.error(event.error?.limitReached)
            : [];
        if (
          event.status === 'completed' &&
          (usage === undefined ||
            usage.inputTokens === undefined ||
            usage.outputTokens === undefined ||
            !Number.isSafeInteger(usage.inputTokens) ||
            !Number.isSafeInteger(usage.outputTokens) ||
            usage.inputTokens < 0 ||
            usage.outputTokens < 0)
        ) {
          this.usageModelId = modelId;
          this.pendingTerminal = true;
          return { segments, awaitingUsage: true };
        }
        const telemetry = completedTurnTelemetry({
          ...turnIdentity({
            provider: 'codex',
            turnId: this.identity.turnId,
            modelId,
            source: 'stream',
          }),
          usage: usage ? laneUsage(usage) : undefined,
        });
        if (
          usage !== undefined &&
          Number.isSafeInteger(usage.inputTokens) &&
          Number.isSafeInteger(usage.outputTokens) &&
          usage.inputTokens !== undefined &&
          usage.outputTokens !== undefined &&
          usage.inputTokens >= 0 &&
          usage.outputTokens >= 0
        )
          segments.push({
            type: 'info',
            content: 'Codex turn usage.',
            usageScope: 'turn',
            usage: laneUsage(usage, modelId),
            turnTelemetry: telemetry,
          });
        this.text.clear();
        this.reasoning.clear();
        this.tools.clear();
        this.usage = undefined;
        this.usageModelId = undefined;
        return { segments, terminal: event.status };
      }
    }
  }

  private error(limitReached?: {
    readonly reachedType: string;
    readonly resetsAt?: number;
  }): CliOutputSegment[] {
    // No vendor payload, error code, credentials or subprocess output crosses here.
    if (limitReached) {
      // Worded for the shared lane-limit classifier (`/usage limit/`, `try again at`),
      // so the lane's limit hit reaches the plan-limit ledger. The clock-only retry
      // hint is given only within 24 h; a later reset would land on the wrong day.
      const ms = limitReached.resetsAt;
      const now = Date.now();
      const soon =
        ms !== undefined &&
        Math.floor(ms / 60_000) > Math.floor(now / 60_000) &&
        ms - now < 86_400_000;
      const retry = soon
        ? ` Try again at ${new Date(ms).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' })}.`
        : '';
      return [{ type: 'error', content: `Codex usage limit reached.${retry}` }];
    }
    return [{ type: 'error', content: 'Codex reported a runtime error.' }];
  }

  private content(
    store: Map<string, string>,
    id: string,
    value: string,
    final: boolean,
    type: 'text' | 'thinking',
  ): CodexLaneEventOutput {
    const previous = store.get(id) ?? '';
    const content =
      final && value.startsWith(previous)
        ? value.slice(previous.length)
        : value;
    store.set(id, final ? value : previous + value);
    return {
      segments: content === '' ? [] : [{ type, content, messageId: id }],
    };
  }
}

/** Both counters present, safe and non-negative: the same test the turn total uses. */
function validUsage(usage: CodexReportedUsage): boolean {
  return (
    usage.inputTokens !== undefined &&
    usage.outputTokens !== undefined &&
    Number.isSafeInteger(usage.inputTokens) &&
    Number.isSafeInteger(usage.outputTokens) &&
    usage.inputTokens >= 0 &&
    usage.outputTokens >= 0
  );
}

function laneUsage(
  usage: CodexReportedUsage,
  modelId?: string,
): NonNullable<CliOutputSegment['usage']> {
  return {
    ...(modelId ? { model: modelId } : {}),
    ...(usage.inputTokens === undefined
      ? {}
      : { inputTokens: usage.inputTokens }),
    ...(usage.outputTokens === undefined
      ? {}
      : { outputTokens: usage.outputTokens }),
    ...(usage.cachedInputTokens === undefined
      ? {}
      : { cacheReadTokens: usage.cachedInputTokens }),
    ...(usage.cacheWriteInputTokens === undefined
      ? {}
      : { cacheWriteTokens: usage.cacheWriteInputTokens }),
    ...(usage.totalTokens === undefined
      ? {}
      : { totalTokens: usage.totalTokens }),
    ...(usage.costUsd === undefined ? {} : { costUsd: usage.costUsd }),
  };
}
