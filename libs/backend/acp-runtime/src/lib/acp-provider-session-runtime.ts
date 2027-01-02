/**
 * createAcpProviderSessionRuntime — the `ProviderSessionRuntime` of every ACP
 * agent (Antigravity first): one {@link createAcpSession} per opened session,
 * presented through the full `ProviderSession` contract the chat adapter
 * reads. The lane keeps its own wrapper (`provider-session-lane-handle.ts`).
 *
 * - `open` spawns the profile's agent, runs the handshake and the attach
 *   (`attach.method`, `attach.onFailure`), and resolves once the session can
 *   take prompts. It rejects only before a session exists, with an `Error`
 *   whose `code` is the `ProviderSessionErrorCode` of the failure
 *   ({@link AcpProviderSessionError}); afterwards failures are events.
 * - Instructions (`request.instructions`) reach a new session once, per the
 *   profile's `instructionsMeta` (a vendor system-prompt hook on
 *   `session/new`), else in front of the first prompt; never a restored one.
 * - The chat has no prompt timeout (`request.promptTimeoutMs` is honoured
 *   only when the caller sets one); liveness comes from the process. A
 *   process that exits during a turn ends it with
 *   `terminal{failed, broken}`; one that exits while idle makes the next
 *   `prompt` reject with `process-exited`, the code the chat adapter reads as
 *   broken. There is no respawn: the pool re-acquires with an attach.
 * - `request.onSpawn` gets the agent's pid and exit as soon as the process
 *   exists (normally before `open` settles), so a caller can track an
 *   opening process.
 * - `close` aborts the session (cancel grace, then kill) and waits at most
 *   {@link ACP_PROVIDER_SESSION_CLOSE_MS} for the process. It revokes no
 *   credential: the pool that minted the MCP bearer owns its revocation.
 */

import {
  expandSlashCommandTemplate,
  isProviderSlashTraversal,
  resolveAntigravitySlashCommand,
  type PreparedProviderSlashTurn,
} from '@ptah-extension/provider-session-contracts';
import type { IProcessSpawner } from '@ptah-extension/platform-core';
import type {
  ProviderSession,
  ProviderSessionCapabilities,
  ProviderSessionError,
  ProviderSessionErrorCode,
  ProviderSessionLogger,
  AcpProviderSessionOpenRequest,
  ProviderSessionOpenRequest,
  ProviderSessionRuntime,
  ProviderTurnInput,
  ProviderTurnReceipt,
} from '@ptah-extension/provider-session-contracts';
import type { AppliedSettings } from '@ptah-extension/shared';
import { createAcpEventHub } from './acp-event-hub';
import type {
  AcpCommandPreparer,
  AcpTransportFactory,
} from './acp-process-transport';
import { toAcpPromptContent } from './acp-prompt-content';
import {
  AcpSteerNotSentError,
  createAcpSession,
  type AcpPromptError,
} from './acp-session-runtime';
import type { AcpSessionOptions, AcpVendorProfile } from './acp-vendor-profile';

/** Bound on `close()` waiting for the agent process after the stop began. */
export const ACP_PROVIDER_SESSION_CLOSE_MS = 5_000;

/** A runtime failure the chat adapter reads by its `code` (shape, not class). */
export class AcpProviderSessionError extends Error {
  constructor(
    readonly code: ProviderSessionErrorCode,
    message: string,
    readonly preSend?: true,
  ) {
    super(message);
    this.name = 'AcpProviderSessionError';
  }
}

