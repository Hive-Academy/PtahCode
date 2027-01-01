import {
  COMMAND_CENTER_DISALLOWED_TOOLS,
  type CallerCapProvider,
  type SessionLifecycleManager,
  type SessionMetadata,
  type SessionTurnStateRegistry,
  type UnattendedSessionPolicyRegistry,
} from '@ptah-extension/agent-sdk';
import {
  BotCallerLevelSchema,
  type BotCallerLevel,
} from '@ptah-extension/shared';
import { PhaseDispatchSchema } from '@ptah-extension/shared/schemas';
import type { Logger } from '@ptah-extension/vscode-core';
import { safeErrorKind } from './bot-session-host-helpers';

type CallerRecord = NonNullable<ReturnType<SessionLifecycleManager['find']>>;

export interface ChatSessionCallerCapDependencies {
  /** Resolved on use: the lifecycle manager depends on the permission handler. */
  readonly lifecycle: () => Pick<
    SessionLifecycleManager,
    'find' | 'isBotSession'
  >;
  readonly metadata: () => {
    get(sessionId: string): Promise<SessionMetadata | null>;
  };
  readonly unattendedPolicies: () => Pick<
    UnattendedSessionPolicyRegistry,
    'get'
  >;
  /** Each turn start loads the stored phase before the turn can call a tool. */
  readonly turnState: Pick<
    SessionTurnStateRegistry,
    'generatingSessions' | 'onGeneratingChange'
  >;
  readonly logger: Pick<Logger, 'warn'>;
}

export type ChatSessionCallerRefusal =
  'not-live' | 'bot' | 'unattended' | 'unreadable';

export type ChatSessionCallerReading =
  | {
      readonly ok: true;
      readonly level: BotCallerLevel;
      readonly deny: readonly string[];
      readonly tabId: string;
      readonly sessionId: string | null;
      /** Project root of the running query; null when the session has none. */
      readonly workspaceRoot: string | null;
    }
  | { readonly ok: false; readonly refusal: ChatSessionCallerRefusal };

/** `unreadable` marks a stored phase that is damaged. */
type StoredPhaseDeny =
  | { readonly state: 'loading' | 'unreadable' }
  | { readonly state: 'known'; readonly deny: readonly string[] };

function refuse(refusal: ChatSessionCallerRefusal): ChatSessionCallerReading {
  return { ok: false, refusal };
}

/**
 * Reads the live limits of a Claude SDK chat session from its lifecycle record.
 * Only Claude SDK sessions have such a record; Codex and provider sessions,
 * CLI lanes and ended sessions have none.
 *
 * Deny list sources:
 * - the phase tool profile, from the launch config or, for a resumed session,
 *   from the stored session metadata;
 * - the tool list of the session role;
 * - the question mode of the session (`questionCards: 'page'`).
 * The disabled Claude built-ins are a host setting that also applies to the
 * bot query.
 */
export class ChatSessionCallerCapProvider implements CallerCapProvider {
  /** Keyed by registration: the phase of a running query never changes. */
  private readonly storedPhases = new WeakMap<CallerRecord, StoredPhaseDeny>();

  constructor(private readonly deps: ChatSessionCallerCapDependencies) {
    deps.turnState.onGeneratingChange(() => this.loadGeneratingSessions());
  }

  current(callerSessionId: string): ReturnType<CallerCapProvider['current']> {
    const reading = this.read(callerSessionId);
    return reading.ok
      ? { level: reading.level, deny: reading.deny }
      : undefined;
  }

