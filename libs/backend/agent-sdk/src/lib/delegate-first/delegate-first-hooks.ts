import path from 'node:path';
import type { Logger } from '@ptah-extension/vscode-core';
import { resolveHookCwd } from '../helpers/hook-session-resolver';
import {
  isPostToolUseFailureHook,
  isPostToolUseHook,
  isStopHook,
  type CanUseTool,
  type HookCallbackMatcher,
  type HookInput,
  type HookJSONOutput,
} from '../types/sdk-types/claude-sdk.types';
import {
  resolveToolWrites,
  shellCallOf,
  sumWriteLines,
  toolWritesOf,
  type ResolvedToolWrite,
  type ToolCall,
  type ToolWrites,
} from './delegate-first-edit-request';
import type { OpenReason } from './delegate-first-state';
import { noticeText, refusalText } from './delegate-first-text';
import type { DelegateFirstService } from './delegate-first.service';
import type {
  LaneAvailabilitySnapshot,
  SessionRef,
} from './delegate-first.types';
import { resolveWriteTarget } from './write-target';

const LOG_TAG = '[DelegateFirstHooks]';
const SPAWN_TOOL = 'ptah_agent_spawn';
const PTAH_TOOL_PREFIX = 'mcp__ptah__';
const SNAPSHOT_MAX_AGE_MS = 15 * 60 * 1000;
const SNAPSHOT_MAX_WAIT_MS = 2000;
const MAX_CONFLICT_FILES = 500;
const MAX_PENDING_CALLS = 500;

export interface DelegateFirstHooks {
  readonly preToolUse: HookCallbackMatcher;
  readonly postToolUse: HookCallbackMatcher;
  readonly postToolUseFailure: HookCallbackMatcher;
  readonly stop: HookCallbackMatcher;
  /** Reports a denied ptah_agent_spawn. Returns the result unchanged. */
  watchPermission(callback: CanUseTool): CanUseTool;
}

export interface DelegateFirstHookDeps {
  readonly service: DelegateFirstService;
  /** The hook input `session_id` fills a missing sessionId. */
  readonly ref: () => SessionRef;
  readonly sessionRoot: string;
  readonly logger: Pick<Logger, 'warn' | 'debug'>;
}

type ToolHookInput = Extract<
  HookInput,
  { hook_event_name: 'PreToolUse' | 'PostToolUse' | 'PostToolUseFailure' }
>;

export function createDelegateFirstHooks(
  deps: DelegateFirstHookDeps,
): DelegateFirstHooks {
  const session = new DelegateFirstHookSession(deps);
  return {
    preToolUse: session.matcher('PreToolUse', (input) =>
      session.onPreToolUse(input),
    ),
    postToolUse: session.matcher('PostToolUse', (input) =>
      session.onPostToolUse(input),
    ),
    postToolUseFailure: session.matcher('PostToolUseFailure', (input) =>
      session.onPostToolUseFailure(input),
    ),
    stop: session.matcher('Stop', (input) => session.onStop(input)),
    watchPermission: (callback) => session.watchPermission(callback),
  };
}

export function isSpawnTool(name: string): boolean {
  return name === SPAWN_TOOL || name === `${PTAH_TOOL_PREFIX}${SPAWN_TOOL}`;
}

class DelegateFirstHookSession {
  /** Resolved paths that had conflict markers when they were first written. */
  private readonly conflictFiles = new Set<string>();
  /**
   * Whether a started write counts as a direct edit, by `tool_use_id`. It is
   * decided before the call, because a shell command can change the folder.
   */
  private readonly pendingWrites = new Map<string, boolean>();

  constructor(private readonly deps: DelegateFirstHookDeps) {}

  matcher(
    event: string,
    body: (input: HookInput) => Promise<HookJSONOutput>,
  ): HookCallbackMatcher {
    return {
      hooks: [
        async (input) => {
          try {
            return await body(input);
          } catch (error: unknown) {
            // degradation-audit: reported - logged at warn; the call is allowed.
            this.warn(event, error);
            return {};
          }
        },
      ],
    };
  }

