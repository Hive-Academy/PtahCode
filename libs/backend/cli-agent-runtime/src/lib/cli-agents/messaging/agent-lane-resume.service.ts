import { existsSync } from 'node:fs';
import { isGeminiConnectionId } from '@ptah-extension/shared';
import type {
  AgentProcessInfo,
  CliType,
  InlineImageAttachment,
  SpawnAgentRequest,
  SpawnAgentResult,
} from '@ptah-extension/shared';
import type { AgentProcessManager } from '../agent-process-manager.service';
import {
  blockedLaneCommand,
  blockedLaneCommandReason,
} from '../cli-adapters/lane-command-filter';
import {
  LaneResumeError,
  type LaneResumeGuard,
  type LaneResumeResult,
} from './lane-resumers/lane-resumer.port';
import type {
  PtahCliLaneResumer,
  PtahCliResumeParams,
} from './lane-resumers/ptah-cli-lane-resumer';
import { SystemCliLaneResumer } from './lane-resumers/system-cli-lane-resumer';
import type { LimitedParent, ParentLaneLevel } from './parent-lane-level';
import { LANE_IMAGES_NEED_RUNNING_TEXT } from './agent-effective-capabilities';

export class CodexProviderResumeError extends LaneResumeError {
  constructor() {
    super('spawn-failed', 'This thread was created under a different Codex provider or legacy login. Start a new thread to continue.');
  }
}

export function isCodexLane(cli: CliType | undefined): cli is 'codex' | 'codex-api' {
  return cli === 'codex' || cli === 'codex-api';
}

/** A lane reference can veto resume. Only the host thread identity proves transport. */
export function checkCodexResumeRecord(
  cli: CliType | undefined,
  record: AgentProcessInfo,
): void {
  if (!isCodexLane(cli)) return;
  if (record.cli !== cli) throw new CodexProviderResumeError();
  if (cli === 'codex-api') {
    if (record.providerId !== 'codex-api' ||
        ('apiTransport' in record && record.apiTransport !== 'env-key')) {
      throw new CodexProviderResumeError();
    }
    return;
  }
  if (record.providerId === 'codex-api' || record.quotaOwner?.providerId === 'codex-api' ||
      ('apiTransport' in record && record.apiTransport !== undefined)) {
    throw new CodexProviderResumeError();
  }
}

/** Validate before spreading a request, which would erase inherited overrides. */
export function laneNativeConnection(
  input: Pick<SpawnAgentRequest, 'cli' | 'nativeConnectionId' | 'ptahCliId'>,
  previous?: AgentProcessInfo,
): SpawnAgentRequest['nativeConnectionId'] {
  const id = input.nativeConnectionId;
  if (
    (id !== undefined && (!Object.hasOwn(input, 'nativeConnectionId') ||
      !isGeminiConnectionId(id) || input.cli !== 'antigravity' || input.ptahCliId !== undefined)) ||
    'env' in input || 'apiKeyEnv' in input || 'credentialKind' in input ||
    'apiKey' in input || 'GEMINI_API_KEY' in input || 'OPENAI_API_KEY' in input
  ) {
    throw new LaneResumeError('spawn-failed', 'Unsupported native connection or credential override.');
  }
  if (previous && (previous.cli === 'antigravity' || input.cli === 'antigravity' ||
      previous.nativeConnectionId !== undefined)) {
    const original = previous.nativeConnectionId === undefined ? 'antigravity-cli' : previous.nativeConnectionId;
    if (previous.cli !== 'antigravity' || input.cli !== previous.cli ||
        !isGeminiConnectionId(original) || (id !== undefined && id !== original)) {
      throw new LaneResumeError('spawn-failed', 'Cannot change the native connection on resume.');
    }
    return original;
  }
  return input.cli === 'antigravity' ? id ?? 'antigravity-cli' : undefined;
}

/**
 * The model a lane last ran, for a resume whose record stores none (F1). It
 * resolves undefined when nothing is known; the lookup logs that case.
 */
export type LaneResumeModelLookup = (info: AgentProcessInfo) => Promise<string | undefined>;

/**
 * Explicit resume and cold message sends share the manager's resume gate.
 * Every Ptah CLI lane resumes through the registry-backed resumer, which every
 * host registers; a system CLI lane resumes through the manager's spawn.
 */
export class AgentLaneResumeService {
  private readonly system: SystemCliLaneResumer;

