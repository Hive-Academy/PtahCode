import type { PermissionLevel } from '@ptah-extension/shared';
import { AUTO_EDIT_TOOLS, SAFE_TOOLS } from './permission-tool-classifier';

// The interactive handler also auto-approves state changes such as TaskStop.
// Only known reads can inherit that shortcut across a delegation boundary.
const SAFE_READS = new Set([
  'Read',
  'Grep',
  'Glob',
  'ListMcpResources',
  'ReadMcpResource',
  'TaskOutput',
  'TaskList',
  'TaskGet',
  'ToolSearch',
]);

export function classifyToolAtLevel(
  level: PermissionLevel,
  toolName: string,
  _toolInput?: unknown,
): 'allow' | 'ask' | 'deny' {
  switch (level) {
    case 'yolo':
      return 'allow';
    case 'auto-edit':
    case 'ask':
    case 'plan':
      if (SAFE_READS.has(toolName) && SAFE_TOOLS.includes(toolName)) {
        return 'allow';
      }
      if (level === 'plan') return 'deny';
      return level === 'auto-edit' && AUTO_EDIT_TOOLS.includes(toolName)
        ? 'allow'
        : 'ask';
    default:
      return 'deny';
  }
}
