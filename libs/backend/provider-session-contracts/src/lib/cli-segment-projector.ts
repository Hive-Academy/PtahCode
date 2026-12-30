/**
 * projectToCliSegments — a provider-session event as the lane `onSegment`
 * stream sees it. The shapes are the ones the ACP lane emitted before the
 * runtime was extracted (`acp-session-update-mapper.ts`), so a lane renders
 * the same rows whichever runtime produced them.
 *
 * Events with no lane row (`userText`, approvals, mode and config changes,
 * `terminal`) project to `[]`. `diagnostic` (stderr) also projects to `[]`:
 * the lane classifies stderr itself (`classifyCliStderr`).
 */
import type { CliOutputSegment } from '@ptah-extension/shared';
import {
  completedTurnTelemetry,
  isDesktopSecretTool,
  redactDesktopToolInput,
  turnIdentity,
} from '@ptah-extension/shared';
import type { ProviderSessionEventBody } from './provider-session-events';

function safeStringify(value: unknown): string {
  if (typeof value === 'string') return value;
  try {
    return JSON.stringify(value) ?? '';
  } catch {
    return String(value);
  }
}

/** Never throws; an event type without a lane row maps to `[]`. */
export function projectToCliSegments(
  event: ProviderSessionEventBody,
): CliOutputSegment[] {
  switch (event.type) {
    case 'textDelta':
      return [{ type: 'text', content: event.delta }];
    case 'reasoning':
      return [{ type: 'thinking', content: event.text }];
    case 'toolStarted': {
      const desktopCanonicalName = isDesktopSecretTool(
        event.presentation?.toolName,
      )
        ? event.presentation!.toolName
        : isDesktopSecretTool(event.toolName)
          ? event.toolName
          : undefined;
      if (desktopCanonicalName) {
        const rawToRedact = event.presentation?.input ?? event.input;
        const safeInput = redactDesktopToolInput(
          desktopCanonicalName,
          rawToRedact ?? {},
        );
        return [
          {
            type: 'tool-call',
            content: '',
            toolCallId: event.toolId,
            // A label of another tool names the operation; the input stays masked.
            toolName: event.presentation?.toolName ?? desktopCanonicalName,
            toolArgs: safeStringify(safeInput),
            toolInput: safeInput as Record<string, unknown>,
          },
        ];
      }
      const safeInput = redactDesktopToolInput(
        event.toolName,
        event.input as Record<string, unknown> | undefined,
      );
      return [
        {
          type: 'tool-call',
          content: '',
          toolCallId: event.toolId,
          toolName: event.toolName,
          toolArgs:
            safeInput === undefined ? undefined : safeStringify(safeInput),
          toolInput: safeInput,
        },
      ];
    }
    case 'toolCompleted': {
      const isCommand =
        event.status === 'completed' && event.kind === 'execute';
      const isSecretDesktop = isDesktopSecretTool(event.toolName);
      const content = isSecretDesktop
        ? event.status === 'cancelled'
          ? 'Tool cancelled.'
          : event.status === 'failed'
            ? 'Desktop control tool failed.'
            : ''
        : event.output;
      return [
        {
          type: isCommand
            ? 'command'
            : event.status === 'completed'
              ? 'tool-result'
              : 'tool-result-error',
          content,
          toolCallId: event.toolId,
          toolName: isCommand ? (event.toolName ?? 'command') : event.toolName,
          exitCode: isCommand ? event.exitCode : undefined,
        },
      ];
    }
    case 'fileChange':
      return [
        {
          type: 'file-change',
          content: event.path,
          changeKind: event.changeKind,
        },
      ];
    case 'plan':
      return [
        {
          type: 'info',
          content: event.entries
            .map((entry) => `[${entry.status}] ${entry.content}`)
            .join('\n'),
        },
      ];
    case 'usage': {
      const { provider, usage } = event;
      return [
        {
          type: 'info',
          content: usage
            ? `${provider} turn usage.`
            : `${provider} turn telemetry unavailable.`,
          ...(usage
            ? {
                usage: {
                  ...usage,
                  model: usage.model ?? `${provider}/unknown`,
                },
              }
            : {}),
          turnTelemetry: completedTurnTelemetry({
            ...turnIdentity({
              provider,
              turnId: event.turnId,
              modelId: usage?.model,
              source: 'sdk',
            }),
            usage,
          }),
        },
      ];
    }
    case 'usageProgress':
      // One model call: a `message`-scope increment for the card. No turn
      // telemetry, because the turn has not completed; the turn's `usage`
      // follows as the `turn` correction (Codex precedent, E25).
      return [
        {
          type: 'info',
          content: `${event.provider} usage update.`,
          usageScope: 'message',
          usage: {
            ...event.usage,
            model: event.usage.model ?? `${event.provider}/unknown`,
          },
        },
      ];
    case 'info':
      return [{ type: 'info', content: event.message }];
    case 'error':
      return [{ type: 'error', content: event.error.message }];
    case 'steerInjected':
    case 'userText':
    case 'toolUpdated':
    case 'approvalRequested':
    case 'approvalSettled':
    case 'modeChanged':
    case 'configChanged':
    case 'diagnostic':
      return [];
    case 'terminal':
      if (event.status !== 'completed' && event.usage) {
        return [
          {
            type: 'info',
            content: 'Provider turn usage.',
            usage: { ...event.usage, model: event.usage.model ?? 'unknown' },
          },
        ];
      }
      return [];
    case 'sessionUsage':
    case 'backgroundActivity':
    case 'turnStalled':
      return [];
    default: {
      const unknownEvent: never = event;
      void unknownEvent;
      return [];
    }
  }
}
