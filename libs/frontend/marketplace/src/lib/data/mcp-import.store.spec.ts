/**
 * The pure selection bound of the MCP import section (issue #1503).
 *
 * The import RPC accepts at most `MCP_IMPORT_MAX_SERVERS` ids, so the section
 * must never build a larger request. `addWithinLimit` is the one place that
 * decides, for both a single tick and "select all".
 */

import { MCP_IMPORT_MAX_SERVERS } from '@ptah-extension/shared';

import { addWithinLimit } from './mcp-import.store';

describe('addWithinLimit', () => {
  it('adds every id below the limit', () => {
    expect(addWithinLimit(new Set(), ['a', 'b'], 3)).toEqual({
      next: new Set(['a', 'b']),
      capped: false,
    });
  });

  it('stops at the limit and reports what was left out', () => {
    expect(addWithinLimit(new Set(['a']), ['b', 'c', 'd'], 2)).toEqual({
      next: new Set(['a', 'b']),
      capped: true,
    });
  });

  it('does not count an id that is already selected', () => {
    expect(addWithinLimit(new Set(['a']), ['a', 'b'], 2)).toEqual({
      next: new Set(['a', 'b']),
      capped: false,
    });
  });

  it('defaults to the RPC limit', () => {
    const ids = Array.from(
      { length: MCP_IMPORT_MAX_SERVERS + 1 },
      (_, index) => `id-${index}`,
    );
    const { next, capped } = addWithinLimit(new Set(), ids);
    expect(next.size).toBe(MCP_IMPORT_MAX_SERVERS);
    expect(capped).toBe(true);
  });
});
