import { Injector } from '@angular/core';
import { AgentStatsService } from '@ptah-extension/chat-execution-tree';
import {
  AgentMonitorStore,
  BackgroundAgentStore,
  BackgroundTaskStore,
  BatchedUpdateService,
  EventDeduplicationService,
  ExecutionTreeBuilderService,
  SessionManager,
  StreamingAccumulatorCore,
  type AccumulatorContext,
} from '@ptah-extension/chat-streaming';
import {
  createEmptyStreamingState,
  type StreamingState,
} from '@ptah-extension/chat-types';
import type {
  ExecutionNode,
  FlatStreamEventUnion,
} from '@ptah-extension/shared';
// These specs join the real backend projector to the real renderer pipeline,
// because invented ids hid a fault. Nx must not see the import as a dependency:
// the renderer build would then build the backend lib too. The `test` inputs in
// project.json name the lib instead.
/* eslint-disable @nx/enforce-module-boundaries */
// nx-ignore-next-line
import {
  createFlatStreamProjector,
  type ProviderSessionEvent,
} from '@ptah-extension/provider-session-contracts';
/* eslint-enable @nx/enforce-module-boundaries */

const TURN = 'turn';
const SESSION = 'session-1';

function sessionEvents(): ProviderSessionEvent[] {
  const base = {
    contextId: 'context',
    processGeneration: 1,
    turnId: TURN,
    sessionId: SESSION,
  };
  return [
    {
      ...base,
      sequence: 1,
      type: 'textDelta',
      itemId: 'before',
      delta: 'before',
    },
    {
      ...base,
      sequence: 2,
      type: 'steerInjected',
      clientMessageId: 'steer-1',
      text: 'next',
    },
    {
      ...base,
      sequence: 3,
      type: 'textDelta',
      itemId: 'after',
      delta: 'after',
    },
    {
      ...base,
      sequence: 4,
      type: 'textDelta',
      itemId: 'after',
      delta: ' live',
    },
  ];
}

/** The rows the backend sends for a turn that was steered once, per event. */
export function steeredTurnRows(): FlatStreamEventUnion[][] {
  let time = 1_000;
  const projector = createFlatStreamProjector({ now: () => ++time });
  return sessionEvents().map((event) => projector.project(event));
}

/** Run rows through the real accumulator and the real tree builder. */
export function renderRows(rows: readonly FlatStreamEventUnion[]): {
  readonly state: StreamingState;
  readonly trees: readonly ExecutionNode[];
} {
  // Text rows never reach these stores.
  const unused = [AgentMonitorStore, BatchedUpdateService, SessionManager].map(
    (provide) => ({ provide, useValue: {} }),
  );
  const injector = Injector.create({
    providers: [
      ...unused,
      { provide: AgentStatsService, deps: [] },
      { provide: BackgroundAgentStore, deps: [] },
      { provide: BackgroundTaskStore, deps: [] },
      { provide: EventDeduplicationService, deps: [] },
      { provide: StreamingAccumulatorCore, deps: [] },
      { provide: ExecutionTreeBuilderService, deps: [] },
    ],
  });
  const context: AccumulatorContext = {
    sessionManager: injector.get(SessionManager),
    deduplication: injector.get(EventDeduplicationService),
    batchedUpdate: injector.get(BatchedUpdateService),
    backgroundAgentStore: injector.get(BackgroundAgentStore),
    agentMonitorStore: injector.get(AgentMonitorStore),
  };
  const state = createEmptyStreamingState();
  const core = injector.get(StreamingAccumulatorCore);
  for (const row of rows) core.process(state, row, context);
  return {
    state,
    trees: injector.get(ExecutionTreeBuilderService).buildTree(state, 'tab'),
  };
}
