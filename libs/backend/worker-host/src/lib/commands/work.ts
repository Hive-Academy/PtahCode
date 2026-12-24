import { randomUUID } from 'node:crypto';
import type { WorkerPaths } from '@ptah-extension/worker-runtime';
import type {
  Admin2,
  Card,
  Id,
  Receipt,
  Work,
  WorkPage,
} from '@ptah-extension/worker-protocol';
import { withOperator, type Operator } from './admin-client';

const MAX_WORK_LIST_PAGES = 256;
const DEFAULT_OPERATOR_CONTROLLER = 'operator';

export type OperatorPendingPrompt =
  | {
      readonly requestId: Id;
      readonly kind: 'permission';
      readonly deadline: number | null;
      readonly cause: Card['cause'];
      readonly tool: string;
      readonly always: boolean;
    }
  | {
      readonly requestId: Id;
      readonly kind: 'question';
      readonly deadline: number | null;
      readonly cause: Card['cause'];
      readonly questionCount: number;
      readonly answerable: boolean;
    };

export interface OperatorWorkItem extends Work {
  readonly pendingPrompts: readonly OperatorPendingPrompt[];
}

export interface WorkListResult {
  readonly epoch: WorkPage['epoch'];
  readonly revision: number;
  readonly items: readonly OperatorWorkItem[];
}

export interface WorkStopInput {
  readonly workspaceId: string;
  readonly workId: string;
  readonly generation: number;
  /** Only set on an explicit local operator `--force` request. */
  readonly force?: boolean;
  readonly operationId?: string;
  readonly controllerId?: string;
}

function summarizePendingPrompt(card: Card): OperatorPendingPrompt {
  if (card.kind === 'permission') {
    return {
      requestId: card.requestId,
      kind: 'permission',
      deadline: card.deadline,
      cause: card.cause,
      tool: card.tool,
      always: card.always,
    };
  }
  return {
    requestId: card.requestId,
    kind: 'question',
    deadline: card.deadline,
    cause: card.cause,
    questionCount: card.questions.length,
    answerable: card.answerable,
  };
}

/**
 * Formats one work snapshot for local operator output, keeping exact IDs,
 * background stop ownership, and pending prompt summaries.
 */
export function formatOperatorWork(work: Work): OperatorWorkItem {
  const pendingPrompts = work.cards
    .filter((card) => card.outcome === null)
    .map(summarizePendingPrompt);
  return {
    ...work,
    pendingPrompts,
  };
}

/**
 * Fetches every page of `admin.work.list` on one authenticated local operator
 * connection so socket-local continuation cursors stay valid.
 */
export async function listWork(operator: Operator): Promise<WorkListResult> {
  let page = await operator('admin.work.list', {});
  const items: OperatorWorkItem[] = page.items.map(formatOperatorWork);
  let pages = 1;
  while (page.next !== null) {
    if (++pages > MAX_WORK_LIST_PAGES)
      throw new Error('Work list pagination exceeded limit');
    page = await operator('admin.work.list', { cursor: page.next });
    items.push(...page.items.map(formatOperatorWork));
  }
  return {
    epoch: page.epoch,
    revision: page.revision,
    items,
  };
}

export async function workListCommand(
  paths: WorkerPaths,
): Promise<WorkListResult> {
  return withOperator(paths, listWork);
}

/**
 * Sends an exact-target `admin.work.stop` over the local operator channel.
 * Never sets `force` unless explicitly requested with `input.force === true`.
 */
export async function stopWork(
  operator: Operator,
  input: WorkStopInput,
): Promise<Receipt> {
  const { IdSchema } = await import('@ptah-extension/worker-protocol');
  const workspaceId = IdSchema.safeParse(input.workspaceId);
  if (!workspaceId.success) throw new Error('Invalid workspace ID');
  const workId = IdSchema.safeParse(input.workId);
  if (!workId.success) throw new Error('Invalid work ID');
  if (
    !Number.isInteger(input.generation) ||
    input.generation < 0 ||
    !Number.isSafeInteger(input.generation)
  )
    throw new Error('generation must be a non-negative integer');
  const controllerId = IdSchema.safeParse(
    input.controllerId ?? DEFAULT_OPERATOR_CONTROLLER,
  );
  if (!controllerId.success) throw new Error('Invalid controller ID');
  const operationId = IdSchema.safeParse(input.operationId ?? randomUUID());
  if (!operationId.success) throw new Error('Invalid operation ID');

  const params: Admin2['admin.work.stop'][0] = {
    controllerId: controllerId.data,
    operationId: operationId.data,
    workspaceId: workspaceId.data,
    workId: workId.data,
    generation: input.generation,
    ...(input.force === true ? { force: true } : {}),
  };
  return operator('admin.work.stop', params);
}

export async function workStopCommand(
  paths: WorkerPaths,
  input: WorkStopInput,
): Promise<Receipt> {
  return withOperator(paths, (operator) => stopWork(operator, input));
}
