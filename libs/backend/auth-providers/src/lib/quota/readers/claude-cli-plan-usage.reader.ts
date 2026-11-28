import { isAbsolute } from 'node:path';
import type { ClaudeIdleUsageProbe } from '@ptah-extension/agent-sdk';
import type { PlanLimitStatusReason } from '@ptah-extension/shared';
import type { Logger } from '@ptah-extension/vscode-core';
import { claudeAccountOwnerKey } from '../provider-owner.resolver';
import { mapClaudePlanUsage, PlanUsageParseError } from './claude-plan-usage.reader';
import type { PlanOwnerTarget, PlanUsageReader, PlanUsageReading } from './plan-usage-reader.types';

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

/** The probe's config directory for a named or stored route, `undefined` for the ambient
 * login, or `false` when the target names a directory this reader cannot trust. */
function probeConfigDir(target: PlanOwnerTarget): string | undefined | false {
  const route = target.claudeRoute?.kind === 'named' ? target.claudeRoute : undefined;
  const stored = target.claudeUsageDir;
  const configDir = route ? route.canonicalConfigDir : stored?.canonicalConfigDir;
  if ((route || stored) && (!configDir || !isAbsolute(configDir))) return false;
  if (route && stored && (
    route.profileId !== stored.profileId || configDir !== stored.canonicalConfigDir
  )) return false;
  return configDir;
}

export function createClaudeCliPlanUsageReader(
  logger: Logger,
  // A getter, not the resolved port: the DI container registers agent-sdk's
  // tokens after auth-providers', so this must stay unresolved until the
  // reader actually runs (never at `PlanUsageService` construction time).
  getProbe: () => ClaudeIdleUsageProbe,
  now: () => number = Date.now,
): PlanUsageReader {
  return async ({ target, signal }) => {
    const configDir = probeConfigDir(target);
    if (configDir === false) return unavailable('account-unverified');

    try {
      const outcome = await getProbe().probe({
        configDir,
        signal,
        verifyAccount: (account) => claudeAccountOwnerKey(account) === target.ownerRef.key,
      });
      if (outcome.status === 'unavailable') return unavailable(outcome.reason);
      const reading = mapClaudePlanUsage(outcome.usage, now(), logger);
      if (reading.status === 'available' && !reading.windows.length) return unavailable('cli-parse-failed');
      return { ...reading, source: 'provider-cli' };
    } catch (error: unknown) {
      return unavailable(error instanceof PlanUsageParseError ? 'cli-parse-failed' : 'cli-unavailable');
    }
  };
}
