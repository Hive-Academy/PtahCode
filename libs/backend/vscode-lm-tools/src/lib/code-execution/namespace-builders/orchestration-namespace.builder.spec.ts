import 'reflect-metadata';
/**
 * Specs for buildOrchestrationNamespace.
 *
 * The orchestration namespace persists workflow state to
 *   <workspaceRoot>/.ptah/specs/<taskId>/.orchestration-state.json
 * and drives a small state machine that decides the next action. Phase-gating
 * documents are read from that same folder.
 *
 * We use a real tmp workspace for each test (with `fs.mkdtemp`) so that the
 * real fs IO is exercised end-to-end. This matches the design of the SUT,
 * which uses the fs module directly and does not accept an injected adapter.
 */

import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

import {
  buildOrchestrationNamespace,
  type OrchestrationNamespaceDependencies,
} from './orchestration-namespace.builder';
import type { OrchestrationState } from '../types';

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

let tmpRoot: string;

beforeEach(() => {
  tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'orch-spec-'));
});

afterEach(() => {
  fs.rmSync(tmpRoot, { recursive: true, force: true });
});

function makeDeps(): OrchestrationNamespaceDependencies {
  return { workspaceRoot: tmpRoot };
}

/** The one canonical task folder: `.ptah/specs/<taskId>/`. */
function taskFolder(taskId: string): string {
  return path.join(tmpRoot, '.ptah', 'specs', taskId);
}

async function writeTask(taskId: string): Promise<void> {
  const dir = taskFolder(taskId);
  await fs.promises.mkdir(dir, { recursive: true });
  await fs.promises.writeFile(
    path.join(dir, 'task.md'),
    '---\ntitle: Test task\nstatus: backlog\n---\n',
  );
}

async function writeState(
  taskId: string,
  state: OrchestrationState,
): Promise<void> {
  const dir = taskFolder(taskId);
  await fs.promises.mkdir(dir, { recursive: true });
  await fs.promises.writeFile(
    path.join(dir, '.orchestration-state.json'),
    JSON.stringify(state, null, 2),
    'utf8',
  );
}

/** Write a phase-gating document into the task folder. */
async function writeDoc(taskId: string, name: string): Promise<void> {
  const dir = taskFolder(taskId);
  await fs.promises.mkdir(dir, { recursive: true });
  await fs.promises.writeFile(path.join(dir, name), `# ${name}`, 'utf8');
}

// ---------------------------------------------------------------------------
// Shape
// ---------------------------------------------------------------------------

describe('buildOrchestrationNamespace — shape', () => {
  it('exposes getState / setState / getNextAction', () => {
    const ns = buildOrchestrationNamespace(makeDeps());
    expect(typeof ns.getState).toBe('function');
    expect(typeof ns.setState).toBe('function');
    expect(typeof ns.getNextAction).toBe('function');
  });
});

// ---------------------------------------------------------------------------
// getState / setState
// ---------------------------------------------------------------------------

