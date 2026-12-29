import {
  PROJECT_STATE_ARRAY_KEYS,
  PROJECT_STATE_OPTIONAL_LIST_KEYS,
  PROJECT_STATE_TOOL_NAME,
} from '@ptah-extension/shared';

import type { MCPToolDefinition } from '../types';

export { PROJECT_STATE_TOOL_NAME };

/** Same lists the shared update schema accepts, so the two cannot drift. */
const LIST_KEYS = [
  ...PROJECT_STATE_ARRAY_KEYS,
  ...PROJECT_STATE_OPTIONAL_LIST_KEYS,
] as const;

/**
 * The tool takes no path and no workspace: the host builds the path from the
 * calling session's own workspace. The input schema stays short on purpose
 * (this tool is eager, so it is sent with every turn); the host validates the
 * full shape with the shared zod schema.
 */
export function buildProjectStateUpdateTool(): MCPToolDefinition {
  return {
    name: PROJECT_STATE_TOOL_NAME,
    description:
      'Read or patch the New Project page file (.ptah/project-state.json). With no set, upsert ' +
      'or remove it reads: read "digest" (default), "full" or one list name. A patch merges by ' +
      'item id: a new id needs the full item, a known id merges the given keys; remove lists ids. ' +
      `Lists: ${LIST_KEYS.join(', ')}. ` +
      'baseRevision is optional; when given it must match the file revision, 0 creates a missing ' +
      'or corrupt file. The host checks the result, writes it and updates the page. Replies are ' +
      'short; errors list "path: message" lines. Shown only in the Ptah desktop app.',
    inputSchema: {
      type: 'object',
      properties: {
        baseRevision: { type: 'integer', minimum: 0 },
        read: { type: 'string', enum: ['digest', 'full', ...LIST_KEYS] },
        set: { type: 'object' },
        upsert: {
          type: 'object',
          description:
            'List name to an array of items, e.g. {"facts":[{"id":"goal",...}]}.',
        },
        remove: {
          type: 'object',
          description: 'List name to an array of item ids.',
        },
      },
      additionalProperties: false,
    },
    annotations: { destructiveHint: false },
  };
}
