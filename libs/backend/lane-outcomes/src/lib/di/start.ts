import type { EventEmitter } from 'node:events';
import type { DependencyContainer } from 'tsyringe';
import type { AgentProcessInfo } from '@ptah-extension/shared';
import { PLATFORM_TOKENS, type IPlatformInfo } from '@ptah-extension/platform-core';
import {
  SDK_TOKENS,
  type SdkAdapterEvents,
  type SubagentStopCallbackRegistry,
} from '@ptah-extension/agent-sdk';
import { subscribeRoutingBypass } from '../bypass/subscribe-routing-bypass';
import type { RoutingBypassRecorder } from '../bypass/routing-bypass-recorder.service';
import { LaneOutcomeRecorder } from '../lane-outcome-recorder.service';
import type { LaneOutcomeLogger } from '../lane-outcome-logger';
import { OutcomeWritePipeline } from '../write/outcome-write-pipeline';
import { LANE_OUTCOME_PIPELINE, registerLaneOutcomeServices } from './register';
import { LANE_OUTCOME_TOKENS } from './tokens';

/**
 * Longest a host's shutdown waits for the lane-outcomes drain. The drain runs
 * after the agents are reaped (their exits stage outcome writes) and before
 * persistence closes, so every host's quit path waits on it; a stuck write
 * must not hold the quit. Ops still queued when it expires are not lost: the
 * pipeline moves them to its KV journal and replays them on the next start.
 * Owned here, not by the hosts, so VS Code, Electron and the CLI share one
 * number and one timeout.
 */
export const LANE_OUTCOME_DRAIN_BUDGET_MS = 2000;

/**
 * What {@link startAndRegisterLaneOutcomes} registers under
 * `LANE_OUTCOME_TOKENS.DISPOSER`. A host's shutdown calls `dispose()` and
 * nothing else.
 */
export interface LaneOutcomesDisposer {
  /**
   * Unsubscribe the SDK callbacks, then drain pending writes. Settles within
   * {@link LANE_OUTCOME_DRAIN_BUDGET_MS} and never rejects: a timeout or a
   * failed drain is logged and shutdown continues.
   */
  dispose(): Promise<void>;
}

function asError(error: unknown): Error {
  return error instanceof Error ? error : new Error(String(error));
}

/**
 * A shutdown-path warning. The disposer promises never to reject, so a
 * logger that throws (a closed sink during quit) must not turn a logged
 * drain failure into a rejected `dispose()` that skips the host's later
 * teardown steps.
 */
function warnDuringShutdown(
  logger: LaneOutcomeLogger,
  ...args: Parameters<LaneOutcomeLogger['warn']>
): void {
  try {
    logger.warn(...args);
  } catch {
    // Nothing is left to report to: the logger itself failed.
  }
}

/** Host toggles for {@link startLaneOutcomes}. */
export interface StartLaneOutcomesOptions {
  /**
   * Also record `SdkAdapterEvents.subagentEnded`, the second subagent stop
   * producer. Off by default; a host opts in from its composition root.
   */
  readonly observeSubagentEnded?: boolean;
}

