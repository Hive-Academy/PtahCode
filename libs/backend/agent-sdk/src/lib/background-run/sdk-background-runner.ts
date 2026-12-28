import type { ModelPair } from '@ptah-extension/shared';
import { inject, injectable } from 'tsyringe';
import { SDK_TOKENS } from '../di/tokens';
import { InternalQueryQueueTimeoutError } from '../errors/internal-query-queue-timeout.error';
import type { InternalQueryService } from '../internal-query/internal-query.service';
import type { InternalQueryHandle } from '../internal-query/internal-query.types';
import { classifyThrownNetworkFailure, QueryNetworkObserver } from '../internal-query/network-failure';
import {
  isAssistantMessage,
  isErrorResult,
  isResultMessage,
  isTextBlock,
  isToolResultBlock,
  isToolUseBlock,
  isUserMessage,
} from '../types/sdk-types/claude-sdk.types';
import type { BackgroundRunOwner } from './background-run-owner';
import { backgroundProviderFailure, BackgroundRunError } from './background-run.errors';
import {
  toBackgroundRunResultTarget,
  type BackgroundRunRequest,
  type BackgroundRunResult,
  type BackgroundRunTarget,
} from './background-run.types';

interface SdkOutput {
  readonly text: string;
  readonly json?: unknown;
  readonly hitTurnCeiling?: true;
}

function validateOutput(request: BackgroundRunRequest, output: SdkOutput): SdkOutput | undefined {
  try {
    if (request.validateText && !request.validateText(output.text).ok) return undefined;
    if (!request.decode) return output;
    const value: unknown = request.outputSchema ? output.json : JSON.parse(output.text);
    const decoded = request.decode(value);
    return decoded.ok ? { ...output, json: decoded.value } : undefined;
  } catch {
    // degradation-audit: reported - undefined is an invalid answer; the caller retries
    // once and then fails the job with the bad-output cause.
    return undefined;
  }
}

@injectable()
export class SdkBackgroundRunner {
  constructor(
    @inject(SDK_TOKENS.SDK_INTERNAL_QUERY_SERVICE)
    private readonly internalQuery: Pick<InternalQueryService, 'execute'>,
  ) {}

  async run(
    request: BackgroundRunRequest,
    target: BackgroundRunTarget,
    owner: BackgroundRunOwner,
  ): Promise<BackgroundRunResult> {
    const abortController = new AbortController();
    const abort = () => abortController.abort();
    if (owner.signal.aborted) throw owner.classify();
    owner.signal.addEventListener('abort', abort, { once: true });
    owner.addCloser(() => owner.signal.removeEventListener('abort', abort));

    const toolCalls: { name: string }[] = [];
    let submitted: ModelPair | undefined;
    const submit = async (prompt: string): Promise<SdkOutput> => {
      owner.setStage('start');
      const { handle, close } = await owner.trackAcquisition(async () => {
        const handle = await this.internalQuery.execute({
          cwd: request.cwd,
          model: target.model,
          prompt,
          ...(request.role !== 'enhancement' || request.systemPrompt !== undefined
            ? { systemPromptAppend: request.systemPrompt } : {}),
          mcpServerRunning: request.ptahMcp !== 'off' && (request.mcp?.running ?? false),
          ...(request.mcp?.port !== undefined ? { mcpPort: request.mcp.port } : {}),
          maxTurns: request.maxTurns,
          abortController,
          ...(request.role === 'memory-curator' || request.lane !== undefined ? { lane: request.lane } : {}),
          ...(request.role === 'memory-curator' && request.governorAdmitted === true
            ? { governorAdmitted: true } : {}),
          ...(request.role === 'memory-curator' || request.role === 'enhancement' || target.auth
            ? { auth: target.auth ?? undefined } : {}),
          ...(request.role === 'memory-curator' || request.dispatch !== undefined ? { dispatch: request.dispatch } : {}),
          ...(request.outputSchema ? { outputFormat: { type: 'json_schema', schema: request.outputSchema } } : {}),
          ...(request.toolPolicy === 'none' ? { toolAccess: 'none' } : {}),
          ...(target.assertAmbientProviderCurrent ? {
            assertAmbientProviderCurrent: target.assertAmbientProviderCurrent,
          } : {}),
          onProviderSubmit: (pair) => {
            if (owner.signal.aborted) return;
            submitted = pair;
            request.onProviderSubmit?.(pair);
          },
        });
        let closed = false;
        const close = () => {
          if (closed) return;
          closed = true;
          try {
            handle.close();
          } catch (error) {
            owner.addSettlement(Promise.reject(error));
          }
        };
        owner.adopt(handle, close);
        return { handle, close };
      });
      try {
        if (owner.signal.aborted) throw owner.classify();
        owner.setStage('turn');
        return await this.readOutput(handle, request, owner, toolCalls);
      } finally {
        close();
      }
    };

    try {
      let output = validateOutput(request, await submit(request.prompt));
      if (!output && request.maxCorrections === 1) {
        const correction = 'The previous response was invalid. Return a corrected answer to the original request.';
        output = validateOutput(request, await submit(`${correction}\n\n${request.prompt}`));
      }
      if (owner.signal.aborted) throw owner.classify();
      if (!output) throw owner.classify({ cause: 'bad-output' });
      return {
        ...output,
        jobId: owner.jobId,
        target: toBackgroundRunResultTarget(target),
        providerId: submitted?.provider ?? target.providerId,
        model: submitted?.model ?? target.model,
        modelConfirmation: submitted ? 'exact' : 'runtime-default',
        runtime: target.runtime,
        toolCalls,
      };
    } catch (error) {
      if (error instanceof BackgroundRunError) throw owner.classify(error);
      if (error instanceof InternalQueryQueueTimeoutError) {
        throw owner.classify({ cause: 'timeout', code: 'queue-slot-timeout' });
      }
      const providerFailure = backgroundProviderFailure(error);
      if (providerFailure) throw owner.classify(providerFailure);
      const networkSignal = classifyThrownNetworkFailure(error);
      if (networkSignal) throw owner.classify({ cause: 'unreachable', code: `sdk-network-${networkSignal}` });
      throw owner.classify({ cause: 'unreachable', code: 'sdk-query-failed' });
    }
  }

