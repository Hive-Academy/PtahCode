/**
 * Port for a scheduled run (cron) to clamp its model to the user's routing
 * rules (TASK_2026_2430, item 5). Clamps down only.
 */
export interface ScheduledModelCapResult {
  readonly model: string;
  readonly capped: boolean;
}

export interface ScheduledModelCapPort {
  capModel(
    model: string,
    workspaceRoot?: string,
  ): Promise<ScheduledModelCapResult>;
}
