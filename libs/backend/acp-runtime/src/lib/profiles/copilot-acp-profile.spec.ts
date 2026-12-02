import { copilotAcpProfile } from './copilot-acp-profile';

describe('copilotAcpProfile', () => {
  const options = { workingDirectory: '/workspace path', mcp: [] };

  it('uses ACP stdio without preselecting a model, effort or approval mode', () => {
    expect(copilotAcpProfile.buildSpawn({ ...options, permission: 'yolo' })).toEqual({
      args: ['--acp'],
    });
    expect(copilotAcpProfile.sessionConfig?.({})).toEqual([]);
  });

  it('preserves standard authenticated HTTP MCP attachments', () => {
    const attachment = {
      type: 'http' as const,
      name: 'ptah',
      url: 'http://localhost/mcp',
      headers: [{ name: 'Authorization', value: 'Bearer synthetic-fixture' }],
    };
    expect(copilotAcpProfile.buildMcpServers(
      { ...options, mcp: [attachment] },
      { mcpCapabilities: { http: true } },
    )).toEqual([
      attachment,
    ]);
  });

  it('makes explicit model and effort selections binding', () => {
    expect(copilotAcpProfile.sessionConfig?.({ model: 'synthetic-model', reasoningEffort: 'high' }))
      .toEqual([
        { configId: 'model', value: 'synthetic-model', binding: true },
        { configId: 'thought_level', value: 'high', binding: true },
      ]);
  });
});
