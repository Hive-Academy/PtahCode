import type { LivenessStatus } from '@ptah-extension/chat-state';
import type {
  SessionChildOutcomeKind,
  SessionTurnPhase,
} from '@ptah-extension/shared';
import type { CommandWorkState } from './command-center.store';

/** Shared mapping for monitored agents and sessions. */
export function workStateForStatus(status: string): CommandWorkState {
  switch (status) {
    case 'streaming':
    case 'resuming':
    case 'running':
    case 'background':
      return 'running';
    case 'pending':
    case 'draft':
      return 'queued';
    case 'fresh':
    case 'switching':
      return 'starting';
    case 'paused':
    case 'awaiting-background':
      return 'awaiting input';
    case 'loaded':
    case 'sleeping':
      return 'idle';
    case 'completed':
      return 'completed';
    case 'failed':
    case 'timeout':
      return 'failed';
    case 'killed':
    case 'stopped':
      return 'cancelled';
    default:
      return 'unknown';
  }
}

export function workStateForLiveness(status: LivenessStatus): CommandWorkState {
  switch (status) {
    case 'streaming':
      return 'running';
    case 'awaiting-background':
      return 'awaiting input';
    case 'idle':
    case 'failed':
      return status;
  }
}

export function workStateForTurnPhase(
  phase: SessionTurnPhase,
): CommandWorkState {
  switch (phase) {
    case 'generating':
      return 'running';
    case 'awaiting-background':
      return 'awaiting input';
    case 'sleeping':
    case 'idle':
      return 'idle';
    case 'failed':
      return 'failed';
  }
}

export function workStateForChildOutcome(
  kind: SessionChildOutcomeKind | undefined,
): CommandWorkState | undefined {
  switch (kind) {
    case 'completed':
    case 'handed-off':
      return 'completed';
    case 'stopped':
      return 'cancelled';
    case 'interrupted':
    case 'failed':
    case 'timed-out':
      return 'failed';
    case 'unknown':
    case undefined:
      return undefined;
  }
}