  async onPreToolUse(input: HookInput): Promise<HookJSONOutput> {
    if (input.hook_event_name !== 'PreToolUse' || input.agent_id) return {};
    const { service } = this.deps;
    const ref = this.refOf(input);
    if (!service.isActive(ref)) {
      // Direct work without the gate can resolve and commit these files unseen.
      this.conflictFiles.clear();
      return {};
    }
    if (isSpawnTool(input.tool_name)) {
      service.noteSpawnStarted(ref, input.tool_use_id);
      return {};
    }
    const snapshot = service.availability();

    const call = this.callOf(input);
    const toolWrites = toolWritesOf(call, shellCallOf(call));
    if (toolWrites === null) return {};

    const writes = await this.resolveWrites(toolWrites);
    this.rememberWrite(
      input.tool_use_id,
      await this.isDirectEdit(toolWrites, writes),
    );
    const counted = writes.filter((write) => write.target.exemption === null);
    if (counted.length === 0) return {};

    const openReason = service.openReason(ref);
    if (openReason !== null) {
      return service.isActive(ref) ? this.notice(ref, openReason) : {};
    }

    const lines = await sumWriteLines(counted);
    const { status } = await this.freshSnapshot(snapshot);
    if (!service.isActive(ref)) return {};
    if (status === 'none') return this.notice(ref, null);
    if (status === 'unknown') {
      this.deps.logger.debug(
        `${LOG_TAG} Lane availability is unknown; direct edit allowed`,
      );
      return {};
    }
    return this.requestEdit(ref, input.tool_use_id, counted, lines);
  }

  async onPostToolUse(input: HookInput): Promise<HookJSONOutput> {
    if (!isPostToolUseHook(input) || input.agent_id) return {};
    const remembered = this.takePendingWrite(input.tool_use_id);
    const { service } = this.deps;
    const ref = this.refOf(input);
    if (isSpawnTool(input.tool_name)) {
      service.noteSpawnSettled(ref, input.tool_use_id);
      return {};
    }
    if (!service.isActive(ref)) return {};

    const call = this.callOf(input);
    const shell = shellCallOf(call);
    const directEdit =
      remembered ?? (await this.isDirectCall(toolWritesOf(call, shell)));
    if (directEdit) {
      service.apply(ref, {
        type: 'edit-done',
        toolUseId: input.tool_use_id,
        at: Date.now(),
      });
    }

    if (shell === null || shell.background) return {};
    if (shell.commit === 'plain') service.apply(ref, { type: 'commit-ok' });
    if (shell.commit === 'plain' || shell.finishesConflict) {
      this.conflictFiles.clear();
    }
    return {};
  }

  async onPostToolUseFailure(input: HookInput): Promise<HookJSONOutput> {
    if (!isPostToolUseFailureHook(input) || input.agent_id) return {};
    this.pendingWrites.delete(input.tool_use_id);
    const { service } = this.deps;
    const ref = this.refOf(input);
    if (isSpawnTool(input.tool_name)) {
      service.noteSpawnSettled(ref, input.tool_use_id);
      return {};
    }
    if (!service.isActive(ref)) return {};

    const call = this.callOf(input);
    const shell = shellCallOf(call);
    if (toolWritesOf(call, shell) !== null) {
      service.apply(ref, {
        type: 'edit-failed',
        toolUseId: input.tool_use_id,
      });
    }
    const commitTried = shell !== null && shell.commit !== 'none';
    if (commitTried && input.is_interrupt !== true) {
      service.apply(ref, { type: 'commit-failed' });
    }
    return {};
  }

  async onStop(input: HookInput): Promise<HookJSONOutput> {
    if (!isStopHook(input) || input.agent_id) return {};
    this.pendingWrites.clear();
    const ref = this.refOf(input);
    this.deps.service.clearPendingSpawns(ref);
    if (this.deps.service.isActive(ref)) {
      this.deps.service.apply(ref, { type: 'turn-ended' });
    }
    return {};
  }

  watchPermission(callback: CanUseTool): CanUseTool {
    return async (toolName, toolInput, options) => {
      const result = await callback(toolName, toolInput, options);
      if (
        isSpawnTool(toolName) &&
        !options.agentID &&
        result?.behavior === 'deny' &&
        result.interrupt !== true
      ) {
        this.reportDeniedSpawn();
      }
      return result;
    };
  }

  private reportDeniedSpawn(): void {
    try {
      const { service } = this.deps;
      const ref = this.deps.ref();
      if (!service.isActive(ref)) return;
      service.apply(ref, { type: 'spawn-failed', cause: 'permission-denied' });
    } catch (error: unknown) {
      // degradation-audit: reported - logged at warn; the denial is unchanged.
      this.warn('watchPermission', error);
    }
  }

  /** Synchronous, so that parallel calls cannot use the same budget twice. */
  private requestEdit(
    ref: SessionRef,
    toolUseId: string,
    counted: readonly ResolvedToolWrite[],
    lines: number,
  ): HookJSONOutput {
    const files = counted.map((write) => write.target.path);
    const decision = this.deps.service.request(ref, toolUseId, {
      files,
      lines,
    });
    if (decision.allow) {
      // A reservation always needs its `edit-done`, also below `.ptah/`.
      this.rememberWrite(toolUseId, true);
      return {};
    }
    this.pendingWrites.delete(toolUseId);
    return {
      hookSpecificOutput: {
        hookEventName: 'PreToolUse',
        permissionDecision: 'deny',
        permissionDecisionReason: refusalText(decision.refusal, lines),
      },
    };
  }

