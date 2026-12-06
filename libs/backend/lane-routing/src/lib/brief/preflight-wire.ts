/**
 * The pre-flight result as `ptah_route_decide` returns it: each proposal shows
 * its decoded value and the threshold it was held to, never the opaque option
 * label (R18.1, decision AD8). Persisted calibration keeps the label.
 */
import {
  PreflightWireSchema,
  type PreflightResult,
  type PreflightWire,
} from '../contracts/route-decide-result.schema';
import { CONFIDENCE_THRESHOLD } from '../routing-constants';

type Proposal = PreflightResult['taskType']['modelProposal'];

function wireProposal(proposal: Proposal): PreflightWire['taskType']['modelProposal'] {
  if (proposal === null) return null;
  return {
    value: proposal.value ?? null,
    confidence: proposal.confidence,
    threshold: proposal.threshold ?? CONFIDENCE_THRESHOLD,
  };
}

export function toPreflightWire(result: PreflightResult): PreflightWire {
  return PreflightWireSchema.parse({
    ...result,
    taskType: { ...result.taskType, modelProposal: wireProposal(result.taskType.modelProposal) },
    depth: { ...result.depth, modelProposal: wireProposal(result.depth.modelProposal) },
  });
}
