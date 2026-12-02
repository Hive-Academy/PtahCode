import type { SDKMessage } from '../../types/sdk-types/claude-sdk.types';
import type { SubagentToolStartPayload } from '../subagent-tool-start-callback-registry';

const MAX_PENDING_STARTS = 512;

export class SubagentStartTap {
  private readonly pending = new Set<string>();

  constructor(
    private readonly workspaceRoot: string | undefined,
    private readonly emit: (payload: SubagentToolStartPayload) => void,
  ) {}

  observe(message: SDKMessage): void {
    if (message.type === 'assistant') {
      for (const block of message.message.content) {
        if (block.type !== 'tool_use' || (block.name !== 'Agent' && block.name !== 'Task')) continue;
        this.pending.add(block.id);
        const oldest = this.pending.values().next().value;
        if (this.pending.size > MAX_PENDING_STARTS && oldest !== undefined) this.pending.delete(oldest);
      }
      return;
    }
    if (message.type !== 'system' || message.subtype !== 'task_started') return;
    const toolUseId = message.tool_use_id;
    if (!toolUseId || !this.pending.delete(toolUseId) || !this.workspaceRoot) return;
    this.emit({
      toolUseId,
      sessionId: message.session_id,
      workspaceRoot: this.workspaceRoot,
      timestamp: Date.now(),
    });
  }

  clear(): void {
    this.pending.clear();
  }
}
