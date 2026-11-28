/**
 * ClaudeIdleUsageProbeService — a zero-turn Agent SDK subprocess probe that
 * reads the official `/usage` quota table for an idle (sessionless) Claude
 * account (TASK_2026_2337_6d89, Claude phase).
 *
 * No direct HTTP to Anthropic and no credential-file reads: the probe only
 * ever talks to the bundled Claude Code CLI through the Agent SDK's own
 * `query()`. A result is trusted only once the SDK itself reports
 * `num_turns === 0` and `total_cost_usd === 0`; a probe call that is ever
 * billed disables the probe for the rest of the process. `auth-providers`
 * consumes this only through the `ClaudeIdleUsageProbe` port, never the
 * vendor SDK: this is the one file in the workspace that owns spawning the
 * idle-usage child process.
 */
import { injectable, inject } from 'tsyringe';
import { TOKENS, type Logger } from '@ptah-extension/vscode-core';
import type { PlanLimitStatusReason } from '@ptah-extension/shared';
import { SDK_TOKENS } from '../../di/tokens';
import {
  buildCertifiedClaudeEnv,
  isCertifiedClaudeEnvKey,
} from '../claude-certified-launch';
import { SdkModuleLoader } from '../sdk-module-loader';
import type {
  AccountInfo,
  Query,
  SDKUserMessage,
} from '../../types/sdk-types/claude-sdk.types';
import type { ClaudePlanUsage } from './session-quota-probe.service';

/** Upper bound on the whole probe, including SDK load and subprocess spawn. */
export const CLAUDE_IDLE_USAGE_PROBE_TIMEOUT_MS = 9_000;

const USAGE_METHOD =
  'usage_EXPERIMENTAL_MAY_CHANGE_DO_NOT_RELY_ON_THIS_API_YET' as const;

type IdleProbeFailureReason = Extract<
  PlanLimitStatusReason,
  'cli-unavailable' | 'cli-timeout' | 'cli-exit-error' | 'account-unverified'
>;

export type ClaudeIdleUsageOutcome =
  | { readonly status: 'available'; readonly usage: ClaudePlanUsage }
  | { readonly status: 'unavailable'; readonly reason: IdleProbeFailureReason };

export interface ClaudeIdleUsageProbeOptions {
  /** Canonical directory for a named or stored route; omit for the ambient login. */
  readonly configDir?: string;
  readonly signal?: AbortSignal;
  /** `/usage` is sent only once this returns true for the account the child reports. */
  verifyAccount(account: AccountInfo): boolean;
}

export interface ClaudeIdleUsageProbe {
  probe(options: ClaudeIdleUsageProbeOptions): Promise<ClaudeIdleUsageOutcome>;
}

const UNAVAILABLE: ClaudeIdleUsageOutcome = {
  status: 'unavailable',
  reason: 'cli-unavailable',
};
const TIMED_OUT: ClaudeIdleUsageOutcome = {
  status: 'unavailable',
  reason: 'cli-timeout',
};

/** The certified env for the child: a named/stored directory, or the ambient login. */
function probeEnv(configDir: string | undefined): Readonly<Record<string, string>> {
  if (configDir) return buildCertifiedClaudeEnv(process.env, configDir);
  const env: Record<string, string> = {};
  for (const key of Object.keys(process.env).filter(isCertifiedClaudeEnvKey)) {
    const value = process.env[key];
    if (value !== undefined) env[key] = value;
  }
  const ambientConfigDir = process.env['CLAUDE_CONFIG_DIR'];
  if (ambientConfigDir) env['CLAUDE_CONFIG_DIR'] = ambientConfigDir;
  return env;
}

/** Admit one message only after the child confirms the built-in usage command. */
async function* usageInput(
  admitted: Promise<boolean>,
  closed: Promise<unknown>,
  signal: AbortSignal,
): AsyncIterable<SDKUserMessage> {
  if ((await admitted) && !signal.aborted) {
    yield {
      type: 'user',
      message: { role: 'user', content: '/usage' },
      parent_tool_use_id: null,
      session_id: '',
    };
    // Keep stdin open for the SDK usage control request after the result.
    await closed;
  }
}

