import type { LaneDeliverableCheckFact, LaneEnvelopeKind, LaneStopReason } from '@ptah-extension/shared';

export interface LaneEventItem {
  /** Unique per event; the events of one joined batch share a `messageId`. */
  readonly key: string;
  readonly kind: LaneEnvelopeKind;
  readonly status?: string;
  readonly verdict?: string;
  readonly stopReason?: LaneStopReason;
  /** The message arrived from the sender its envelope names; only then may its host facts count. */
  readonly senderFits?: boolean;
  /** Facts the host wrote into the opening tag (`LaneEnvelope`); absent in older history. */
  readonly cliSessionId?: string;
  readonly completedAt?: number;
  readonly deliverableChecks?: readonly LaneDeliverableCheckFact[];
  readonly body: string;
  readonly timestamp: number;
  readonly messageId: string;
  readonly files?: readonly string[];
  readonly imageCount?: number;
}

export interface LaneEventRow {
  readonly rowKey: string;
  readonly agentId: string;
  readonly agent: string;
  readonly cli: string;
  readonly peerLabel: string;
  readonly events: readonly LaneEventItem[];
  /** Earlier events from this agent, including previous runs. */
  readonly earlier: readonly LaneEventItem[];
  readonly liveLane: boolean;
}

export type LaneSlot =
  | { readonly kind: 'row'; readonly row: LaneEventRow }
  | { readonly kind: 'merged'; readonly rowKey: string }
  | {
      /** One message with several lane notices (`Notices while you were busy`). */
      readonly kind: 'joined';
      /** Rows that start here; empty when each part continues the preceding row. */
      readonly rows: readonly LaneEventRow[];
      /** Text of the carried "Not new" section. */
      readonly carried?: string;
    };
