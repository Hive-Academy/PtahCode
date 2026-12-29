/**
 * The real WebSearchService is a class: its search method lives on the
 * prototype and its dependencies are an own field. An instance of a class has
 * no public surface, so the builder wraps the service in an object literal.
 */
import 'reflect-metadata';

import { describeApi } from '../mcp-core/code-execution.engine';
import { WebSearchService } from './web-search.service';

describe('ptah.webSearch in execute_code', () => {
  const service = new WebSearchService({
    secretStorage: { get: jest.fn() } as never,
    workspaceProvider: { getConfiguration: jest.fn() } as never,
    logger: { info: jest.fn(), warn: jest.fn(), debug: jest.fn() } as never,
  });

  it('lists nothing for the bare class instance', () => {
    const { scope, shapeJson } = describeApi({ webSearch: service });
    expect([...scope]).toEqual([]);
    expect(shapeJson).toBe('{}');
  });

  it('lists only search for the wrapper that the builder creates', () => {
    const { scope, shapeJson } = describeApi({
      webSearch: { search: (q: string) => service.search(q) },
    });
    expect([...scope]).toEqual(['webSearch.search']);
    expect(shapeJson).not.toContain('deps');
  });
});