describe('buildOrchestrationNamespace — state persistence', () => {
  it('getState returns null when no state file exists', async () => {
    const ns = buildOrchestrationNamespace(makeDeps());
    await expect(ns.getState('TASK_2099_001')).resolves.toBeNull();
  });

  it('treats state lost before open as absent and propagates other errors', async () => {
    const ns = buildOrchestrationNamespace(makeDeps());
    await writeDoc('TASK_A', '.orchestration-state.json');
    const missing = Object.assign(new Error('missing'), { code: 'ENOENT' });
    const denied = Object.assign(new Error('denied'), { code: 'EACCES' });
    const spy = jest.spyOn(fs.promises, 'open')
      .mockRejectedValueOnce(missing)
      .mockRejectedValueOnce(missing)
      .mockRejectedValueOnce(denied);
    try {
      await expect(ns.getState('TASK_A')).resolves.toBeNull();
      await expect(ns.getNextAction('TASK_A')).resolves.toMatchObject({
        context: { isNewTask: true },
      });
      await expect(ns.getState('TASK_A')).rejects.toBe(denied);
    } finally {
      spy.mockRestore();
    }
  });

  it('rejects a missing task without creating its folder', async () => {
    const ns = buildOrchestrationNamespace(makeDeps());
    await expect(ns.setState('TASK_A', {})).rejects.toThrow(/task.md.*ptah_task_create/);
    expect(fs.existsSync(taskFolder('TASK_A'))).toBe(false);
    await expect(ns.setState('../escape', {})).rejects.toThrow('Invalid taskId');
  });

  it('rejects malformed task.md without writing state', async () => {
    const ns = buildOrchestrationNamespace(makeDeps());
    await writeDoc('TASK_A', 'task.md');
    await expect(ns.setState('TASK_A', {})).rejects.toThrow('repair');
    expect(await ns.getState('TASK_A')).toBeNull();
  });

  it.each(['carrier', 'outside'])('refuses a state link to the %s file', async (target) => {
    const ns = buildOrchestrationNamespace(makeDeps());
    await writeTask('TASK_A');
    const dir = taskFolder('TASK_A');
    const outside = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'orch-outside-'));
    try {
      const sentinel = path.join(outside, 'sentinel');
      await fs.promises.writeFile(sentinel, 'unchanged');
      const file = target === 'carrier' ? path.join(dir, 'task.md') : sentinel;
      const original = await fs.promises.readFile(file);
      await fs.promises.symlink(file, path.join(dir, '.orchestration-state.json'), 'file');
      await expect(ns.getState('TASK_A')).rejects.toThrow('regular file');
      await expect(ns.setState('TASK_A', {})).rejects.toThrow('regular file');
      expect(await fs.promises.readFile(file)).toEqual(original);
    } finally {
      await fs.promises.rm(outside, { recursive: true, force: true });
    }
  });

  it('rejects a directory at the state path', async () => {
    const ns = buildOrchestrationNamespace(makeDeps());
    await writeTask('TASK_A');
    await fs.promises.mkdir(path.join(taskFolder('TASK_A'), '.orchestration-state.json'));
    await expect(ns.setState('TASK_A', {})).rejects.toThrow('regular file');
  });

  it('refuses a sibling task directory alias', async () => {
    const ns = buildOrchestrationNamespace(makeDeps());
    await writeTask('TASK_B');
    await fs.promises.symlink(taskFolder('TASK_B'), taskFolder('TASK_A'), 'junction');
    await expect(ns.setState('TASK_A', {})).rejects.toThrow('repair');
    expect(await ns.getState('TASK_B')).toBeNull();
  });

  it('replaces state without truncating another hard link to the previous file', async () => {
    const ns = buildOrchestrationNamespace(makeDeps());
    await writeTask('TASK_A');
    const prior = path.join(tmpRoot, 'prior');
    await fs.promises.writeFile(prior, '{}');
    await fs.promises.link(prior, path.join(taskFolder('TASK_A'), '.orchestration-state.json'));
    await ns.setState('TASK_A', { phase: 'design' });
    expect(await fs.promises.readFile(prior, 'utf8')).toBe('{}');
    expect((await ns.getState('TASK_A'))?.phase).toBe('design');
  });

  it('rejects a different directory at the same path after carrier validation', async () => {
    const ns = buildOrchestrationNamespace(makeDeps());
    await writeTask('TASK_A');
    await writeTask('TASK_B');
    const directory = taskFolder('TASK_A');
    const originalOpen = fs.promises.open;
    const spy = jest.spyOn(fs.promises, 'open').mockImplementation(async (...args) => {
      const handle = await originalOpen(...args);
      if (args[0] === path.join(directory, 'task.md')) {
        const close = handle.close.bind(handle);
        jest.spyOn(handle, 'close').mockImplementationOnce(async () => {
          await close();
          await fs.promises.rename(directory, taskFolder('moved'));
          await fs.promises.rename(taskFolder('TASK_B'), directory);
        });
      }
      return handle;
    });
    try {
      await expect(ns.setState('TASK_A', {})).rejects.toThrow('directory changed');
      expect(await fs.promises.readdir(directory)).toEqual(['task.md']);
    } finally {
      spy.mockRestore();
    }
  });

  it('refuses a directory swap before publishing state', async () => {
    const ns = buildOrchestrationNamespace(makeDeps());
    await writeTask('TASK_A');
    await writeTask('TASK_B');
    const originalOpen = fs.promises.open;
    const spy = jest.spyOn(fs.promises, 'open').mockImplementation(async (...args) => {
      const handle = await originalOpen(...args);
      if (args[1] === 'wx') {
        await fs.promises.rename(taskFolder('TASK_A'), taskFolder('moved'));
        await fs.promises.symlink(taskFolder('TASK_B'), taskFolder('TASK_A'), 'junction');
      }
      return handle;
    });
    try {
      await expect(ns.setState('TASK_A', {})).rejects.toThrow('directory changed');
      expect(await fs.promises.readdir(taskFolder('TASK_B'))).toEqual(['task.md']);
    } finally {
      spy.mockRestore();
    }
  });

  it('setState writes state for an existing task', async () => {
    const ns = buildOrchestrationNamespace(makeDeps());
    await writeTask('TASK_2099_002');
    await ns.setState('TASK_2099_002', {
      phase: 'design',
      strategy: 'FEATURE',
      metadata: { key: 'value' },
    });

    const disk = await ns.getState('TASK_2099_002');
    expect(disk?.phase).toBe('design');
    expect(disk?.strategy).toBe('FEATURE');
    expect(disk?.metadata).toEqual({ key: 'value' });
    expect(disk?.taskId).toBe('TASK_2099_002');
  });

  it('setState merges with existing state instead of replacing it', async () => {
    const ns = buildOrchestrationNamespace(makeDeps());
    await writeTask('TASK_A');
    await ns.setState('TASK_A', {
      phase: 'planning',
      strategy: 'FEATURE',
      metadata: { a: 1 },
    });
    await ns.setState('TASK_A', { metadata: { b: 2 } });

    const final = await ns.getState('TASK_A');
    expect(final?.metadata).toEqual({ a: 1, b: 2 });
    expect(final?.strategy).toBe('FEATURE'); // untouched
  });
});

