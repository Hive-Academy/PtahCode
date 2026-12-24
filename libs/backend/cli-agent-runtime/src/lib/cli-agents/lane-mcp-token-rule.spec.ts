import { SYSTEM_CLI_TYPES, type CliType } from '@ptah-extension/shared';
import { createMockLogger } from '@ptah-extension/shared/testing';
import type { Logger } from '@ptah-extension/vscode-core';
import { CodexAppServerLaneAdapter } from './cli-adapters/codex/codex-app-server-lane.adapter';
import { CliDetectionService } from './cli-detection.service';
import { laneMcpTokenCapability, laneMcpUsesSdkAssembly, limitedChildLaneRefusal } from './lane-mcp-token-rule';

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

  it.each(['codex', 'kimi', 'antigravity'] as const)(
    'gives a %s lane of a limited child the report capability',
    (cli) => {
      expect(laneMcpTokenCapability(cli, 'ask', true)).toBe('lane-report');
      expect(laneMcpTokenCapability(cli, 'auto-edit', true)).toBe('lane-report');
      expect(laneMcpTokenCapability(cli, 'ask', false)).toBe('privileged');
      expect(laneMcpTokenCapability(cli, 'ask')).toBe('privileged');
    },
  );

  it.each(['claude', 'ptah-cli'] as const)('issues no manager token for %s of a limited child', (cli) => {
    expect(laneMcpTokenCapability(cli, 'ask', true)).toBeNull();
  });

  const ALL_LANES: readonly CliType[] = [...SYSTEM_CLI_TYPES, 'ptah-cli'];
  const OTHER_LANES = ALL_LANES.filter((cli) => cli !== 'claude');
  const LIMITED_LEVELS = ['ask', 'auto-edit', 'plan'] as const;

  it.each(OTHER_LANES.flatMap((cli) => LIMITED_LEVELS.map((level) => [cli, level] as const)))(
    'refuses a %s lane at %s for a limited child, with a code and a remedy',
    (cli, level) => {
      const message = limitedChildLaneRefusal(cli, true, level);
      expect(message).toContain('[limited-child-lane-refused]');
      expect(message).toContain('permission level of the child');
      expect(message).toContain('run the parent session in yolo');
    },
  );

  it.each(OTHER_LANES)('refuses a %s lane of a limited child with no level named', (cli) => {
    expect(limitedChildLaneRefusal(cli, true)).toContain('[limited-child-lane-refused]');
  });

  it.each(LIMITED_LEVELS)('allows a Claude lane at %s for a limited child', (level) => {
    expect(limitedChildLaneRefusal('claude', true, level)).toBeUndefined();
  });

  it.each(ALL_LANES.flatMap((cli) => ([undefined, false] as const).map((flag) => [cli, flag] as const)))(
    'does not change a %s lane when the caller has no limit (%s)',
    (cli, flag) => {
      for (const level of [undefined, 'plan', 'ask', 'auto-edit', 'yolo'] as const) {
        expect(limitedChildLaneRefusal(cli, flag, level)).toBeUndefined();
      }
    },
  );

  it('refuses a lane type that is not in the table', () => {
    expect(limitedChildLaneRefusal('new-lane' as CliType, true, 'plan')).toContain('new-lane');
  });
});
