import { SYSTEM_CLI_TYPES } from '@ptah-extension/shared';
import { createMockLogger } from '@ptah-extension/shared/testing';
import type { Logger } from '@ptah-extension/vscode-core';
import { CodexAppServerLaneAdapter } from './cli-adapters/codex/codex-app-server-lane.adapter';
import { CliDetectionService } from './cli-detection.service';
import { laneMcpTokenCapability, laneMcpUsesSdkAssembly } from './lane-mcp-token-rule';

describe('lane MCP token rule', () => {
  const logger = createMockLogger() as unknown as Logger;
  const registry = new CliDetectionService(
    logger,
    {} as ConstructorParameters<typeof CliDetectionService>[1],
    {} as ConstructorParameters<typeof CliDetectionService>[2],
    {} as ConstructorParameters<typeof CliDetectionService>[3],
    null,
    {
      create: () => new CodexAppServerLaneAdapter(
        {} as ConstructorParameters<typeof CodexAppServerLaneAdapter>[0],
        {} as ConstructorParameters<typeof CodexAppServerLaneAdapter>[1],
        {} as ConstructorParameters<typeof CodexAppServerLaneAdapter>[2],
        logger,
      ),
      // Both registrations use the Codex MCP implementation.
      createApi() {
        return Object.assign(this.create(), { name: 'codex-api' as const });
      },
    },
  );

  it('issues the same privileged capability to both Codex lanes', () => {
    expect(laneMcpTokenCapability('codex-api')).toBe('privileged');
    expect(laneMcpTokenCapability('codex-api')).toBe(laneMcpTokenCapability('codex'));
  });

  it.each(['codex', 'codex-api', 'antigravity', 'copilot', 'kimi', 'opencode', 'cursor', 'grok'] as const)(
    'restricts the %s token to lane-report in plan mode',
    (cli) => {
      expect(laneMcpTokenCapability(cli, 'plan')).toBe('lane-report');
      for (const permission of [undefined, 'ask', 'auto-edit', 'yolo'] as const) {
        expect(laneMcpTokenCapability(cli, permission)).toBe('privileged');
      }
    },
  );

  it.each(['claude', 'ptah-cli', 'pi'] as const)('issues no manager token for %s in plan mode', (cli) => {
    expect(laneMcpTokenCapability(cli, 'plan')).toBeNull();
  });

  const sdkOwned = ['claude', 'ptah-cli'] as const;
  it.each(sdkOwned)('leaves %s credential issuance to SDK assembly', (cli) => {
    expect(laneMcpUsesSdkAssembly(cli)).toBe(true);
    expect(laneMcpTokenCapability(cli)).toBeNull();
  });

  it.each(SYSTEM_CLI_TYPES.filter((cli) => cli !== 'claude'))(
    'matches MCP support for the registered %s adapter',
    (cli) => {
      const adapter = registry.getAdapter(cli);
      expect(adapter).toBeDefined();
      expect(laneMcpUsesSdkAssembly(cli)).toBe(false);
      expect(laneMcpTokenCapability(cli)).toBe(
        adapter?.supportsMcp === true ? 'privileged' : null,
      );
    },
  );
});