// ---------------------------------------------------------------------------
// getNextAction — state machine
// ---------------------------------------------------------------------------

describe('buildOrchestrationNamespace — getNextAction', () => {
  it('recommends the plan phase when state does not exist', async () => {
    const ns = buildOrchestrationNamespace(makeDeps());
    const action = await ns.getNextAction('TASK_NEW');
    expect(action.action).toBe('invoke-phase');
    expect(action.phaseKind).toBe('plan');
    expect(action.context).toEqual(
      expect.objectContaining({ isNewTask: true }),
    );
  });

  it('returns complete when phase is already complete', async () => {
    await writeState('TASK_DONE', {
      taskId: 'TASK_DONE',
      phase: 'complete',
      currentAgent: null,
      lastCheckpoint: { type: null, status: 'pending', timestamp: '' },
      pendingActions: [],
      strategy: 'FEATURE',
      metadata: {},
    });

    const ns = buildOrchestrationNamespace(makeDeps());
    const action = await ns.getNextAction('TASK_DONE');
    expect(action.action).toBe('complete');
  });

  it('requests a checkpoint when current phase requires one but it is missing', async () => {
    await writeState('TASK_CP', {
      taskId: 'TASK_CP',
      phase: 'planning',
      currentAgent: null,
      lastCheckpoint: { type: null, status: 'pending', timestamp: '' },
      pendingActions: [],
      strategy: 'FEATURE',
      metadata: {},
    });

    const ns = buildOrchestrationNamespace(makeDeps());
    const action = await ns.getNextAction('TASK_CP');
    expect(action.action).toBe('present-checkpoint');
    expect(action.checkpointType).toBe('requirements');
  });

  it('re-invokes the current phase when last checkpoint is rejected', async () => {
    await writeState('TASK_REJ', {
      taskId: 'TASK_REJ',
      phase: 'design',
      currentAgent: null,
      lastCheckpoint: {
        type: 'architecture',
        status: 'rejected',
        timestamp: '',
      },
      pendingActions: [],
      strategy: 'FEATURE',
      metadata: {},
    });

    const ns = buildOrchestrationNamespace(makeDeps());
    const action = await ns.getNextAction('TASK_REJ');
    expect(action.action).toBe('invoke-phase');
    expect(action.phaseKind).toBe('architecture');
  });

  it('advances to the next phase when checkpoint approved and required docs exist', async () => {
    const taskId = 'TASK_ADV';
    await writeState(taskId, {
      taskId,
      phase: 'planning',
      currentAgent: null,
      lastCheckpoint: {
        type: 'requirements',
        status: 'approved',
        timestamp: '',
      },
      pendingActions: [],
      strategy: 'FEATURE',
      metadata: {},
    });
    // Satisfy planning phase requirement
    await writeDoc(taskId, 'task-description.md');

    const ns = buildOrchestrationNamespace(makeDeps());
    const action = await ns.getNextAction(taskId);
    expect(action.action).toBe('invoke-phase');
    expect(action.phaseKind).toBe('architecture');
    expect(action.context?.['nextPhase']).toBe('design');
  });

  it('re-invokes current phase when required docs are missing', async () => {
    await writeState('TASK_MISS', {
      taskId: 'TASK_MISS',
      phase: 'planning',
      currentAgent: null,
      lastCheckpoint: {
        type: 'requirements',
        status: 'approved',
        timestamp: '',
      },
      pendingActions: [],
      strategy: 'FEATURE',
      metadata: {},
    });

    const ns = buildOrchestrationNamespace(makeDeps());
    const action = await ns.getNextAction('TASK_MISS');
    expect(action.action).toBe('invoke-phase');
    expect(action.phaseKind).toBe('plan');
    expect(action.requiredInputs).toEqual(['task-context']);
  });
});

