import {
  LANE_OUTCOME_TOKENS,
  registerRoutingBypassServices,
  type LaneOutcomeLogger,
} from '@ptah-extension/lane-outcomes';
import type { DependencyContainer } from 'tsyringe';

// These global symbols are the lane-routing port identities.
export const ROUTING_BYPASS_READER = Symbol.for('PtahRoutingBypassReader');
export const ROUTING_BYPASS_RECORDER = Symbol.for('PtahRoutingBypassRecorder');

export function bindRoutingBypassPorts(container: DependencyContainer, logger: LaneOutcomeLogger): void {
  if (!registerRoutingBypassServices(container, logger)) return;
  container.register(ROUTING_BYPASS_READER, { useToken: LANE_OUTCOME_TOKENS.BYPASS_READER });
  container.register(ROUTING_BYPASS_RECORDER, { useToken: LANE_OUTCOME_TOKENS.BYPASS_RECORDER });
}
