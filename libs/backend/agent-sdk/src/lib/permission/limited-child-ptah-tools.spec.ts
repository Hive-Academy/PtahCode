import { isLimitedChildFreePtahTool, limitedChildPtahToolClass } from './limited-child-ptah-tools';
import { PLAN_LANE_PTAH_TOOLS } from './plan-lane-tool-policy';

describe('limited child Ptah tools', () => {
  it('includes all plan tools', () => {
    for (const name of PLAN_LANE_PTAH_TOOLS) {
      expect(limitedChildPtahToolClass(name)).toBe('free');
    }
  });

  it.each([
    ['mcp__ptah__ptah_agent_spawn', 'free'],
    ['mcp__ptah__execute_code', 'prompt'],
    ['mcp__ptah__ptah_future_tool', undefined],
    ['ptah_agent_spawn', undefined],
    ['mcp__ptah__ptah_agent_spawn_extra', undefined],
  ])('classifies the exact name %s', (name, expected) => {
    expect(limitedChildPtahToolClass(name!)).toBe(expected);
    expect(isLimitedChildFreePtahTool(name!)).toBe(expected === 'free');
  });
});