// ---------------------------------------------------------------------------
// Spec-folder resolution + batches.md / tasks.md gating
// ---------------------------------------------------------------------------

describe('buildOrchestrationNamespace — .ptah/specs resolution', () => {
  it('writes state under .ptah/specs/<taskId>/, not a legacy root', async () => {
    const ns = buildOrchestrationNamespace(makeDeps());
    await writeTask('TASK_2026_300');
    await ns.setState('TASK_2026_300', { phase: 'design' });

    const statePath = path.join(
      taskFolder('TASK_2026_300'),
      '.orchestration-state.json',
    );
    expect(fs.existsSync(statePath)).toBe(true);
  });

  /**
   * The implementation phase is gated on the batch phase breakdown. That
   * file was renamed `tasks.md` → `batches.md`; both names must satisfy the
   * gate, or a task folder created under either name alone stalls forever.
   */
  it.each([['batches.md'], ['tasks.md']])(
    'advances past implementation when %s is present',
    async (docName) => {
      const taskId = `TASK_IMPL_${docName.replace(/\W/g, '')}`;
      await writeState(taskId, {
        taskId,
        phase: 'implementation',
        currentAgent: null,
        lastCheckpoint: {
          type: 'batch-complete',
          status: 'approved',
          timestamp: '',
        },
        pendingActions: [],
        strategy: 'BUGFIX',
        metadata: {},
      });
      await writeDoc(taskId, docName);

      const ns = buildOrchestrationNamespace(makeDeps());
      const action = await ns.getNextAction(taskId);

      // BUGFIX sequence: implementation → qa.
      expect(action.context?.['nextPhase']).toBe('qa');
      expect(action.action).toBe('invoke-phase');
      expect(action.phaseKind).toBe('tests');
      expect(action.agent).toBeUndefined();
    },
  );

  it('holds at implementation when neither batch document exists', async () => {
    const taskId = 'TASK_IMPL_NONE';
    await writeState(taskId, {
      taskId,
      phase: 'implementation',
      currentAgent: null,
      lastCheckpoint: {
        type: 'batch-complete',
        status: 'approved',
        timestamp: '',
      },
      pendingActions: [],
      strategy: 'BUGFIX',
      metadata: {},
    });

    const ns = buildOrchestrationNamespace(makeDeps());
    const action = await ns.getNextAction(taskId);

    expect(action.action).toBe('invoke-phase');
    expect(action.phaseKind).toBe('batch');
    expect(action.agent).toBeUndefined();
  });

  it('routes an approved final batch to completion', async () => {
    const taskId = 'TASK_FINAL_BATCH';
    await writeState(taskId, {
      taskId,
      phase: 'implementation',
      currentAgent: null,
      lastCheckpoint: {
        type: 'batch-complete',
        status: 'approved',
        timestamp: '',
      },
      pendingActions: [],
      strategy: 'DOCUMENTATION',
      metadata: {},
    });
    await writeDoc(taskId, 'batches.md');

    const action =
      await buildOrchestrationNamespace(makeDeps()).getNextAction(taskId);
    expect(action).toMatchObject({
      action: 'invoke-phase',
      phaseKind: 'completion',
      context: {
        taskId,
        previousPhase: 'implementation',
        nextPhase: 'complete',
      },
    });
    expect(action.agent).toBeUndefined();
  });

  it('reads a legacy currentAgent without routing through its retired role', async () => {
    const taskId = 'TASK_LEGACY_AGENT';
    await writeState(taskId, {
      taskId,
      phase: 'implementation',
      currentAgent: 'team-leader',
      lastCheckpoint: {
        type: 'batch-complete',
        status: 'rejected',
        timestamp: '',
      },
      pendingActions: [],
      strategy: 'BUGFIX',
      metadata: {},
    });

    const namespace = buildOrchestrationNamespace(makeDeps());
    expect((await namespace.getState(taskId))?.currentAgent).toBe(
      'team-leader',
    );
    const action = await namespace.getNextAction(taskId);
    expect(action).toMatchObject({
      action: 'invoke-phase',
      phaseKind: 'batch',
    });
    expect(action.agent).toBeUndefined();
  });

  it('invokes the tests phase after a rejected qa checkpoint', async () => {
    const taskId = 'TASK_QA_REJECTED';
    await writeState(taskId, {
      taskId,
      phase: 'qa',
      currentAgent: null,
      lastCheckpoint: { type: null, status: 'rejected', timestamp: '' },
      pendingActions: [],
      strategy: 'BUGFIX',
      metadata: {},
    });

    const action =
      await buildOrchestrationNamespace(makeDeps()).getNextAction(taskId);
    expect(action).toMatchObject({
      action: 'invoke-phase',
      phaseKind: 'tests',
      context: {
        taskId,
        phase: 'qa',
        feedback: 'Checkpoint rejected, please revise',
      },
    });
    expect(action.agent).toBeUndefined();
  });

  it('invokes the tests phase when qa documents are missing', async () => {
    const taskId = 'TASK_QA_MISSING';
    await writeState(taskId, {
      taskId,
      phase: 'qa',
      currentAgent: null,
      lastCheckpoint: { type: null, status: 'pending', timestamp: '' },
      pendingActions: [],
      strategy: 'BUGFIX',
      metadata: {},
    });

    const action =
      await buildOrchestrationNamespace(makeDeps()).getNextAction(taskId);
    expect(action).toMatchObject({
      action: 'invoke-phase',
      phaseKind: 'tests',
      context: { taskId, phase: 'qa' },
      requiredInputs: ['task-context'],
    });
    expect(action.agent).toBeUndefined();
  });
});