  constructor(
    private readonly manager: Pick<
      AgentProcessManager,
      'spawn' | 'prepareSdkHandleSpawn' | 'releaseIdleForResume' | 'findAgentInfo'
    > & Partial<Pick<AgentProcessManager, 'assertCodexResume' | 'resumeRecord'>>,
    private readonly ptahCli: Pick<PtahCliLaneResumer, 'resume' | 'resumePtahCli'>,
    private readonly parentLevel?: ParentLaneLevel,
    private readonly lastModel?: LaneResumeModelLookup,
    private readonly fileExists: (path: string) => boolean = existsSync,
    private readonly limitedParent?: LimitedParent,
  ) {
    this.system = new SystemCliLaneResumer(manager, parentLevel, limitedParent);
  }

  /**
   * Cold-resume `info` with `task`. A `guard` whose raw body starts with a
   * blocked `/command` is refused with `blocked-command` before any spawn.
   * `info.model` / `info.reasoningEffort`, `files` and `images` reach the
   * resumed spawn. A Ptah CLI resume has no image channel, so it refuses
   * images before any spawn. A `files` entry the host can no longer read
   * (for example a remote upload a restart wiped) refuses with
   * `attachment-unavailable` before any spawn, the same way: a cold resume
   * must not silently start without the attachment it was asked to carry.
   */
  async resume(
    info: AgentProcessInfo,
    task: string,
    guard?: LaneResumeGuard,
    files?: readonly string[],
    images?: readonly InlineImageAttachment[],
  ): Promise<LaneResumeResult> {
    const blocked = guard ? blockedLaneCommand(guard.rawBody, guard.blocked) : undefined;
    if (blocked) throw new LaneResumeError('blocked-command', blockedLaneCommandReason(blocked));
    const missing = files?.filter((path) => !this.fileExists(path)) ?? [];
    if (missing.length > 0)
      throw new LaneResumeError(
        'attachment-unavailable',
        missing.length === 1
          ? 'An attached file is no longer available on this device. Attach it again and resend.'
          : `${missing.length} attached files are no longer available on this device. Attach them again and resend.`,
      );
    const hasImages = (images?.length ?? 0) > 0;
    if (hasImages && info.cli === 'ptah-cli')
      throw new LaneResumeError('turn-input-refused', LANE_IMAGES_NEED_RUNNING_TEXT);
    const previous = this.manager.findAgentInfo(info.agentId);
    const nativeConnectionId = laneNativeConnection(info, previous);
    if (isCodexLane(info.cli)) {
      checkCodexResumeRecord(info.cli, info);
      if (previous) checkCodexResumeRecord(info.cli, previous);
      if (info.cliSessionId && info.cli === 'codex-api') {
        await this.verifyApiResume(info.cliSessionId);
      }
    }
    if (info.cli === 'ptah-cli') {
      return files && files.length > 0 ? this.ptahCli.resume(info, task, files) : this.ptahCli.resume(info, task);
    }
    // Only a lookup awaits: the release of the old handle keeps starting at once.
    const resumed = this.needsResumeModel(info) ? await this.withResumeModel(info) : info;
    if (nativeConnectionId) {
      // The system resumer rebuilds the request from a fixed set of fields.
      const bound = new SystemCliLaneResumer({
        releaseIdleForResume: (id) => this.manager.releaseIdleForResume(id),
        spawn: (request) => this.manager.spawn({ ...request, nativeConnectionId }),
      }, this.parentLevel, this.limitedParent);
      return bound.resume(resumed, task, files, images);
    }
    if (hasImages) return this.system.resume(resumed, task, files, images);
    return files && files.length > 0 ? this.system.resume(resumed, task, files) : this.system.resume(resumed, task);
  }

