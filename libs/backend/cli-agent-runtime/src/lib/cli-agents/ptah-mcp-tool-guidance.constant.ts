export const DEFAULT_PTAH_MCP_DISPLAY_NAME = 'ptah';

// The interactive session contract uses the fixed host server name.
export const PTAH_MCP_TOOL_GUIDANCE =
  `The host attaches an MCP server named \`${DEFAULT_PTAH_MCP_DISPLAY_NAME}\` with the tools \`ptah_agent_report\`, ` +
  '`ptah_agent_list`, `ptah_agent_spawn` and `ptah_agent_message`. Call the exact ' +
  'tool identifier your tool list shows for that server. It can be bare, ' +
  'server-prefixed, or reachable only through an MCP search or call tool; in ' +
  `that case use server \`${DEFAULT_PTAH_MCP_DISPLAY_NAME}\` and the identifier the search returns. Do not ` +
  `invent prefixes. If no connected server is named \`${DEFAULT_PTAH_MCP_DISPLAY_NAME}\`, put your report ` +
  'in your final message instead and continue the task.';

export function renderLaneMcpToolGuidance(displayName: string): string {
  return `The host attaches the Ptah MCP server as \`${displayName}\`. Match any Ptah tool by the suffix of its listed name (such as \`ptah_agent_report\`, \`ptah_agent_list\`, \`ptah_agent_spawn\` or \`ptah_agent_message\`), regardless of prefix. Call the exact listed name; search that server for deferred tools. If no tool ending in \`ptah_agent_report\` is listed, put your report in your final message instead.`;
}
