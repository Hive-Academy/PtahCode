/**
 * KimiAcpProfile — the spawn argv, the MCP entries and the identity fields.
 * The profile is documentation-derived, so the spec pins what it must NOT
 * send (flags, session config, extensions) as much as what it sends.
 */
import type { AcpSessionOptions } from '../acp-vendor-profile';
import { kimiAcpProfile } from './kimi-acp-profile';

function options(overrides: Partial<AcpSessionOptions> = {}): AcpSessionOptions {
  return { workingDirectory: '/workspace', mcp: [], ...overrides };
}

describe('kimiAcpProfile', () => {
  it('identifies the vendor and the terminal sign-in', () => {
    expect(kimiAcpProfile.vendor).toBe('kimi');
    expect(kimiAcpProfile.displayName).toBe('Kimi Code');
    expect(kimiAcpProfile.signInHint).toBe('run `kimi login`');
  });

  it('spawns the official ACP entry point with no other flag', () => {
    expect(kimiAcpProfile.buildSpawn(options()).args).toEqual(['acp']);
  });

  it('keeps the argv the same for every permission mode', () => {
    for (const permission of ['plan', 'ask', 'auto-edit', 'yolo'] as const) {
      const spec = kimiAcpProfile.buildSpawn(options({ permission }));
      expect(spec.args).toEqual(['acp']);
      expect(spec.env).toBeUndefined();
    }
  });

  it('maps each MCP attachment to an ACP server entry with its name', () => {
    const servers = kimiAcpProfile.buildMcpServers(
      options({
        mcp: [
          {
            name: 'ptah',
            url: 'http://127.0.0.1:5123/mcp',
            headers: [{ name: 'Authorization', value: 'Bearer lane-token' }],
          },
        ],
      }),
    );

    expect(servers).toHaveLength(1);
    expect(servers[0]).toMatchObject({
      name: 'ptah',
      url: 'http://127.0.0.1:5123/mcp',
    });
  });

  it('sends no MCP entry when the lane has no attachment', () => {
    expect(kimiAcpProfile.buildMcpServers(options())).toEqual([]);
  });

  it('declares no unverified vendor surface beyond the model config option', () => {
    expect(kimiAcpProfile.extensions).toBeUndefined();
    expect(kimiAcpProfile.describeError).toBeUndefined();
  });

  describe('sessionConfig', () => {
    const sessionConfig = kimiAcpProfile.sessionConfig;
    if (!sessionConfig) throw new Error('kimiAcpProfile.sessionConfig missing');

    it('sets the model as a binding config entry (#1587)', () => {
      expect(sessionConfig({ model: 'kimi-code/k3.1-pro' })).toEqual([
        { configId: 'model', value: 'kimi-code/k3.1-pro', binding: true },
      ]);
    });

    it('applies nothing when no model is set', () => {
      expect(sessionConfig({})).toEqual([]);
      expect(sessionConfig({ reasoningEffort: 'high' })).toEqual([]);
    });
  });
});
