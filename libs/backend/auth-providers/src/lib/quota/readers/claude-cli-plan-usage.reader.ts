import { isAbsolute } from 'node:path';
import type { query, Query, SDKUserMessage } from '@anthropic-ai/claude-agent-sdk' with { 'resolution-mode': 'import' };
import { isCertifiedClaudeEnvKey } from '@ptah-extension/agent-sdk';
import type { PlanLimitStatusReason } from '@ptah-extension/shared';
import type { Logger } from '@ptah-extension/vscode-core';
import { claudeAccountOwnerKey } from '../provider-owner.resolver';
import { mapClaudePlanUsage, PlanUsageParseError } from './claude-plan-usage.reader';
import type { PlanOwnerTarget, PlanUsageReader, PlanUsageReading } from './plan-usage-reader.types';

export const CLAUDE_CLI_USAGE_TIMEOUT_MS = 9_000;

function unavailable(statusReason: PlanLimitStatusReason): PlanUsageReading {
  return {
    status: 'service-unavailable',
    source: 'provider-cli',
    statusReason,
    windowSetEstablished: false,
    windows: [],
    ...(statusReason === 'account-unverified' && { sourceInvalid: true }),
  };
}

function probeEnv(target: PlanOwnerTarget): NodeJS.ProcessEnv | undefined {
  const route = target.claudeRoute?.kind === 'named' ? target.claudeRoute : undefined;
  const stored = target.claudeUsageDir;
  const configDir = route ? route.canonicalConfigDir
    : stored ? stored.canonicalConfigDir
    : process.env['CLAUDE_CONFIG_DIR'];
  if ((route || stored) && (!configDir || !isAbsolute(configDir))) return;
  if (route && stored && (
    route.profileId !== stored.profileId || configDir !== stored.canonicalConfigDir
  )) return;

  const env: NodeJS.ProcessEnv = {};
  for (const key of Object.keys(process.env).filter(isCertifiedClaudeEnvKey)) {
    env[key] = process.env[key];
  }
  if (configDir) env['CLAUDE_CONFIG_DIR'] = configDir;
  return env;
}

/** Admit one message only after the child confirms the built-in usage command. */
async function* usageInput(
  admitted: Promise<boolean>,
  closed: Promise<unknown>,
  signal: AbortSignal,
): AsyncIterable<SDKUserMessage> {
  if (await admitted && !signal.aborted) {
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

export function createClaudeCliPlanUsageReader(
  logger: Logger,
  loadQuery: () => Promise<typeof query>,
  now: () => number = Date.now,
): PlanUsageReader {
  let billed = false;
  return async ({ target, signal }) => {
    if (billed || signal?.aborted) return unavailable('cli-unavailable');
    const env = probeEnv(target);
    if (!env) return unavailable('account-unverified');

    const controller = new AbortController();
    const cancel = () => controller.abort();
    const timer = setTimeout(cancel, CLAUDE_CLI_USAGE_TIMEOUT_MS);
    signal?.addEventListener('abort', cancel, { once: true });
    const cancelled = new Promise<PlanUsageReading>((resolve) => {
      controller.signal.addEventListener('abort', () => resolve(unavailable('cli-timeout')), { once: true });
    });
    let admit!: (allow: boolean) => void;
    const admitted = new Promise<boolean>((resolve) => { admit = resolve; });
    let child: Query | undefined;

    const read = async (): Promise<PlanUsageReading> => {
      const startQuery = await loadQuery();
      if (controller.signal.aborted || billed) return unavailable('cli-unavailable');
      child = startQuery({
        prompt: usageInput(admitted, cancelled, controller.signal),
        options: {
          abortController: controller,
          env,
          maxTurns: 0,
          persistSession: false,
          settingSources: [],
          settings: { autoMemoryEnabled: false, autoDreamEnabled: false },
          strictMcpConfig: true,
          tools: [],
          skills: [],
        },
      });
      const [account, commands] = await Promise.all([child.accountInfo(), child.supportedCommands()]);
      if (claudeAccountOwnerKey(account) !== target.ownerRef.key) return unavailable('account-unverified');
      if ((account.apiProvider && account.apiProvider !== 'firstParty') ||
          (account.apiKeySource && account.apiKeySource !== 'none') ||
          (account.tokenSource && account.tokenSource !== 'claude.ai') ||
          !commands.some((command) => command.name === 'usage' && command.builtin === true) ||
          typeof child.usage_EXPERIMENTAL_MAY_CHANGE_DO_NOT_RELY_ON_THIS_API_YET !== 'function' ||
          controller.signal.aborted || billed) {
        return unavailable('cli-unavailable');
      }
      admit(true);
      // Use next() so the iterator stays open for the control request.
      for (let next = await child.next(); !next.done; next = await child.next()) {
        const message = next.value;
        if (message.type !== 'result') continue;
        if (message.num_turns > 0 || message.total_cost_usd > 0) billed = true;
        if (message.num_turns !== 0 ||
            (message.total_cost_usd !== undefined && message.total_cost_usd !== 0)) {
          return unavailable('cli-parse-failed');
        }
        if (message.subtype !== 'success' || message.is_error) return unavailable('cli-exit-error');
        if (controller.signal.aborted) return unavailable('cli-timeout');
        const usage = await child.usage_EXPERIMENTAL_MAY_CHANGE_DO_NOT_RELY_ON_THIS_API_YET({
          skipBehaviors: true,
        });
        const reading = mapClaudePlanUsage(usage, now(), logger);
        if (reading.status === 'available' && !reading.windows.length) return unavailable('cli-parse-failed');
        return { ...reading, source: 'provider-cli' };
      }
      return unavailable('cli-parse-failed');
    };

    try {
      return await Promise.race([read(), cancelled]);
    } catch (error: unknown) {
      return unavailable(error instanceof PlanUsageParseError ? 'cli-parse-failed' : 'cli-unavailable');
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener('abort', cancel);
      admit(false);
      cancel();
      try {
        child?.close();
      } catch {
        logger.debug('[PlanUsage] Claude usage probe close failed');
      }
    }
  };
}