  async resumeRequest(request: SpawnAgentRequest): Promise<SpawnAgentResult> {
    if (!request.resumeSessionId) {
      throw new LaneResumeError(
        'no-session',
        'No CLI session is available for resume.',
      );
    }
    // The ledger key override is host-internal; a resume never re-keys usage rows.
    const { usageWorkspaceRoot: _usageWorkspaceRoot, ...forwarded } = request;
    const previous = request.resumedFromAgentId
      ? this.manager.findAgentInfo(request.resumedFromAgentId) : undefined;
    const nativeConnectionId = laneNativeConnection(request, previous);
    if (isCodexLane(request.cli)) {
      if (previous) checkCodexResumeRecord(request.cli, previous);
      if (request.cli === 'codex-api') {
        await this.verifyApiResume(request.resumeSessionId);
      }
    }
    const model = request.model === undefined && previous && previous.cli === request.cli
      ? (await this.withResumeModel(previous)).model : undefined;
    // A lane of a limited child resumes at the level it ran at, never at a default.
    // Both the previous agent and the record of the CLI session can carry a mark.
    const session = this.manager.resumeRecord?.(request.resumeSessionId, request.cli);
    const marked = previous?.limitedByChild === true || session?.limitedByChild === true;
    const unrestricted = !marked
      && (previous?.unrestrictedByChild === true || session?.unrestrictedByChild === true);
    const limited = marked || this.limitedParent?.(request.parentSessionId, unrestricted) === true;
    // A level from the caller counts only when it is below yolo.
    const requested = request.resumePolicy?.permission && request.resumePolicy.permission !== 'yolo'
      ? request.resumePolicy : undefined;
    const storedPolicy = previous?.effectivePolicy?.permission
      && previous.effectivePolicy.permission !== 'yolo' ? previous.effectivePolicy : undefined;
    const limitedPolicy = limited
      ? strictestPolicy(requested, storedPolicy)
      : undefined;
    return this.manager.spawn({ ...forwarded,
      ...(limitedPolicy ? {
        resumePolicy: limitedPolicy,
        permission: limitedPolicy.permission,
        ...(limitedPolicy.network ? { network: limitedPolicy.network } : {}),
      } : {}),
      ...(nativeConnectionId && previous ? { nativeConnectionId } : {}),
      ...(model ? { model } : {}),
      ...(this.parentLevel && request.parentSessionId
        ? { parentLevel: this.parentLevel(request.parentSessionId) } : {}),
      ...(limited ? { limitedByChild: true } : unrestricted ? { unrestrictedByChild: true } : {}),
    });
  }

  private verifyApiResume(threadId: string): Promise<void> {
    if (!this.manager.assertCodexResume) throw new CodexProviderResumeError();
    return this.manager.assertCodexResume('codex-api', threadId);
  }

  /**
   * A Claude lane whose record stores no model resumes on the model it last
   * ran, never silently on the CLI default (F1): a fresh handoff starts a
   * new session, and the CLI default can be a pricier tier. Other CLIs keep
   * their record as is.
   */
  private needsResumeModel(info: AgentProcessInfo): boolean {
    return !info.model && info.cli === 'claude' && this.lastModel !== undefined;
  }

  private async withResumeModel(info: AgentProcessInfo): Promise<AgentProcessInfo> {
    if (!this.needsResumeModel(info) || !this.lastModel) return info;
    const model = await this.lastModel(info);
    return model ? { ...info, model } : info;
  }

  prepareSdkResume(
    request: Parameters<AgentProcessManager['prepareSdkHandleSpawn']>[0],
  ): ReturnType<AgentProcessManager['prepareSdkHandleSpawn']> {
    if (!request.resumeSessionId) {
      throw new LaneResumeError(
        'no-session',
        'No CLI session is available for resume.',
      );
    }
    return this.manager.prepareSdkHandleSpawn(request);
  }

  resumePtahCli(
    params: PtahCliResumeParams,
    workspaceRoot: string,
  ): Promise<SpawnAgentResult> {
    // The stored record of the thread decides too, not only the caller fields.
    const stored = this.manager.resumeRecord?.(params.cliSessionId, 'ptah-cli');
    return this.ptahCli.resumePtahCli(
      {
        ...params,
        ...(stored?.limitedByChild ? { limitedByChild: true } : {}),
        ...(stored?.unrestrictedByChild ? { unrestrictedByChild: true } : {}),
      },
      workspaceRoot,
    );
  }
}

const LIMITED_RANK: Record<string, number> = { plan: 0, ask: 1, 'auto-edit': 2 };

/**
 * A caller level never raises a limited lane above its stored level. With no
 * stored level (or a yolo one) the lane is capped at plan.
 */
function strictestPolicy(
  requested: SpawnAgentRequest['resumePolicy'],
  stored: SpawnAgentRequest['resumePolicy'],
): NonNullable<SpawnAgentRequest['resumePolicy']> {
  if (!stored) return { permission: 'plan' };
  if (!requested) return stored;
  const rank = (p: NonNullable<SpawnAgentRequest['resumePolicy']>) =>
    LIMITED_RANK[p.permission as string] ?? 0;
  return rank(requested) < rank(stored) ? requested : stored;
}