  read(callerSessionId: string): ChatSessionCallerReading {
    try {
      const lifecycle = this.deps.lifecycle();
      const record = lifecycle.find(callerSessionId);
      if (record === undefined || !isLive(record)) return refuse('not-live');
      if (lifecycle.isBotSession(callerSessionId)) return refuse('bot');
      if (this.isUnattended(callerSessionId, record)) {
        return refuse('unattended');
      }
      const level = BotCallerLevelSchema.safeParse(record.permissionLevel);
      const deny = this.readDeny(record);
      if (!level.success || deny === undefined) return refuse('unreadable');
      return {
        ok: true,
        level: level.data,
        deny,
        tabId: record.tabId,
        sessionId: record.realSessionId,
        workspaceRoot: record.config.projectPath ?? null,
      };
    } catch (error: unknown) {
      // degradation-audit: reported — logged; an unreadable caller denies every delegated call
      this.deps.logger.warn(
        '[ChatSessionCallerCapProvider] Caller limits could not be read',
        { errorKind: safeErrorKind(error) },
      );
      return refuse('unreadable');
    }
  }

  private isUnattended(callerSessionId: string, record: CallerRecord): boolean {
    const policies = this.deps.unattendedPolicies();
    return [callerSessionId, record.tabId, record.realSessionId].some(
      (id) => id !== null && policies.get(id) !== undefined,
    );
  }

  private readDeny(record: CallerRecord): readonly string[] | undefined {
    const phaseDeny = this.readPhaseDeny(record);
    const launchDeny = record.launchDisallowedTools;
    if (phaseDeny === undefined || launchDeny === undefined) return undefined;
    return [
      ...new Set([
        ...phaseDeny,
        ...launchDeny,
        ...(record.config.sessionRole === 'command-center'
          ? COMMAND_CENTER_DISALLOWED_TOOLS
          : []),
        ...(record.config.questionCards === 'page' ? ['AskUserQuestion'] : []),
      ]),
    ];
  }

  private readPhaseDeny(record: CallerRecord): readonly string[] | undefined {
    const launched = launchPhase(record);
    if (launched !== undefined) return parsePhaseDeny(launched);
    const stored = this.storedPhases.get(record);
    if (stored?.state === 'known') return stored.deny;
    if (stored === undefined) this.loadStoredPhase(record);
    return undefined;
  }

  private loadGeneratingSessions(): void {
    const lifecycle = this.deps.lifecycle();
    for (const { sessionId } of this.deps.turnState.generatingSessions()) {
      const record = lifecycle.find(sessionId);
      if (
        record !== undefined &&
        launchPhase(record) === undefined &&
        !this.storedPhases.has(record)
      ) {
        this.loadStoredPhase(record);
      }
    }
  }

  private loadStoredPhase(record: CallerRecord): void {
    const sessionId = record.realSessionId;
    if (sessionId === null) return;
    this.storedPhases.set(record, { state: 'loading' });
    void this.readStoredPhase(sessionId).then(
      (deny) =>
        this.storedPhases.set(
          record,
          deny === undefined
            ? { state: 'unreadable' }
            : { state: 'known', deny },
        ),
      (error: unknown) => {
        // The next read or turn of the session tries again.
        this.storedPhases.delete(record);
        this.deps.logger.warn(
          '[ChatSessionCallerCapProvider] Stored session phase could not be read',
          { errorKind: safeErrorKind(error) },
        );
      },
    );
  }

  private async readStoredPhase(
    sessionId: string,
  ): Promise<readonly string[] | undefined> {
    const metadata = await this.deps.metadata().get(sessionId);
    if (metadata?.phase !== undefined) return parsePhaseDeny(metadata.phase);
    return metadata?.phaseState === 'present' ? undefined : [];
  }
}

/** A record without a query still carries the default level. */
function isLive(record: CallerRecord): boolean {
  return (
    record.query !== null &&
    record.ending !== true &&
    record.retired !== true &&
    !record.abortController.signal.aborted
  );
}

/** The adapter keeps the whole launch config, `phase` included, on the record. */
function launchPhase(record: CallerRecord): unknown {
  const { config } = record;
  return 'phase' in config ? config.phase : undefined;
}

function parsePhaseDeny(phase: unknown): readonly string[] | undefined {
  const parsed = PhaseDispatchSchema.safeParse(phase);
  return parsed.success ? parsed.data.toolProfile.disallowedTools : undefined;
}