@injectable()
export class ClaudeIdleUsageProbeService implements ClaudeIdleUsageProbe {
  private billed = false;

  constructor(
    @inject(TOKENS.LOGGER) private readonly logger: Logger,
    @inject(SDK_TOKENS.SDK_MODULE_LOADER)
    private readonly moduleLoader: SdkModuleLoader,
  ) {}

  async probe({
    configDir,
    signal,
    verifyAccount,
  }: ClaudeIdleUsageProbeOptions): Promise<ClaudeIdleUsageOutcome> {
    if (this.billed || signal?.aborted) return UNAVAILABLE;

    const controller = new AbortController();
    const cancel = () => controller.abort();
    const timer = setTimeout(cancel, CLAUDE_IDLE_USAGE_PROBE_TIMEOUT_MS);
    signal?.addEventListener('abort', cancel, { once: true });
    const cancelled = new Promise<ClaudeIdleUsageOutcome>((resolve) => {
      controller.signal.addEventListener('abort', () => resolve(TIMED_OUT), { once: true });
    });

    let admit!: (allow: boolean) => void;
    const admitted = new Promise<boolean>((resolve) => { admit = resolve; });
    let child: Query | undefined;

    const read = async (): Promise<ClaudeIdleUsageOutcome> => {
      const query = await this.moduleLoader.getQueryFunction();
      if (controller.signal.aborted || this.billed) return UNAVAILABLE;
      child = query({
        prompt: usageInput(admitted, cancelled, controller.signal),
        options: {
          abortController: controller,
          env: probeEnv(configDir),
          maxTurns: 0,
          persistSession: false,
          settingSources: [],
          settings: { autoMemoryEnabled: false, autoDreamEnabled: false },
          strictMcpConfig: true,
          tools: [],
          skills: [],
        },
      });
      const [account, commands] = await Promise.all([
        child.accountInfo(),
        child.supportedCommands(),
      ]);
      if (!verifyAccount(account)) {
        return { status: 'unavailable', reason: 'account-unverified' };
      }
      if (
        (account.apiProvider && account.apiProvider !== 'firstParty') ||
        (account.apiKeySource && account.apiKeySource !== 'none') ||
        (account.tokenSource && account.tokenSource !== 'claude.ai') ||
        !commands.some((command) => command.name === 'usage' && command.builtin === true) ||
        typeof child[USAGE_METHOD] !== 'function' ||
        controller.signal.aborted ||
        this.billed
      ) {
        return UNAVAILABLE;
      }
      admit(true);
      // Use next() so the iterator stays open for the control request.
      for (let next = await child.next(); !next.done; next = await child.next()) {
        const message = next.value;
        if (message.type !== 'result') continue;
        // Accept only an exact zero for both fields: `undefined`, `null` and `NaN` are not
        // provably zero-cost, so they are treated the same as a confirmed billed turn.
        if (message.num_turns !== 0 || message.total_cost_usd !== 0) {
          this.billed = true;
          return UNAVAILABLE;
        }
        if (message.subtype !== 'success' || message.is_error) {
          return { status: 'unavailable', reason: 'cli-exit-error' };
        }
        if (controller.signal.aborted) return TIMED_OUT;
        try {
          const usage = await child[USAGE_METHOD]({ skipBehaviors: true });
          return { status: 'available', usage };
        } catch (error: unknown) {
          this.logger.debug('[ClaudeIdleUsageProbe] usage control request failed', {
            reason: error instanceof Error ? error.name : 'invalid',
          });
          return UNAVAILABLE;
        }
      }
      return UNAVAILABLE;
    };

    try {
      return await Promise.race([read(), cancelled]);
    } catch (error: unknown) {
      this.logger.debug('[ClaudeIdleUsageProbe] probe failed', {
        reason: error instanceof Error ? error.name : 'invalid',
      });
      return UNAVAILABLE;
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener('abort', cancel);
      admit(false);
      cancel();
      try {
        child?.close();
      } catch {
        this.logger.debug('[ClaudeIdleUsageProbe] close failed');
      }
    }
  }
}
