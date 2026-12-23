import 'reflect-metadata';
import { describeApi } from './mcp-core/code-execution.engine';
import {
  buildUnavailableNamespace,
  isUnavailableNamespace,
} from './unavailable-namespace';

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

  it('gives the same error for a direct call of another name', () => {
    const standIn = buildUnavailableNamespace('route') as unknown as Record<
      string,
      () => unknown
    >;
    expect(() => standIn['searchSkills']()).toThrow(
      'ptah.route is unavailable',
    );
  });

  it('is recognised as a stand-in and keeps one listed method', () => {
    const standIn = buildUnavailableNamespace('cron');
    expect(isUnavailableNamespace(standIn)).toBe(true);
    expect(isUnavailableNamespace({})).toBe(false);
    expect(Object.keys(standIn)).toEqual(['unavailable']);
  });

  it('does not throw when converted to JSON or awaited', async () => {
    const standIn = buildUnavailableNamespace('cron');
    expect(JSON.stringify(standIn)).toBe('{}');
    await expect(Promise.resolve(standIn)).resolves.toBe(standIn);
  });

  it('answers symbol keys, has and getPrototypeOf like a plain object', () => {
    const standIn = buildUnavailableNamespace('route') as unknown as Record<
      string | symbol,
      unknown
    >;
    expect(standIn[Symbol.toStringTag]).toBeUndefined();
    expect(standIn[Symbol.iterator]).toBeUndefined();
    expect('other' in standIn).toBe(false);
    expect(Object.getPrototypeOf(standIn)).toBe(Object.prototype);
    expect(standIn['then']).toBeUndefined();
    expect(standIn['toJSON']).toBeUndefined();
  });
});
