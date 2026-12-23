import 'reflect-metadata';
import { describeApi } from './mcp-core/code-execution.engine';
import { buildUnavailableNamespace } from './unavailable-namespace';

describe('buildUnavailableNamespace', () => {
  it('stays in the API description with one method', () => {
    const api = { route: buildUnavailableNamespace('route') };
    expect([...describeApi(api).scope]).toEqual(['route.unavailable']);
  });

  it('reports the namespace as unavailable without host details', () => {
    expect(() => buildUnavailableNamespace('route').unavailable()).toThrow(
      'ptah.route is unavailable: the namespace could not start. Other ptah namespaces are still available.',
    );
  });
});