  private notice(ref: SessionRef, reason: OpenReason | null): HookJSONOutput {
    if (!this.deps.service.takeNotice(ref)) return {};
    return {
      hookSpecificOutput: {
        hookEventName: 'PreToolUse',
        additionalContext: noticeText(reason),
      },
    };
  }

  private async freshSnapshot(
    snapshot: LaneAvailabilitySnapshot,
  ): Promise<LaneAvailabilitySnapshot> {
    if (!isStale(snapshot)) return snapshot;
    const refreshed =
      await this.deps.service.availabilityWhenFresh(SNAPSHOT_MAX_WAIT_MS);
    return isStale(refreshed) ? { ...refreshed, status: 'unknown' } : refreshed;
  }

  private async resolveWrites(
    toolWrites: ToolWrites,
  ): Promise<readonly ResolvedToolWrite[]> {
    const writes = await resolveToolWrites(
      toolWrites.writes,
      this.deps.sessionRoot,
    );
    return writes.map((write) => this.applyConflictExemption(write));
  }

  private applyConflictExemption(write: ResolvedToolWrite): ResolvedToolWrite {
    const { path: file, exemption } = write.target;
    if (exemption === 'conflict') {
      this.conflictFiles.add(file);
      dropOldest(this.conflictFiles, MAX_CONFLICT_FILES);
    }
    return exemption === null && this.conflictFiles.has(file)
      ? { ...write, target: { path: file, exemption: 'conflict' } }
      : write;
  }

  private async isDirectCall(toolWrites: ToolWrites | null): Promise<boolean> {
    if (toolWrites === null) return false;
    return this.isDirectEdit(toolWrites, await this.resolveWrites(toolWrites));
  }

  /** True for a write in the repository outside `.ptah/`. */
  private async isDirectEdit(
    toolWrites: ToolWrites,
    writes: readonly ResolvedToolWrite[],
  ): Promise<boolean> {
    if (toolWrites.uncounted) return true;
    for (const { target } of writes) {
      if (
        target.exemption !== 'outside-repository' &&
        !(await this.isInPtahFolder(target.path))
      ) {
        return true;
      }
    }
    return false;
  }

  private async isInPtahFolder(file: string): Promise<boolean> {
    if (!hasPtahSegment(file)) return false;
    // The repository itself can be below a `.ptah` folder.
    const { sessionRoot } = this.deps;
    const root = await resolveWriteTarget(
      sessionRoot,
      sessionRoot,
      sessionRoot,
    );
    return hasPtahSegment(path.relative(root.path, file));
  }

  private rememberWrite(toolUseId: string, directEdit: boolean): void {
    this.pendingWrites.set(toolUseId, directEdit);
    dropOldest(this.pendingWrites, MAX_PENDING_CALLS);
  }

  private takePendingWrite(toolUseId: string): boolean | undefined {
    const directEdit = this.pendingWrites.get(toolUseId);
    this.pendingWrites.delete(toolUseId);
    return directEdit;
  }

  private callOf(input: ToolHookInput): ToolCall {
    const { sessionRoot } = this.deps;
    return {
      name: input.tool_name,
      input: input.tool_input,
      cwd: resolveHookCwd(input.cwd, sessionRoot) ?? sessionRoot,
      sessionRoot,
    };
  }

  private refOf(input: HookInput): SessionRef {
    const ref = this.deps.ref();
    return ref.sessionId ? ref : { ...ref, sessionId: input.session_id };
  }

  /** Logs only the error name: a message can contain a path or a command. */
  private warn(event: string, error: unknown): void {
    this.deps.logger.warn(`${LOG_TAG} ${event} failed; the call is allowed`, {
      error: error instanceof Error ? error.name : typeof error,
    });
  }
}

function isStale(snapshot: LaneAvailabilitySnapshot): boolean {
  return (
    snapshot.checkedAt === null ||
    Date.now() - snapshot.checkedAt > SNAPSHOT_MAX_AGE_MS
  );
}

function hasPtahSegment(file: string): boolean {
  return file.split(/[\\/]/).includes('.ptah');
}

function dropOldest(
  items: Set<string> | Map<string, boolean>,
  limit: number,
): void {
  for (const key of items.keys()) {
    if (items.size <= limit) return;
    items.delete(key);
  }
}