/** Registers missing services, attaches SDK callbacks, and returns an awaited disposer. */
export function startLaneOutcomes(
  container: DependencyContainer,
  logger: LaneOutcomeLogger,
  options: StartLaneOutcomesOptions = {},
): () => Promise<void> {
  if (!container.isRegistered(LANE_OUTCOME_TOKENS.RECORDER))
    registerLaneOutcomeServices(container, logger);
  // The recorder resolves model classifiers, which need workspace settings.
  // Hosts register those settings after attaching outcome callbacks.
  const recorder = (): LaneOutcomeRecorder =>
    container.resolve<LaneOutcomeRecorder>(LANE_OUTCOME_TOKENS.RECORDER);
  const pipeline = container.resolve<OutcomeWritePipeline>(
    LANE_OUTCOME_PIPELINE,
  );
  // The audit is optional: a failed resolve must not stop outcome recording.
  let audit: RoutingBypassRecorder | undefined;
  try {
    audit = container.isRegistered(LANE_OUTCOME_TOKENS.BYPASS_RECORDER, true)
      ? container.resolve<RoutingBypassRecorder>(LANE_OUTCOME_TOKENS.BYPASS_RECORDER)
      : undefined;
  } catch (error: unknown) {
    const failure = asError(error);
    logger.warn('Routing bypass audit unavailable (non-fatal)', {
      error: failure.message,
    });
    audit = undefined;
  }
  let laneRecorder: LaneOutcomeRecorder | undefined;
  const unsubs: Array<() => void> = [];
  const unsubscribeAll = (): void => {
    for (const unsubscribe of unsubs.splice(0)) {
      try {
        unsubscribe();
      } catch (error: unknown) {
        const failure = asError(error);
        logger.warn('Lane outcomes callback cleanup failed (non-fatal)', {
          error: failure.message,
          stack: failure.stack,
        });
      }
    }
  };
  try {
    if (
      container.isRegistered(SDK_TOKENS.SDK_SUBAGENT_STOP_CALLBACK_REGISTRY)
    ) {
      const registry = container.resolve<SubagentStopCallbackRegistry>(
        SDK_TOKENS.SDK_SUBAGENT_STOP_CALLBACK_REGISTRY,
      );
      unsubs.push(
        registry.register((payload) => recorder().recordSubagentStop(payload)),
      );
    }
    if (audit) subscribeRoutingBypass(container, audit, logger, unsubs);
    // The manager may need workspace settings registered after this subscription.
    // Use the shared host token without depending on cli-agent-runtime.
    type Manager = { events: EventEmitter; findAgentInfo(id: string): AgentProcessInfo | undefined };
    let disposed = false;
    unsubs.push(() => { disposed = true; });
    container.afterResolution<Manager>(Symbol.for('AgentProcessManager'), (_token, manager) => {
      if (disposed || Array.isArray(manager) || !manager.events) return;
      const onStart = (info: Parameters<LaneOutcomeRecorder['recordLaneStart']>[0]) => {
        try {
          laneRecorder ??= recorder();
          laneRecorder.recordLaneStart(info, container.resolve<IPlatformInfo>(PLATFORM_TOKENS.PLATFORM_INFO),
            () => manager.findAgentInfo(info.agentId)?.status);
        } catch {
          logger.warn('Lane start capture unavailable');
        }
      };
      const onSettled = (info: AgentProcessInfo) => laneRecorder?.settleLaneTurn(info);
      // Admission starts the first capture. SDK handles and continued turns can
      // arrive through spawned alone. The recorder deduplicates by agent and turn.
      manager.events.on('agent:lane-run-started', onStart);
      manager.events.on('agent:spawned', onStart);
      manager.events.on('agent:turn-settled', onSettled);
      unsubs.push(() => {
        manager.events.off('agent:lane-run-started', onStart);
        manager.events.off('agent:spawned', onStart);
        manager.events.off('agent:turn-settled', onSettled);
      });
    }, { frequency: 'Once' });
    if (
      options.observeSubagentEnded &&
      container.isRegistered(SDK_TOKENS.SDK_ADAPTER_EVENTS)
    ) {
      const events = container.resolve<SdkAdapterEvents>(
        SDK_TOKENS.SDK_ADAPTER_EVENTS,
      );
      unsubs.push(
        events.onSubagentEnded((event) => recorder().recordSubagentEnded(event)),
      );
    }
  } catch (error: unknown) {
    unsubscribeAll();
    const failure = asError(error);
    logger.warn('Lane outcomes callback registration failed (non-fatal)', {
      error: failure.message,
      stack: failure.stack,
    });
  }
  return async () => {
    unsubscribeAll();
    if (laneRecorder) {
      try {
        await laneRecorder.drainLaneCaptures();
      } catch {
        warnDuringShutdown(logger, 'Lane capture drain unavailable');
      }
    }
    const drains = await Promise.allSettled([pipeline.dispose(), audit?.drain()]);
    const rejected = drains.find((result) => result.status === 'rejected');
    if (rejected) throw rejected.reason;
  };
}

/** Runs `drain`; a rejection is logged, never rethrown. */
async function drainOrWarn(
  drain: () => Promise<void>,
  logger: LaneOutcomeLogger,
): Promise<void> {
  try {
    await drain();
  } catch (error: unknown) {
    const failure = asError(error);
    warnDuringShutdown(logger, 'Lane outcomes drain failed (non-fatal)', {
      error: failure.message,
      stack: failure.stack,
    });
  }
}

/** `drain` held to {@link LANE_OUTCOME_DRAIN_BUDGET_MS}; see {@link LaneOutcomesDisposer}. */
function boundedDisposer(
  drain: () => Promise<void>,
  logger: LaneOutcomeLogger,
): LaneOutcomesDisposer {
  return {
    dispose: async () => {
      let timer: ReturnType<typeof setTimeout> | undefined;
      const expired = new Promise<boolean>((resolve) => {
        timer = setTimeout(() => resolve(false), LANE_OUTCOME_DRAIN_BUDGET_MS);
      });
      try {
        const finished = await Promise.race([
          drainOrWarn(drain, logger).then(() => true),
          expired,
        ]);
        if (!finished) {
          warnDuringShutdown(
            logger,
            `Lane outcomes drain exceeded its ${LANE_OUTCOME_DRAIN_BUDGET_MS} ms shutdown budget; continuing`,
          );
        }
      } finally {
        clearTimeout(timer);
      }
    },
  };
}

/**
 * Start callbacks and register a bounded drain (a {@link LaneOutcomesDisposer})
 * even if initialization fails: a failed start registers a no-op drain, so a
 * host's shutdown never needs to know whether the start succeeded.
 */
export function startAndRegisterLaneOutcomes(
  container: DependencyContainer,
  logger: LaneOutcomeLogger,
  options: StartLaneOutcomesOptions = {},
): void {
  let drain: () => Promise<void> = async () => undefined;
  try {
    drain = startLaneOutcomes(container, logger, options);
  } catch (error: unknown) {
    const failure = asError(error);
    logger.warn('Lane outcomes start failed (non-fatal)', {
      error: failure.message,
      stack: failure.stack,
    });
  }
  const disposer: LaneOutcomesDisposer = boundedDisposer(drain, logger);
  container.register(LANE_OUTCOME_TOKENS.DISPOSER, { useValue: disposer });
}