  private async readOutput(
    handle: InternalQueryHandle,
    request: BackgroundRunRequest,
    owner: BackgroundRunOwner,
    toolCalls: { name: string }[],
  ): Promise<SdkOutput> {
    const network = new QueryNetworkObserver();
    const activeTools = new Map<string, string>();
    let text = '';
    let json: unknown;
    let failed = false;
    let hitTurnCeiling = false;
    for await (const message of handle.stream) {
      if (owner.signal.aborted) throw owner.classify();
      network.observe(message);
      if (isAssistantMessage(message)) {
        failed = message.error !== undefined;
        if (request.role !== 'enhancement') text = '';
        if (failed) continue;
        for (const block of message.message.content) {
          if (isTextBlock(block)) {
            text += block.text;
            request.onEvent?.({ type: 'text-delta', text: block.text });
          } else if (isToolUseBlock(block)) {
            activeTools.set(block.id, block.name);
            toolCalls.push({ name: block.name });
            request.onEvent?.({ type: 'tool-start', name: block.name });
          }
        }
      } else if (isUserMessage(message) && Array.isArray(message.message.content)) {
        for (const block of message.message.content) {
          if (!isToolResultBlock(block)) continue;
          const name = activeTools.get(block.tool_use_id);
          if (name === undefined) continue;
          activeTools.delete(block.tool_use_id);
          request.onEvent?.({ type: 'tool-end', name });
        }
      } else if (isResultMessage(message)) {
        request.onEvent?.({
          type: 'usage',
          inputTokens: message.usage?.input_tokens,
          outputTokens: message.usage?.output_tokens,
        });
        if (isErrorResult(message)) {
          // Both roles can use the text already produced at their turn ceiling.
          hitTurnCeiling = message.subtype === 'error_max_turns' &&
            (request.role === 'memory-curator' || (request.role === 'enhancement' && text.length > 0));
          failed ||= !hitTurnCeiling;
        } else {
          failed ||= message.is_error;
          json = message.structured_output;
        }
        break;
      }
    }
    const verdict = network.verdict();
    if (verdict.kind === 'network-failure') {
      throw owner.classify({ cause: 'unreachable', code: `sdk-network-${verdict.signal}` });
    }
    if (failed) {
      throw owner.classify({ cause: 'unreachable' });
    }
    if (hitTurnCeiling) return { text, hitTurnCeiling: true };
    return json === undefined ? { text } : { text, json };
  }
}
