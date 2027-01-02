import 'reflect-metadata';
import {
  DESKTOP_GRANT_REFUSED_TOOLS,
  DesktopApprovalGuard,
} from '@ptah-extension/vscode-core';
import { buildToolDefinitions } from './effective-tool-list';
import { BOT_DRAFT_TOOL_NAMES } from './bot-draft-tools';
import { DESKTOP_TOOL_NAMES } from './desktop-tools';
import { APPS_ONLY_TOOL_NAMES } from './mcp-tool-profile';
import { MCP_MVP_TOOL_NAMES } from '../mcp-stdio/tool-builders';
import {
  DESKTOP_GRANT_ALLOWED_TOOL_NAMES,
  DESKTOP_GRANT_STDIO_TOOL_GUARD_NAMES,
  DESKTOP_GRANT_STDIO_TOOL_POLICY,
  DESKTOP_GRANT_TOOL_POLICY,
  isClassifiedDesktopGrantTool,
} from './desktop-grant-tool-policy';

/** Every tool name the in-process server can list. */
function definedToolNames(): string[] {
  const names = buildToolDefinitions({
    hasIDECapabilities: true,
    desktopControlEnabled: true,
  }).map((tool) => tool.name);
  // Listed only for native callers with enabled skills; the bot draft
  // tools are listed by the dispatcher beside the definitions.
  return [
    ...new Set([...names, 'ptah_skill_read', ...BOT_DRAFT_TOOL_NAMES]),
  ].sort();
}

function activeGuard(): DesktopApprovalGuard {
  const guard = new DesktopApprovalGuard();
  guard.bindGrantActivity(() => true);
  return guard;
}

describe('desktop grant tool policy', () => {
  it('has a class for each defined tool and no class for a tool that is not defined', () => {
    expect(Object.keys(DESKTOP_GRANT_TOOL_POLICY).sort()).toEqual(
      definedToolNames(),
    );
  });

  it('covers execute_code, approval_prompt, the space, apps-only and desktop tools', () => {
    for (const name of [
      'execute_code',
      'approval_prompt',
      'ptah_space_get_state',
      'ptah_space_navigate',
      ...APPS_ONLY_TOOL_NAMES,
      ...DESKTOP_TOOL_NAMES,
    ]) {
      expect(isClassifiedDesktopGrantTool(name)).toBe(true);
    }
  });

  it('allows each desktop tool: the grant holder uses them', () => {
    for (const name of DESKTOP_TOOL_NAMES) {
      expect(DESKTOP_GRANT_TOOL_POLICY[name]).toBe('allowed');
    }
  });

  it('takes the refused tools and their kinds from the guard alone', () => {
    const refused = Object.entries(DESKTOP_GRANT_TOOL_POLICY).filter(
      ([, toolClass]) => toolClass !== 'allowed',
    );
    expect(Object.fromEntries(refused)).toEqual({
      ...DESKTOP_GRANT_REFUSED_TOOLS,
    });
    const allowed = new Set(DESKTOP_GRANT_ALLOWED_TOOL_NAMES);
    expect(allowed.size).toBe(DESKTOP_GRANT_ALLOWED_TOOL_NAMES.length);
    expect(
      Object.keys(DESKTOP_GRANT_REFUSED_TOOLS).filter((name) =>
        allowed.has(name),
      ),
    ).toEqual([]);
  });

  it('refuses each refused tool and no allowed tool during a grant', () => {
    const guard = activeGuard();
    for (const [name, toolClass] of Object.entries(DESKTOP_GRANT_TOOL_POLICY)) {
      if (toolClass === 'allowed') {
        expect(() => guard.assert(name, {})).not.toThrow();
      } else {
        expect(() => guard.assert(name, {})).toThrow(
          expect.objectContaining({ errorCode: 'DESKTOP_GRANT_ACTIVE' }),
        );
      }
    }
  });

  it('allows the bot reads and refuses the bot proposals during a grant', () => {
    const guard = activeGuard();
    for (const name of [
      'ptah_bot_list',
      'ptah_bot_get',
      'ptah_bot_draft_status',
    ]) {
      expect(DESKTOP_GRANT_TOOL_POLICY[name]).toBe('allowed');
      expect(() => guard.assert(name, {})).not.toThrow();
    }
    for (const name of ['ptah_bot_propose', 'ptah_bot_propose_update']) {
      expect(DESKTOP_GRANT_TOOL_POLICY[name]).toBe('approval');
      expect(() => guard.assert(name, {})).toThrow(
        expect.objectContaining({ errorCode: 'DESKTOP_GRANT_ACTIVE' }),
      );
    }
  });

  it('has no class for a name outside the record', () => {
    for (const name of ['ptah_tool_without_class', 'server__tool', '']) {
      expect(isClassifiedDesktopGrantTool(name)).toBe(false);
    }
    expect(isClassifiedDesktopGrantTool('toString')).toBe(false);
  });
});

describe('desktop grant tool policy of the stdio server', () => {
  it('has a class for each stdio tool, the class of its in-process name', () => {
    expect(Object.keys(DESKTOP_GRANT_STDIO_TOOL_POLICY).sort()).toEqual(
      [...MCP_MVP_TOOL_NAMES].sort(),
    );
    for (const [name, guardName] of Object.entries(
      DESKTOP_GRANT_STDIO_TOOL_GUARD_NAMES,
    )) {
      expect(isClassifiedDesktopGrantTool(guardName)).toBe(true);
      expect(
        DESKTOP_GRANT_STDIO_TOOL_POLICY[
          name as keyof typeof DESKTOP_GRANT_STDIO_TOOL_POLICY
        ],
      ).toBe(DESKTOP_GRANT_TOOL_POLICY[guardName]);
    }
  });

  it('refuses exactly the stdio tools that the stdio server guards', () => {
    // `handleToolsCall` checks each call by its guard name, and the
    // dispatcher checks `agent_spawn` and `agent_message` once more.
    const refused = Object.entries(DESKTOP_GRANT_STDIO_TOOL_POLICY)
      .filter(([, toolClass]) => toolClass !== 'allowed')
      .map(([name]) => name)
      .sort();
    expect(refused).toEqual(['agent_message', 'agent_spawn', 'session_submit']);
  });
});
