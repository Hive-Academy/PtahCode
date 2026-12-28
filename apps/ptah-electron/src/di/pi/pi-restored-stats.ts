import { ProviderSessionUsageLedger } from '@ptah-extension/agent-sdk';
import type { ProviderUsage } from '@ptah-extension/provider-session-contracts';
import { piUsageCounts } from './pi-billing';
import type { PiJournalReceipt } from './pi-history';

export function piRestoredStats(
  sessionId: string,
  snapshot: {
    turnCount: number;
    model?: string;
    receipts: readonly Pick<
      PiJournalReceipt,
      'turn' | 'model' | 'state' | 'counts' | 'billingBasis'
    >[];
    warning?: string;
  },
) {
  if (!snapshot.turnCount) return null;
  const turns = new Map<string, { model: string; usage: ProviderUsage }>();
  const missing = new Map<string, (typeof snapshot.receipts)[number]>();
  const bases = new Set<PiJournalReceipt['billingBasis']>();
  for (const receipt of snapshot.receipts) {
    bases.add(receipt.billingBasis);
    const counts = receipt.counts;
    if (!counts || receipt.state !== 'observed') {
      missing.set(receipt.turn, receipt);
      continue;
    }
    const previous = turns.get(receipt.turn)?.usage;
    turns.set(receipt.turn, {
      model: receipt.model,
      usage: {
        billingBasis:
          !previous || previous.billingBasis === receipt.billingBasis
            ? receipt.billingBasis
            : undefined,
        ...piUsageCounts(counts, previous),
      },
    });
  }
  for (const [turn, receipt] of missing) {
    const observed = turns.get(turn);
    turns.set(turn, {
      model: observed?.model ?? receipt.model,
      usage: {
        inputTokens: 0,
        outputTokens: 0,
        billingBasis: receipt.billingBasis,
        ...observed?.usage,
        incomplete: true,
      },
    });
  }
  const partial =
    !!snapshot.warning || missing.size > 0 || turns.size !== snapshot.turnCount;
  const ledger = new ProviderSessionUsageLedger(sessionId, 'unknown', partial, {
    profile: 'pi',
  });
  for (const { model, usage } of turns.values())
    ledger.record(model, usage, 0, undefined);
  const stats = {
    ...ledger.snapshot(),
    ...(snapshot.model && { model: snapshot.model }),
  };
  if (snapshot.warning || turns.size !== snapshot.turnCount) return stats;
  const piBillingBasis = bases.size === 1 ? [...bases][0] : ('mixed' as const);
  return { ...stats, piBillingBasis };
}
