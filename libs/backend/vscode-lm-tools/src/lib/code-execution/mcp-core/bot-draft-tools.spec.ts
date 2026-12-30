import {
  BOT_DRAFT_TOOL_NAMES,
  BotDraftStatusToolArgsSchema,
  BotGetToolArgsSchema,
  BotListToolArgsSchema,
  BotProposeToolArgsSchema,
  BotProposeUpdateToolArgsSchema,
} from '@ptah-extension/shared';
import {
  BOT_DRAFT_PROPOSAL_BOUNDARY_NOTE,
  BOT_DRAFT_SECTION_1_RULE,
  BOT_DRAFT_STATUS_TOOL_NAME,
  BOT_GET_TOOL_NAME,
  BOT_LIST_TOOL_NAME,
  BOT_PROPOSE_TOOL_NAME,
  BOT_PROPOSE_UPDATE_TOOL_NAME,
  buildBotDraftStatusTool,
  buildBotDraftTools,
  buildBotGetTool,
  buildBotListTool,
  buildBotProposeTool,
  buildBotProposeUpdateTool,
  isBotDraftTool,
} from './bot-draft-tools';

const RE2_NON_PORTABLE =
  /\(\?(?:[=!]|<[=!]|>)|\\(?:[1-9]|k<|[pP]\{[^}]*=)|(?:[?*+]|\{\d+(?:,\d*)?\})\+/;

function collectPatterns(
  node: unknown,
  at: string,
  found: Array<{ path: string; pattern: string }>,
): void {
  if (Array.isArray(node)) {
    node.forEach((child, index) =>
      collectPatterns(child, `${at}[${index}]`, found),
    );
    return;
  }
  if (node === null || typeof node !== 'object') return;
  for (const [key, child] of Object.entries(node)) {
    if (key === 'pattern' && typeof child === 'string') {
      found.push({ path: `${at}.pattern`, pattern: child });
    } else {
      collectPatterns(child, `${at}.${key}`, found);
    }
  }
}

describe('bot-draft-tools', () => {
  it('defines the five BOT_DRAFT_TOOL_NAMES in canonical order and identifies them', () => {
    expect(BOT_DRAFT_TOOL_NAMES).toEqual([
      BOT_LIST_TOOL_NAME,
      BOT_GET_TOOL_NAME,
      BOT_PROPOSE_TOOL_NAME,
      BOT_PROPOSE_UPDATE_TOOL_NAME,
      BOT_DRAFT_STATUS_TOOL_NAME,
    ]);
    for (const name of BOT_DRAFT_TOOL_NAMES) {
      expect(isBotDraftTool(name)).toBe(true);
    }
    expect(isBotDraftTool('ptah_agent_list')).toBe(false);
    expect(isBotDraftTool('ptah_bot_create')).toBe(false);
    expect(isBotDraftTool('')).toBe(false);
  });

  it('builds all five tools with design section 1 rule and proposal boundary note', () => {
    const tools = buildBotDraftTools();
    expect(tools).toHaveLength(5);
    expect(tools.map((t) => t.name)).toEqual([...BOT_DRAFT_TOOL_NAMES]);

    for (const tool of tools) {
      expect(tool.description).toContain(BOT_DRAFT_SECTION_1_RULE);
      expect(tool.description).toContain(
        'You propose; the user creates. Never say that a bot exists before ptah_bot_draft_status returns created.',
      );
      expect(tool.description).toContain(BOT_DRAFT_PROPOSAL_BOUNDARY_NOTE);
      expect(tool.description).toContain('Skill');
      expect(tool.description).toContain('Subagent');
      expect(tool.description).toContain('Bot');
      expect(tool.description).toContain('ptah_bot_list');
      expect(tool.inputSchema.type).toBe('object');
      expect(tool.inputSchema.additionalProperties).toBe(false);
    }

    expect(buildBotListTool().annotations).toEqual({ readOnlyHint: true });
    expect(buildBotGetTool().annotations).toEqual({ readOnlyHint: true });
    expect(buildBotProposeTool().annotations).toEqual({
      destructiveHint: false,
    });
    expect(buildBotProposeUpdateTool().annotations).toEqual({
      destructiveHint: false,
    });
    expect(buildBotDraftStatusTool().annotations).toEqual({
      readOnlyHint: true,
    });
  });

  it('emits JSON schemas matching the shared zod argument schemas and RE2-portable patterns', () => {
    const byName = new Map(buildBotDraftTools().map((t) => [t.name, t]));

    const listSchema = byName.get(BOT_LIST_TOOL_NAME)?.inputSchema;
    expect(Object.keys(listSchema?.properties ?? {}).sort()).toEqual([
      'scopeFilter',
      'search',
    ]);
    expect(listSchema?.required ?? []).toEqual([]);

    const getSchema = byName.get(BOT_GET_TOOL_NAME)?.inputSchema;
    expect(Object.keys(getSchema?.properties ?? {})).toEqual(['id']);
    expect(getSchema?.required).toEqual(['id']);

    const proposeSchema = byName.get(BOT_PROPOSE_TOOL_NAME)?.inputSchema;
    expect(Object.keys(proposeSchema?.properties ?? {}).sort()).toEqual([
      'clientKey',
      'draft',
    ]);
    expect(proposeSchema?.required).toEqual(['draft']);
    const draftProp = proposeSchema?.properties?.['draft'] as
      | {
          properties?: Record<string, unknown>;
          required?: string[];
          additionalProperties?: boolean;
        }
      | undefined;
    expect(draftProp?.additionalProperties).toBe(false);
    expect(draftProp?.required).toEqual(['name', 'whyBot', 'instructions']);
    expect(Object.keys(draftProp?.properties ?? {}).sort()).toEqual([
      'approvalMode',
      'description',
      'instructions',
      'memory',
      'name',
      'runtime',
      'scope',
      'skills',
      'toolRequirements',
      'triggerNotes',
      'whyBot',
    ]);

    const updateSchema = byName.get(BOT_PROPOSE_UPDATE_TOOL_NAME)?.inputSchema;
    expect(Object.keys(updateSchema?.properties ?? {}).sort()).toEqual([
      'botId',
      'changes',
      'clientKey',
      'expectedRevision',
      'rationale',
    ]);
    expect(updateSchema?.required).toEqual([
      'botId',
      'expectedRevision',
      'changes',
      'rationale',
    ]);

    const statusSchema = byName.get(BOT_DRAFT_STATUS_TOOL_NAME)?.inputSchema;
    expect(Object.keys(statusSchema?.properties ?? {})).toEqual(['draftId']);
    expect(statusSchema?.required).toEqual(['draftId']);

    // Verify all patterns across all 5 schemas are RE2-portable.
    for (const tool of buildBotDraftTools()) {
      const patterns: Array<{ path: string; pattern: string }> = [];
      collectPatterns(tool.inputSchema, 'inputSchema', patterns);
      for (const { path, pattern } of patterns) {
        expect({
          tool: tool.name,
          path,
          portable: !RE2_NON_PORTABLE.test(pattern),
        }).toEqual({
          tool: tool.name,
          path,
          portable: true,
        });
      }
    }

    // Verify zod schemas themselves are exported and match strict input rules.
    expect(BotListToolArgsSchema.safeParse({}).success).toBe(true);
    expect(BotGetToolArgsSchema.safeParse({}).success).toBe(false);
    expect(BotDraftStatusToolArgsSchema.safeParse({}).success).toBe(false);
    expect(BotProposeToolArgsSchema.safeParse({}).success).toBe(false);
    expect(BotProposeUpdateToolArgsSchema.safeParse({}).success).toBe(false);
  });
});
