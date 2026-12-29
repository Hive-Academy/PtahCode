/**
 * Cross-check between the desktop tool registry in this library and the bot
 * host-deny list in `@ptah-extension/agent-sdk`. agent-sdk may not import this
 * library, so it keeps its own list of desktop tool names; this spec fails when
 * a desktop tool is registered here without being covered there.
 */
import 'reflect-metadata';
import {
  BOT_HOST_DENIED_MCP_BASE_NAMES,
  BOT_HOST_DENIED_TOOLS,
  isBotHostDeniedTool,
} from '@ptah-extension/agent-sdk';
import { DESKTOP_TOOL_NAMES } from './desktop-tools';

describe('bot host-deny coverage of desktop tools', () => {
  it('registers at least one desktop tool', () => {
    expect(DESKTOP_TOOL_NAMES.length).toBeGreaterThan(0);
  });

  it('denies every registered desktop tool for bot sessions, bare and with the mcp__ptah__ prefix', () => {
    const notDenied = DESKTOP_TOOL_NAMES.filter(
      (name) =>
        !isBotHostDeniedTool(name) ||
        !isBotHostDeniedTool(`mcp__ptah__${name}`),
    );
    expect(notDenied).toEqual([]);
  });

  it('lists every registered desktop tool by full name in the bot disallowedTools list', () => {
    const deniedBaseNames = new Set<string>(BOT_HOST_DENIED_MCP_BASE_NAMES);
    const deniedFullNames = new Set<string>(BOT_HOST_DENIED_TOOLS);
    const missing = DESKTOP_TOOL_NAMES.filter(
      (name) =>
        !deniedBaseNames.has(name) ||
        !deniedFullNames.has(`mcp__ptah__${name}`),
    );
    expect(missing).toEqual([]);
  });
});