export interface AcpProviderSessionRuntimeDeps {
  /** Creates the agent child off-thread (the host's SDK process spawner). */
  readonly spawner: IProcessSpawner;
  readonly logger: ProviderSessionLogger;
  /** The admitted profiles; `request.profile` selects one by its `vendor`. */
  readonly profiles: readonly AcpVendorProfile[];
  /** Command-line policy (Windows `.cmd` resolution, length limit). Optional. */
  readonly prepareCommand?: AcpCommandPreparer;
  /** Specs only: an in-memory transport instead of a spawned process. */
  readonly transportFactory?: AcpTransportFactory;
  readonly onPromptError?: (
    session: Pick<
      AcpProviderSessionOpenRequest,
      'profile' | 'runId' | 'credentialKind' | 'baseEnv' | 'model'
    >,
    error: AcpPromptError,
  ) => void;
}

/**
 * Hands the caller the agent process as soon as it exists (`onSpawn`), so a
 * pid is tracked while the handshake, a cold start or a history replay still
 * runs. The chat has no respawn, so only the first process is reported.
 */
function reportSpawn(
  acp: ReturnType<typeof createAcpSession>,
  request: ProviderSessionOpenRequest,
  logger: ProviderSessionLogger,
): void {
  const onSpawn = request.onSpawn;
  if (!onSpawn) return;
  const exited = acp.exited.then(() => undefined);
  void acp.spawned.then((pid) => {
    if (pid === undefined) return;
    try {
      onSpawn({ pid, exited });
    } catch (error: unknown) {
      // degradation-audit: reported - the caller's tracking failed, not the
      // session; the error is logged and the open continues.
      logger.error('[AcpProviderSession] onSpawn callback failed', {
        runId: request.runId,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  });
}

export function createAcpProviderSessionRuntime(
  deps: AcpProviderSessionRuntimeDeps,
): ProviderSessionRuntime {
  return {
    open: (request, signal) => openAcpProviderSession(deps, request, signal),
  };
}

async function openAcpProviderSession(
  deps: AcpProviderSessionRuntimeDeps,
  request: ProviderSessionOpenRequest &
    Pick<AcpSessionOptions, 'credentialKind'>,
  signal?: AbortSignal,
): Promise<ProviderSession> {
  if (request.profile === 'pi')
    throw new AcpProviderSessionError(
      'protocol-unsupported',
      'Pi cannot open an ACP transport',
    );
  const profile = deps.profiles.find(
    (candidate) => candidate.vendor === request.profile,
  );
  if (!profile) {
    throw new AcpProviderSessionError(
      'protocol-unsupported',
      `No ACP profile is registered for ${request.profile}`,
    );
  }
  if (signal?.aborted) {
    throw new AcpProviderSessionError(
      'cancelled',
      `${profile.displayName} open was cancelled`,
    );
  }
  const { logger, onPromptError } = deps;
  const name = profile.displayName;
  const options: AcpSessionOptions = {
    workingDirectory: request.policy.cwd,
    permission: request.policy.permission,
    // Requests go to `request.approvals`; the headless policy never runs.
    autoApprove: false,
    model: request.model,
    reasoningEffort: request.effort,
    consumer: request.consumer,
    agentId: request.runId,
    mcp: request.mcp,
    ...(request.instructions ? { instructions: request.instructions } : {}),
    credentialKind: request.credentialKind,
    ...(request.credentialKind === 'api-key' && request.apiKeyEnv
      ? { apiKeyEnv: request.apiKeyEnv }
      : {}),
    ...(request.promptTimeoutMs
      ? { promptTimeoutMs: request.promptTimeoutMs }
      : {}),
    ...(request.attach
      ? {
          resumeSessionId: request.attach.nativeSessionId,
          attachMethod: request.attach.method,
          attachFailure: request.attach.onFailure,
        }
      : {}),
  };

  const hub = createAcpEventHub();
  const lifetime = new AbortController();
  /** The first error of the setup: what a failed `open` rejects with. */
  let setupError: ProviderSessionError | undefined;
  let opened = false;
  const acp = createAcpSession({
    profile,
    options,
    command: request.binaryPath,
    baseEnv: request.baseEnv,
    spawner: deps.spawner,
    prepareCommand: deps.prepareCommand,
    transportFactory: deps.transportFactory,
    logger,
    signal: lifetime.signal,
    approvals: request.approvals,
    ...(onPromptError && {
      onPromptError: (error: AcpPromptError) =>
        onPromptError(
          {
            profile: request.profile,
            runId: request.runId,
            credentialKind: request.credentialKind,
            baseEnv: request.baseEnv,
            // The chat can switch the model after the open.
            model:
              acp.getReportedState().model ??
              acp.confirmedModel() ??
              request.model,
          },
          error,
        ),
    }),
    onEvent: (event) => {
      if (!opened && event.type === 'error') setupError ??= event.error;
      hub.publish(event);
    },
  });
  reportSpawn(acp, request, logger);

  const cancelOpen = (): void => lifetime.abort();
  signal?.addEventListener('abort', cancelOpen, { once: true });
  let start: Awaited<ReturnType<typeof acp.start>>;
  try {
    start = await acp.start();
  } catch (error: unknown) {
    lifetime.abort();
    hub.end();
    if (request.waitForProcessExit) await acp.stopped;
    throw error;
  } finally {
    signal?.removeEventListener('abort', cancelOpen);
  }
  const nativeSessionId = acp.getSessionId();
  if (!start.ok || !nativeSessionId || lifetime.signal.aborted) {
    lifetime.abort();
    hub.end();
    if (request.waitForProcessExit) await acp.stopped;
    if (signal?.aborted) {
      throw new AcpProviderSessionError(
        'cancelled',
        `${name} open was cancelled`,
      );
    }
    throw new AcpProviderSessionError(
      setupError?.code ?? 'turn-failed',
      setupError?.message ?? `${name} could not open an ACP session`,
    );
  }
  opened = true;
  logger.info('[AcpProviderSession] session opened', {
    vendor: profile.vendor,
    runId: request.runId,
    restoredContext: start.restoredContext,
    attach: request.attach?.method,
  });

  let revision = 0;
  let permission = request.policy.permission;
  let closing: Promise<void> | undefined;
  const applied = (): AppliedSettings => ({
    timing: acp.isTurnRunning() ? 'nextTurn' : 'effectiveNow',
    revision: ++revision,
  });
  const refused = (what: string): AcpProviderSessionError =>
    new AcpProviderSessionError(
      'request-failed',
      `${name} did not apply the ${what}`,
    );
  const requireOpen = (operation: string): void => {
    if (closing) {
      throw new AcpProviderSessionError(
        'cancelled',
        `${name} session is closed (${operation})`,
      );
    }
    if (acp.isClosed()) {
      throw new AcpProviderSessionError(
        'process-exited',
        `${name} is no longer running; the session must be re-attached`,
      );
    }
  };

  const capabilities = (): ProviderSessionCapabilities => {
    const advertised = acp.getAgentCapabilities();
    const modes = acp.getModes();
    return {
      steer: acp.canSteer(),
      interrupt: (profile.cancelBehavior ?? 'kill') === 'await-reply',
      setModel: acp.getModels().length > 0,
      setMode: modes.length > 0,
      images: advertised?.promptCapabilities?.image === true,
      resume: !!advertised?.sessionCapabilities?.resume,
      load: advertised?.loadSession === true,
      modes,
    };
  };

  const slashEnabled =
    request.profile === 'antigravity' && request.consumer === 'chat';
  const prepared = new WeakMap<
    PreparedProviderSlashTurn,
    (input: ProviderTurnInput) => void
  >();
  const unsupported = (message: string) =>
    Object.assign(new Error(message), {
      errorCode: 'PROVIDER_SESSION_UNSUPPORTED_OPTION',
    });
  const prepareSlashTurn = async (
    input: ProviderTurnInput,
    abort: AbortSignal,
  ) => {
    if (!input.userTypedSlash) return undefined;
    requireOpen('slash');
    abort.throwIfAborted();
    const text = input.text;
    if (isProviderSlashTraversal(text))
      throw unsupported('Invalid command path.');
    const resolvedSnapshotVersion = acp.getCommandsVersion();
    const source = {
      text,
      snapshot: acp.getAvailableCommandsSnapshot(),
      seeds: profile.coldStartChatCommands ?? [],
    };
    let resolution = resolveAntigravitySlashCommand({
      ...source,
      templates: new Map(),
    });
    if (resolution.kind === 'local-clear')
      throw unsupported('/clear is a local command.');
    let dispatchText = text;
    const lookup = request.antigravityTemplates;
    const unchanged = () => {
      requireOpen('slash');
      abort.throwIfAborted();
      if (acp.getCommandsVersion() !== resolvedSnapshotVersion)
        throw unsupported('Available commands changed. Try the command again.');
    };
    if (resolution.kind === 'unknown' && lookup && resolution.name) {
      const command = resolution.name;
      const invalid = () => unsupported('Cannot safely load /' + command + '.');
      try {
        const scan = await lookup.scanForDispatch(abort);
        unchanged();
        const folded = command.toLowerCase();
        if (
          scan.errored.has(folded) ||
          (scan.scanFailed && !scan.entries.has(folded))
        )
          throw invalid();
        resolution = resolveAntigravitySlashCommand({
          ...source,
          templates: scan.entries,
        });
        if (resolution.kind === 'template') {
          const body = await lookup.read(resolution.template, abort);
          unchanged();
          const expanded = expandSlashCommandTemplate(body, resolution.args);
          if (!expanded) throw invalid();
          dispatchText = expanded;
        }
      } catch {
        unchanged();
        throw invalid();
      }
    }
    const kind = resolution.kind;
    const check = () => {
      unchanged();
      // Only a command that agy must read first cannot follow the
      // instructions. An unknown name is sent as ordinary text.
      if (
        kind !== 'template' &&
        kind !== 'unknown' &&
        acp.hasPendingInstructions()
      )
        throw unsupported('Send a regular message before running a command.');
    };
    check();
    let send: Awaited<ReturnType<typeof acp.prepareSlashMode>>;
    try {
      send = await acp.prepareSlashMode(abort);
    } catch (error) {
      // An exited process must report `process-exited`, so the host drops it.
      requireOpen('slash');
      throw error;
    }
    check();
    const turn = Object.freeze({ kind, resolvedSnapshotVersion, dispatchText });
    prepared.set(turn, (original) => {
      if (original.text !== text) throw unsupported('Command changed.');
      check();
      send(toAcpPromptContent({ ...original, text: dispatchText }));
    });
    return turn;
  };

  const prompt = async (
    input: ProviderTurnInput,
  ): Promise<ProviderTurnReceipt> => {
    requireOpen('prompt');
    if (acp.isTurnRunning()) {
      throw new AcpProviderSessionError(
        'turn-failed',
        `${name} is still running a turn; wait for it, or interrupt it`,
      );
    }
    // Refused, never dropped: an agent that did not advertise image input
    // gets no image block (the chat adapter checks first; this is the floor).
    if (input.images?.length && !capabilities().images) {
      throw new AcpProviderSessionError(
        'turn-failed',
        `${name} does not accept images`,
      );
    }
    // `done` never rejects; the turn's outcome is its terminal event.
    const turn =
      slashEnabled && input.userTypedSlash ? input.preparedSlash : undefined;
    if (slashEnabled && input.userTypedSlash) {
      const submit = turn && prepared.get(turn);
      if (!turn || !submit) throw unsupported('Command was not prepared.');
      prepared.delete(turn);
      submit(input);
    } else void acp.prompt(toAcpPromptContent(input));
    const turnId = acp.getTurnId();
    if (!turnId) {
      throw new AcpProviderSessionError(
        'turn-failed',
        `${name} did not start the turn`,
      );
    }
    return { turnId, ...(turn && { slashCommandKind: turn.kind }) };
  };

  const close = (): Promise<void> => {
    closing ??= (async () => {
      lifetime.abort();
      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        if (request.waitForProcessExit) {
          await acp.stopped;
          return;
        }
        const outcome = await Promise.race([
          acp.exited.then(() => 'exited' as const),
          new Promise<'late'>((resolve) => {
            timer = setTimeout(
              () => resolve('late'),
              ACP_PROVIDER_SESSION_CLOSE_MS,
            );
          }),
        ]);
        if (outcome === 'late') {
          // The kill was already sent (tree-kill); the exit is only unconfirmed.
          logger.warn(
            '[AcpProviderSession] agent did not exit within the close bound',
            {
              vendor: profile.vendor,
              runId: request.runId,
              boundMs: ACP_PROVIDER_SESSION_CLOSE_MS,
            },
          );
        }
      } finally {
        clearTimeout(timer);
        hub.end();
      }
    })();
    return closing;
  };

  return {
    nativeSessionId,
    get processGeneration() {
      return acp.getProcessGeneration();
    },
    restoredContext: start.restoredContext,
    replay: acp.getReplay(),
    capabilities,
    ...(slashEnabled && {
      prepareSlashTurn,
      getAvailableCommands: acp.getAvailableCommandsSnapshot,
      onCommandsUpdated: acp.onCommandsUpdated,
    }),
    listModels: async () => acp.getModels(),
    events: (eventsSignal) => hub.subscribe(eventsSignal),
    prompt,
    steer: async (input, expectedTurnId, onAccepted) => {
      let dispatching = false;
      try {
        requireOpen('steer');
        if (
          !input.clientMessageId ||
          input.userTypedSlash ||
          (input.images?.length && !capabilities().images)
        )
          throw new Error('This message cannot steer the running turn.');
        const content = toAcpPromptContent(input);
        dispatching = true;
        acp.steer(content, expectedTurnId, {
          type: 'steerInjected',
          clientMessageId: input.clientMessageId,
          text: input.text,
          attachments: [
            ...(input.images ?? []).map(() => ({ kind: 'image' as const })),
            ...(input.files ?? []).map((file) => ({
              kind: 'file' as const,
              name: file.name.split(/[\\/]/).at(-1),
            })),
          ],
        });
      } catch (error: unknown) {
        throw new AcpProviderSessionError(
          'turn-failed',
          error instanceof Error ? error.message : 'Steer refused.',
          // The queue sends a pre-send refusal again. After the dispatch that
          // would send the message twice.
          !dispatching || error instanceof AcpSteerNotSentError
            ? true
            : undefined,
        );
      }
      onAccepted?.();
      return { turnId: expectedTurnId };
    },
    interrupt: async (turnId) => {
      if (closing || acp.getTurnId() !== turnId) return false;
      return acp.interrupt();
    },
    setModel: async (model) => {
      requireOpen('setModel');
      if (!(await acp.setModel(model))) throw refused(`model ${model}`);
      return applied();
    },
    setEffort: async (effort) => {
      requireOpen('setEffort');
      if (!(await acp.setEffort(effort)))
        throw refused(`effort ${effort ?? 'default'}`);
      return applied();
    },
    setPermission: async (next) => {
      requireOpen('setPermission');
      const mode = profile.modeFor?.({ ...options, permission: next });
      if (mode && !(await acp.setMode(mode)))
        throw refused(`${next} permission`);
      // The per-turn start mode follows the permission (Manual re-enters plan).
      acp.trackPermission(next);
      if (next !== permission) {
        logger.info('[AcpProviderSession] permission changed', {
          vendor: profile.vendor,
          runId: request.runId,
          from: permission,
          to: next,
          mode,
        });
      }
      permission = next;
      return applied();
    },
    getPermission: () => permission,
    isTurnRunning: () => acp.isTurnRunning(),
    getPid: () => acp.getPid(),
    close,
  };
}
