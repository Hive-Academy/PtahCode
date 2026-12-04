import type { SessionRecord } from './session-registry.service';

export interface ResultUserMessageIdentity {
  readonly user_message_uuid?: string;
  readonly user_message_uuids?: readonly string[];
}

/** Classify without changing the receipt state consumed by the result handler. */
export function classifyInterruptedResult(
  rec: SessionRecord,
  result?: ResultUserMessageIdentity,
): { isInterruptedResult: boolean; namesCurrent: boolean } {
  const interruptedYield = rec.interruptAwaitingResultYieldSequence;
  const interruptedUuid = rec.interruptedTurnUserMessageUuid;
  const resultUuids = [
    ...(result?.user_message_uuids ?? []),
    ...(result?.user_message_uuid ? [result.user_message_uuid] : []),
  ];
  const qYielded = interruptedYield !== (rec.yieldSequence ?? 0);
  // A result that names the turn yielded after the interrupt is that turn's,
  // even when its batch also lists the interrupted prompt.
  const namesCurrent =
    qYielded &&
    rec.currentTurnUserMessageUuid != null &&
    resultUuids.includes(rec.currentTurnUserMessageUuid);
  const isInterruptedResult =
    interruptedYield !== null &&
    !namesCurrent &&
    (!qYielded ||
      (interruptedUuid != null && resultUuids.includes(interruptedUuid)));
  return { isInterruptedResult, namesCurrent };
}
