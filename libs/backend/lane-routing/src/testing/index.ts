/**
 * @ptah-extension/lane-routing/testing — spec-only fixtures.
 *
 * The reference 9-phase route of TASK_2026_2404 (R1.5 size oracle) for the
 * brief specs here and the MCP schema-compat specs in vscode-lm-tools.
 */
export {
  REFERENCE_LANES,
  REFERENCE_NOW_MS,
  REFERENCE_ROUTE_ID,
  referenceRouteBrief,
  referenceRouteBriefInput,
} from '../lib/brief/__fixtures__/reference-route';
export type { BriefInput, BriefOption, BriefPhaseFacts } from '../lib/brief/brief.types';
