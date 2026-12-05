import { renderLaneToolTable } from '@ptah-extension/shared';

/** Native chat runtimes do not receive the Claude SDK's core prompt. */
export const PTAH_NATIVE_TOOL_POLICY = [
  'Ptah workspace tools: inspect your available tool catalog for ptah_* tools before workspace reads, search, listings or diagnostics. A deferred tool is available after discovery.',
  'When a matching Ptah tool is listed, call it first. Use a native equivalent only after the Ptah call fails or finds nothing. If the Ptah catalog is still connecting, retry discovery once before falling back. State which tool failed or that the catalog was unavailable.',
  'Use only tools actually listed for this session. For a separate worktree, pass its absolute path as workspaceRoot to Ptah read and search tools.',
  renderLaneToolTable(),
].join('\n\n');
