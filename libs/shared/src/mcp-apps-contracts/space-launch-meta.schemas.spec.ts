import {
  SPACE_META_KEY,
  isAppVisibleTool,
  parseSpaceLaunchTool,
  toolVisibility,
} from './space-launch-meta.schemas';

const launchTool = {
  name: 'open_dashboard',
  inputSchema: { type: 'object', properties: { path: { type: 'string' } } },
  _meta: {
    ui: { resourceUri: 'ui://example/dashboard', visibility: ['app'] },
    [SPACE_META_KEY]: { version: 1, manifestTool: 'dashboard_manifest' },
  },
};

describe('tool visibility', () => {
  it('defaults to model and app when the tool declares none (spec line 397)', () => {
    expect(toolVisibility({ name: 't' })).toEqual(['model', 'app']);
    expect(toolVisibility({ name: 't', _meta: { ui: {} } })).toEqual([
      'model',
      'app',
    ]);
    expect(isAppVisibleTool({ name: 't' })).toBe(true);
  });

  it('uses the declared list', () => {
    expect(toolVisibility(launchTool)).toEqual(['app']);
    expect(
      isAppVisibleTool({ name: 't', _meta: { ui: { visibility: ['model'] } } }),
    ).toBe(false);
  });

  it('treats a ui value that is an array as not visible to anyone', () => {
    expect(toolVisibility({ name: 't', _meta: { ui: [] } })).toEqual([]);
    expect(isAppVisibleTool({ name: 't', _meta: { ui: [] } })).toBe(false);
  });

  it('treats a malformed list as not visible to the app', () => {
    expect(
      isAppVisibleTool({ name: 't', _meta: { ui: { visibility: 'app' } } }),
    ).toBe(false);
    expect(
      isAppVisibleTool({
        name: 't',
        _meta: { ui: { visibility: ['app', 'other'] } },
      }),
    ).toBe(false);
    expect(
      isAppVisibleTool({ name: 't', _meta: { ui: { visibility: [] } } }),
    ).toBe(false);
  });
});

describe('parseSpaceLaunchTool', () => {
  it('reads a launch tool', () => {
    expect(parseSpaceLaunchTool(launchTool)).toEqual({
      kind: 'launch',
      toolName: 'open_dashboard',
      manifestTool: 'dashboard_manifest',
      resourceUri: 'ui://example/dashboard',
    });
  });

  it('accepts a launch tool with the default visibility', () => {
    const tool = {
      ...launchTool,
      _meta: { ...launchTool._meta, ui: { resourceUri: 'ui://x/y' } },
    };
    expect(parseSpaceLaunchTool(tool)?.kind).toBe('launch');
  });

  it('returns null for a tool with no Space metadata', () => {
    expect(parseSpaceLaunchTool({ name: 'list_clients' })).toBeNull();
  });

  it('reports another version so the host can log it once', () => {
    const tool = {
      ...launchTool,
      _meta: {
        ...launchTool._meta,
        [SPACE_META_KEY]: { version: 2, manifestTool: 'm' },
      },
    };
    expect(parseSpaceLaunchTool(tool)).toEqual({
      kind: 'unsupported-version',
      toolName: 'open_dashboard',
    });
  });

  it.each([
    ['a resource that is not ui://', { ui: { resourceUri: 'https://x/y' } }],
    ['no resource', { ui: {} }],
    [
      'model-only visibility',
      { ui: { resourceUri: 'ui://x/y', visibility: ['model'] } },
    ],
    ['no manifest tool', { [SPACE_META_KEY]: { version: 1 } }],
    [
      'a manifest tool name with spaces',
      { [SPACE_META_KEY]: { version: 1, manifestTool: 'a b' } },
    ],
  ])('marks a tool with %s as invalid', (_label, patch) => {
    const tool = { ...launchTool, _meta: { ...launchTool._meta, ...patch } };
    expect(parseSpaceLaunchTool(tool)).toEqual({
      kind: 'invalid',
      toolName: 'open_dashboard',
    });
  });
});
