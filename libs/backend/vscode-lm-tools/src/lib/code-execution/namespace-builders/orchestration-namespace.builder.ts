/**
 * Orchestration Namespace Builder
 *
 * Provides state management tools for orchestration workflows.
 * Enables workflow state persistence and continuation across sessions.
 */

import * as path from 'path';
import * as fs from 'fs';
import { randomUUID } from 'node:crypto';
import { isPathWithinRoots } from '@ptah-extension/platform-core';
import { resolveTaskCarrier } from '@ptah-extension/task-specs';
import type { PhaseKind } from '@ptah-extension/shared';
import {
  OrchestrationNamespace,
  OrchestrationState,
  OrchestrationNextAction,
  OrchestrationPhase,
  OrchestrationCheckpoint,
} from '../types';

const STATE_FILE = '.orchestration-state.json';

async function optionalPath<T>(lookup: Promise<T>): Promise<T | undefined> {
  try {
    return await lookup;
  } catch (error) {
    // degradation-audit: optional-capability - only absent state is optional.
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw error;
  }
}

async function checkStatePath(directory: string): Promise<boolean> {
  if (await fs.promises.realpath(directory) !== directory) {
    throw new Error('Task directory changed during state access');
  }
  const entry = await optionalPath(fs.promises.lstat(path.join(directory, STATE_FILE)));
  if (entry && !entry.isFile()) throw new Error(`${STATE_FILE} must be a regular file`);
  return !!entry;
}

async function readState(directory: string): Promise<OrchestrationState | null> {
  if (!(await checkStatePath(directory))) return null;
  const handle = await fs.promises.open(
    path.join(directory, STATE_FILE),
    fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK,
  );
  try {
    if (!(await handle.stat()).isFile()) throw new Error(`${STATE_FILE} must be a regular file`);
    return JSON.parse(await handle.readFile('utf8')) as OrchestrationState;
  } catch (error) {
    // degradation-audit: optional-capability - malformed JSON has no usable saved state.
    if (error instanceof SyntaxError) return null;
    throw error;
  } finally {
    await handle.close();
  }
}

async function checkDirectory(directory: string, identity: fs.Stats): Promise<void> {
  const current = await fs.promises.lstat(directory);
  if (!current.isDirectory() || current.dev !== identity.dev || current.ino !== identity.ino) {
    throw new Error('Task directory changed during state update');
  }
}

async function writeState(
  directory: string,
  identity: fs.Stats,
  state: OrchestrationState,
): Promise<void> {
  await checkDirectory(directory, identity);
  const temporary = path.join(directory, `${STATE_FILE}.${randomUUID()}.tmp`);
  const handle = await fs.promises.open(temporary, 'wx', 0o600);
  try {
    try {
      await handle.writeFile(JSON.stringify(state, null, 2), 'utf8');
    } finally {
      await handle.close();
    }
    await checkStatePath(directory);
    await checkDirectory(directory, identity);
    await fs.promises.rename(temporary, path.join(directory, STATE_FILE));
  } catch (error) {
    // Never remove a path in a replacement directory.
    await checkDirectory(directory, identity);
    await fs.promises.rm(temporary, { force: true });
    throw error;
  }
}

/**
 * Dependencies required for orchestration namespace
 */
export interface OrchestrationNamespaceDependencies {
  /** Workspace root path for file operations */
  workspaceRoot: string;
}

/**
 * Default checkpoint state when no checkpoint has been presented
 */
const DEFAULT_CHECKPOINT: OrchestrationCheckpoint = {
  type: null,
  status: 'pending',
  timestamp: '',
};

/**
 * Strategy to phase mapping for determining next actions
 * Maps workflow strategies to their expected phase sequences
 */
const STRATEGY_PHASE_SEQUENCE: Record<string, OrchestrationPhase[]> = {
  FEATURE: ['planning', 'design', 'implementation', 'qa', 'complete'],
  BUGFIX: ['planning', 'implementation', 'qa', 'complete'],
  REFACTORING: ['planning', 'design', 'implementation', 'qa', 'complete'],
  DOCUMENTATION: ['planning', 'implementation', 'complete'],
  RESEARCH: ['planning', 'implementation', 'complete'],
  DEVOPS: ['planning', 'design', 'implementation', 'qa', 'complete'],
  CREATIVE: ['planning', 'design', 'implementation', 'complete'],
};

