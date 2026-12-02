import type { TaskStatus } from '@ptah-extension/shared';

export interface TaskStatusTransition {
  readonly sessionId: string;
  readonly taskId: string;
  readonly workspaceRoot: string;
  readonly from: TaskStatus;
  readonly to: TaskStatus;
}

type Subscriber = (transition: TaskStatusTransition) => void;

export class TaskStatusTransitionRegistry {
  private readonly subscribers = new Set<Subscriber>();

  register(subscriber: Subscriber): () => void {
    this.subscribers.add(subscriber);
    return () => { this.subscribers.delete(subscriber); };
  }

  notify(transition: TaskStatusTransition): void {
    for (const subscriber of this.subscribers) {
      try {
        subscriber(transition);
      } catch {
        // Subscriber failures must not affect the committed tool result.
      }
    }
  }
}