const PHASE_KIND_BY_PHASE: Partial<Record<OrchestrationPhase, PhaseKind>> = {
  planning: 'plan',
  design: 'architecture',
  implementation: 'batch',
  qa: 'tests',
};

function phaseAction(
  phase: OrchestrationPhase,
  context: OrchestrationNextAction['context'],
  requiredInputs?: string[],
): OrchestrationNextAction | null {
  const phaseKind = PHASE_KIND_BY_PHASE[phase];
  return phaseKind
    ? {
        action: 'invoke-phase',
        phaseKind,
        context,
        ...(requiredInputs ? { requiredInputs } : {}),
      }
    : null;
}

/**
 * Checkpoints required before proceeding to next phase
 */
const PHASE_CHECKPOINTS: Record<OrchestrationPhase, string | null> = {
  planning: 'requirements',
  design: 'architecture',
  implementation: 'batch-complete',
  qa: null,
  complete: null,
};

/**
 * Build orchestration namespace for state management
 * Persists workflow state to .ptah/specs/{taskId}/.orchestration-state.json
 *
 * @param deps - Dependencies including workspace root
 * @returns OrchestrationNamespace with getState, setState, and getNextAction methods
 */
export function buildOrchestrationNamespace(
  deps: OrchestrationNamespaceDependencies,
): OrchestrationNamespace {
  const { workspaceRoot } = deps;

  /**
   * Get the task folder for a given taskId. State co-locates with the spec
   * artifacts the orchestration skill writes under `.ptah/specs/<taskId>/`.
   */
  const getTaskFolder = (taskId: string): string => {
    if (!/^[A-Za-z0-9_-]+$/.test(taskId)) throw new Error('Invalid taskId');
    return path.join(workspaceRoot, '.ptah', 'specs', taskId);
  };

  const readStateFile = async (taskId: string): Promise<OrchestrationState | null> => {
    const directory = await optionalPath(fs.promises.realpath(getTaskFolder(taskId)));
    if (!directory) return null;
    const root = await optionalPath(fs.promises.realpath(workspaceRoot));
    if (!root) return null;
    if (path.basename(directory) !== taskId || !isPathWithinRoots(directory, [root])) {
      throw new Error('Invalid task directory');
    }
    return (await optionalPath(readState(directory))) ?? null;
  };

  /**
   * Create a default orchestration state for a new task
   */
  const createDefaultState = (taskId: string): OrchestrationState => ({
    taskId,
    phase: 'planning',
    currentAgent: null,
    lastCheckpoint: { ...DEFAULT_CHECKPOINT },
    pendingActions: [],
    strategy: '',
    metadata: {},
  });

  /**
   * Determine the next phase in the workflow sequence
   */
  const getNextPhase = (
    currentPhase: OrchestrationPhase,
    strategy: string,
  ): OrchestrationPhase | null => {
    const sequence =
      STRATEGY_PHASE_SEQUENCE[strategy] || STRATEGY_PHASE_SEQUENCE['FEATURE'];
    const currentIndex = sequence.indexOf(currentPhase);

    if (currentIndex === -1 || currentIndex === sequence.length - 1) {
      return null;
    }

    return sequence[currentIndex + 1];
  };

  /**
   * Analyze documents to determine if phase requirements are met.
   *
   * Requirements are groups of ALTERNATIVES: every group must be satisfied by
   * AT LEAST ONE of its filenames. That is what lets the implementation phase
   * accept `batches.md` or its legacy name `tasks.md` — requiring both would
   * break every task folder created under either name alone.
   *
   * Documents are read from `.ptah/specs/<taskId>/`, the same folder the state
   * file lives in.
   */
  const checkPhaseRequirementsMet = async (
    taskId: string,
    phase: OrchestrationPhase,
  ): Promise<boolean> => {
    const taskFolder = getTaskFolder(taskId);

    const requiredDocuments: Record<
      OrchestrationPhase,
      readonly (readonly string[])[]
    > = {
      planning: [['task-description.md']],
      design: [['implementation-plan.md']],
      implementation: [['batches.md', 'tasks.md']],
      qa: [['test-report.md']],
      complete: [],
    };

    const exists = async (doc: string): Promise<boolean> => {
      try {
        await fs.promises.stat(path.join(taskFolder, doc));
        return true;
      } catch {
        // degradation-audit: optional-capability - this is a plain existence
        // probe; fs.stat throwing ENOENT for a spec document that has not been
        // written yet IS the "not satisfied" answer this function exists to
        // give.
        return false;
      }
    };

    for (const alternatives of requiredDocuments[phase]) {
      let satisfied = false;
      for (const doc of alternatives) {
        if (await exists(doc)) {
          satisfied = true;
          break;
        }
      }
      if (!satisfied) return false;
    }

    return true;
  };

  return {
    /**
     * Get the current orchestration state for a task
     */
    getState: async (taskId: string): Promise<OrchestrationState | null> => {
      return readStateFile(taskId);
    },

    /**
     * Update the orchestration state for a task
     * Merges partial state with existing state
     */
    setState: async (
      taskId: string,
      partialState: Partial<OrchestrationState>,
    ): Promise<void> => {
      const task = await resolveTaskCarrier(workspaceRoot, getTaskFolder(taskId), taskId);
      if ('error' in task) throw new Error(task.error);
      const existing = (await readState(task.directory)) ?? createDefaultState(taskId);
      const newState: OrchestrationState = {
        taskId,
        phase: partialState.phase ?? existing.phase,
        currentAgent: partialState.currentAgent ?? existing.currentAgent,
        lastCheckpoint: partialState.lastCheckpoint ?? existing.lastCheckpoint,
        pendingActions: partialState.pendingActions ?? existing.pendingActions,
        strategy: partialState.strategy ?? existing.strategy,
        metadata: {
          ...existing.metadata,
          ...partialState.metadata,
        },
      };

      await writeState(task.directory, task.identity, newState);
    },

    /**
     * Analyze current state and recommend the next action.
     */
    getNextAction: async (taskId: string): Promise<OrchestrationNextAction> => {
      const state = await readStateFile(taskId);
      if (!state) {
        return {
          action: 'invoke-phase',
          phaseKind: 'plan',
          context: { taskId, isNewTask: true },
          requiredInputs: ['user-request'],
        };
      }
      if (state.phase === 'complete') {
        return {
          action: 'complete',
          context: { taskId, completedAt: new Date().toISOString() },
        };
      }
      const requiredCheckpoint = PHASE_CHECKPOINTS[state.phase];
      if (
        requiredCheckpoint &&
        state.lastCheckpoint.type !== requiredCheckpoint
      ) {
        return {
          action: 'present-checkpoint',
          checkpointType: requiredCheckpoint,
          context: { taskId, phase: state.phase },
        };
      }
      if (state.lastCheckpoint.status === 'rejected') {
        const rejectedPhaseAction = phaseAction(state.phase, {
          taskId,
          phase: state.phase,
          feedback: 'Checkpoint rejected, please revise',
        });
        if (rejectedPhaseAction) return rejectedPhaseAction;
      }
      const requirementsMet = await checkPhaseRequirementsMet(
        taskId,
        state.phase,
      );

      if (!requirementsMet) {
        const missingInputsPhaseAction = phaseAction(
          state.phase,
          { taskId, phase: state.phase },
          ['task-context'],
        );
        if (missingInputsPhaseAction) return missingInputsPhaseAction;
      }
      const nextPhase = getNextPhase(state.phase, state.strategy);

      if (!nextPhase) {
        return {
          action: 'complete',
          context: { taskId, completedAt: new Date().toISOString() },
        };
      }
      const nextPhaseAction = phaseAction(nextPhase, {
        taskId,
        previousPhase: state.phase,
        nextPhase,
      });
      if (nextPhaseAction) return nextPhaseAction;
      return {
        action: 'invoke-phase',
        phaseKind: 'completion',
        context: { taskId, previousPhase: state.phase, nextPhase },
      };
    },
  };
}
