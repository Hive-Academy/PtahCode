import { z } from 'zod';
import { MAX_IMAGE_SIZE_BYTES } from '@ptah-extension/shared';
import { accessSync, constants, realpathSync, statSync } from 'node:fs';
import { setTimeout as delay } from 'node:timers/promises';
import { CodexStderrTail, redactCodexDiagnostics } from './codex-stderr-tail';
import { CodexTurnTooLargeError } from './codex-turn-too-large-error';
import { normalizeCodexHomeKey } from './codex-home-path';
import {
  killProcessTree,
  WindowsOrphanDescendants,
  type ProcessSpawnRequest,
  type SpawnedProcessHandle,
} from '@ptah-extension/platform-core';
import {
  childHasExited,
  killOrphanDescendant,
  queryOrphanProcesses,
  type OrphanCleanupOptions,
} from './codex-orphan-cleanup';
import type {
  CodexRuntimeLogger,
  CodexExecutableSource,
  IProcessSpawner,
} from './codex-runtime-ports';
import type {
  CodexApiLaunchCredentialPort,
  CodexExecutionProfile,
} from './codex-runtime.types';
import {
  assertCodexSpawnAllowed,
  isCodexSpawnRefusal,
} from './codex-spawn-gate';
import { CODEX_API_APP_SERVER_ARGS } from './select-codex-executable';
import {
  CodexProtocolError,
  codexRequestSchemas,
  codexServerRequestSchemas,
  validateCodexFrame,
  validateCodexResult,
  type CodexProtocolFrame,
  type CodexRequestParams,
  type CodexRequestResult,
} from './codex-protocol-validator';

/** Cheap starting size of the inbound frame buffer. */
const INITIAL_FRAME_BUFFER_BYTES = 1024 * 1024;
/** Images of the largest size the composer accepts that one turn must carry. */
const TURN_IMAGE_COUNT = 4;
/** Base64 text of one image at the composer's size limit. */
const MAX_IMAGE_BASE64_BYTES = 4 * Math.ceil(MAX_IMAGE_SIZE_BYTES / 3);
/**
 * One outbound frame. A turn carries its images inline as base64. The composer
 * limits each image (`MAX_IMAGE_SIZE_BYTES`) but not their number, so a frame
 * fits four such images plus 4 MiB for the prompt and the turn fields. A turn
 * above that is refused with a message before any write (`CodexTurnTooLargeError`).
 */
export const CODEX_OUTBOUND_FRAME_BYTES =
  TURN_IMAGE_COUNT * MAX_IMAGE_BASE64_BYTES + 4 * 1024 * 1024;
const OUTBOUND_FRAME_BYTES = CODEX_OUTBOUND_FRAME_BYTES;
/**
 * One inbound frame. Codex keeps user images inline (as data URLs) and returns
 * a user message item with the same image parts (`ThreadItem.userMessage.content`
 * is `UserInput[]`), so an accepted turn can come back at about its own size in
 * `item/started` and `item/completed`. The limit is the outbound frame plus
 * 8 MiB for the item fields and other text, so the echo of one accepted turn
 * fits. The read buffer starts small, grows only for a frame that needs it, and
 * returns to its start size.
 * Not covered: a resume or history read that holds several image turns in one
 * frame. That frame can still exceed the limit and ends the process.
 */
export const CODEX_INBOUND_FRAME_BYTES = OUTBOUND_FRAME_BYTES + 8 * 1024 * 1024;
const INBOUND_FRAME_BYTES = CODEX_INBOUND_FRAME_BYTES;
/**
 * Bytes that may wait for the pipe: one largest frame plus 4 MiB of small
 * frames behind it. A refused write tears the process down for every turn,
 * so a small request behind a large turn must still fit.
 */
const QUEUED_BYTES = OUTBOUND_FRAME_BYTES + 4 * 1024 * 1024;
const MAX_PENDING = 128;
const MAX_BUFFERED_NOTIFICATIONS = 64;
const MAX_UNKNOWN_NOTIFICATION_METHODS = 64;
// Includes OS process start-up before the initialize response arrives.
export const CODEX_INITIALIZE_TIMEOUT_MS = 60_000;
const REQUEST_TIMEOUT_MS = 30_000;
type RequestMethod = Exclude<keyof typeof codexRequestSchemas, 'initialize'>;

interface SerializedFrame {
  readonly json: string;
  readonly byteSize: number;
}

function serializeFrame(frame: unknown): SerializedFrame {
  const json = JSON.stringify(frame);
  return { json, byteSize: Buffer.byteLength(json) };
}

type ServerRequest = Extract<
  CodexProtocolFrame,
  { method: string; id: string | number }
>;
type Notification = Extract<CodexProtocolFrame, { method: string }>;
type Timer = ReturnType<typeof setTimeout>;
interface Pending {
  readonly method: keyof typeof codexRequestSchemas;
  readonly resolve: (value: unknown) => void;
  readonly reject: (error: Error) => void;
  readonly timer: Timer;
}
interface Approval {
  readonly controller: AbortController;
  readonly timer: Timer;
}
export interface CodexAppServerHandlers {
  /** Receives only validated server notifications. Must not retain secret payloads in logs. */
  readonly onNotification: (frame: Notification) => void;
  /** Closing the generation invalidates every outstanding request through this signal. */
  readonly onRequest: (
    frame: ServerRequest,
    signal: AbortSignal,
  ) => Promise<unknown>;
}

/** One child and one handshake. Construct a new instance for a new generation. */
export class CodexRequestRejectedError extends Error {
  readonly retryable = true;
  constructor(
    readonly method: string,
    readonly rpcCode: number,
    readonly code: 'codexRequestRejected' | 'codexTurnNoLongerActive',
    readonly threadNotFound = false,
  ) {
    super(
      code === 'codexTurnNoLongerActive'
        ? `Codex ${method} rejected because the expected turn is no longer active.`
        : `Codex ${method} request was rejected (RPC ${rpcCode}).`,
    );
    this.name = 'CodexRequestRejectedError';
  }
}

export class CodexUnsupportedMethodError extends Error {
  readonly code = 'codexUnsupportedMethod';
  constructor(
    readonly method: string,
    readonly version: string,
    readonly source: 'installed' | 'bundled',
  ) {
    const required = [
      'initialize',
      'model/list',
      'thread/start',
      'thread/resume',
      'turn/start',
    ].includes(method);
    super(
      `Codex ${version} does not support ${required ? 'required ' : ''}method ${method}. Update Codex or Ptah.`,
    );
    this.name = 'CodexUnsupportedMethodError';
  }
}

export class CodexHomeMismatchError extends Error {
  readonly code = 'codexHomeMismatch';

  constructor() {
    super('Codex home verification failed');
    this.name = 'CodexHomeMismatchError';
  }
}

export class CodexApiOpenError extends Error {
  constructor(
    readonly code:
      | 'codexApiKeyUnavailable'
      | 'codexApiConfigRejected'
      | 'codexApiProviderUnsupported',
  ) {
    super(code);
    this.name = 'CodexApiOpenError';
  }
}

export class CodexProcessFailureError extends Error {
  constructor(
    readonly reason: string,
    readonly method?: string,
    options?: ErrorOptions,
  ) {
    super(reason, options);
    this.name = 'CodexProcessFailureError';
  }
}

const PASSIVE_ITEM_NOTIFICATIONS = new Set([
  'item/started',
  'item/completed',
  'item/agentMessage/delta',
  'item/reasoning/summaryTextDelta',
  'item/reasoning/summaryPartAdded',
  'item/reasoning/textDelta',
]);

class CodexInboundFrameLimitError extends Error {
  constructor(readonly byteSize: number) {
    super('Frame limit');
  }
}

export class CodexAppServerProcess {
  #activeSecret?: string;
  private finishExit!: () => void;
  private readonly rootExit = new Promise<void>((resolve) => {
    this.finishExit = resolve;
  });
  /** Observed child exit, including completion of any tracked Windows tree cleanup. */
  readonly exited: Promise<void> = this.rootExit.then(async () => {
    await this.treeStop;
    await this.orphanCleanupDone;
    if (this.settlementFailure) throw this.settlementFailure;
  });

  private executable?: CodexExecutableSource;
  private get selectedExecutable(): CodexExecutableSource {
    if (!this.executable) throw new Error('Codex executable is not selected');
    return this.executable;
  }
  private verifiedHome?: string;
  private readonly stderr = new CodexStderrTail();

  stderrTail(maxBytes?: number): string {
    return this.stderr.tail(maxBytes);
  }

  get verifiedCodexHome(): string | undefined {
    return this.verifiedHome;
  }
  private child?: SpawnedProcessHandle;
  private startPromise?: Promise<void>;
  private closePromise?: Promise<void>;
  private finishClose?: () => void;
  private closing = false;
  private closed = false;
  private exitObserved = false;
  private treeRootExit?: { at?: number };
  private treeStop?: Promise<void>;
  private forcedExit?: Promise<void>;
  private orphanCleanupDone?: Promise<void>;
  private settlementFailure?: Error;
  private ready = false;
  private initializeResponseReceived = false;
  private readonly bufferedNotifications: Notification[] = [];
  private readonly unknownNotificationMethods = new Set<string>();
  private failure?: Error;
  private nextId = 0;
  // A separate sequence lets us recognize late optional replies without retaining expired requests.
  private lastOptionalRequestId = 0;
  private readonly pending = new Map<number, Pending>();
  private readonly approvals = new Map<string | number, Approval>();
  private frameBuffer = Buffer.alloc(INITIAL_FRAME_BUFFER_BYTES);
  private frameBytes = 0;
  private queuedBytes = 0;
  private killTimer?: Timer;
  private abortSignal?: AbortSignal;
  private spawnStartedAt?: number;

  constructor(
    private readonly spawner: IProcessSpawner,
    private readonly executableSource:
      CodexExecutableSource | (() => Promise<CodexExecutableSource>),
    private readonly profile: CodexExecutionProfile,
    private readonly handlers: CodexAppServerHandlers,
    private readonly logger?: CodexRuntimeLogger,
    private readonly wrapSpawnRequest?: (
      request: ProcessSpawnRequest,
    ) => ProcessSpawnRequest,
    private readonly orphanCleanup: OrphanCleanupOptions = {},
    private readonly apiCredential?: CodexApiLaunchCredentialPort | 'history',
  ) {
    // Consumers of the legacy close contract may never await the exit receipt.
    // degradation-audit: reported - the rejection reaches every awaiter of `exited`;
    // this handler only prevents an unhandled rejection when nothing awaits it.
    void this.exited.catch(() => undefined);
  }

  start(signal?: AbortSignal): Promise<void> {
    this.startPromise ??= this.initialize(signal);
    return this.startPromise;
  }

  private async initialize(signal?: AbortSignal): Promise<void> {
    try {
      this.assertOpen();
      if (signal?.aborted) throw new Error('Codex process aborted');
      this.executable =
        typeof this.executableSource === 'function'
          ? await this.executableSource()
          : this.executableSource;
      this.assertOpen();
      if (signal?.aborted) throw new Error('Codex process aborted');
      const canonical = realpathSync(this.executable.path);
      const file = statSync(canonical);
      if (
        canonical !== this.executable.path ||
        !file.isFile() ||
        (process.platform === 'win32' &&
          !canonical.toLowerCase().endsWith('.exe'))
      )
        throw new Error('Codex executable is not a canonical native file');
      accessSync(
        canonical,
        process.platform === 'win32' ? constants.F_OK : constants.X_OK,
      );
      const spawnStartedAt = (this.orphanCleanup.now ?? Date.now)();
      this.spawnStartedAt = spawnStartedAt;
      const spawnRequest: ProcessSpawnRequest = {
        command: this.executable.path,
        args:
          this.profile.providerId === 'codex-api'
            ? [...CODEX_API_APP_SERVER_ARGS]
            : ['app-server'],
        windowsJobPolicy: 'job',
        ...(this.profile.consumer === 'background' &&
          process.platform !== 'win32' && { detached: true }),
        cwd: this.profile.cwd,
        env: {
          // Match the evidence harness's names; retain host home/temp paths because
          // execution profiles do not provide the harness's isolated scratch paths.
          ...Object.fromEntries(
            Object.entries(process.env)
              .map(
                ([key, value]) =>
                  [
                    process.platform === 'win32' ? key.toUpperCase() : key,
                    value,
                  ] as const,
              )
              .filter(([key]) =>
                /^(PATH|PATHEXT|SYSTEMROOT|WINDIR|COMSPEC|LANG|LC_ALL|HOME|USERPROFILE|TMP|TEMP|TMPDIR)$/.test(
                  key,
                ),
              ),
          ),
          CODEX_HOME: this.profile.normalizedHome,
        },
      };
      const request = this.wrapSpawnRequest?.(spawnRequest) ?? spawnRequest;
      this.assertOpen();
      if (signal?.aborted) throw new Error('Codex process aborted');
      this.child = this.spawn(request, signal);
      this.child.on('close', this.onClose);
      this.child.on('exit', this.onExit);
      this.child.on('close', this.observeExit);
      this.child.on('exit', this.observeExit);
      // This capture-free listener outlives cleanup: late child errors must not
      // become uncaught host exceptions after the bounded close has settled.
      this.child.on('error', () => undefined);
      this.child.on('error', this.onError);
      // Off-thread spawn may report a handle and then fail without an exit event.
      void this.child.whenSpawned?.then(
        (pid) => {
          if (pid === null) this.observeExit();
        },
        () => undefined,
      );
      this.child.stdout?.on('data', this.onData);
      this.child.stdout?.on('error', this.onError);
      this.child.stdin?.on('error', this.onError);
      this.child.stderr?.on('error', this.onError);
      this.child.stderr?.on('data', this.onStderr);
      this.abortSignal = signal;
      signal?.addEventListener('abort', this.onAbort, { once: true });
      if (signal?.aborted) this.onAbort();
      if (!this.child.stdin || !this.child.stdout)
        throw new Error('Codex process streams unavailable');
      const initialized = validateCodexResult(
        'initialize',
        await this.sendRequest(
          'initialize',
          {
            clientInfo: { name: 'ptah', version: '1' },
            // Required for granular approval policy.
            capabilities: { experimentalApi: true },
          },
          CODEX_INITIALIZE_TIMEOUT_MS,
        ),
      );
      const startupDurationMs =
        (this.orphanCleanup.now ?? Date.now)() - spawnStartedAt;
      try {
        if (
          normalizeCodexHomeKey(initialized.codexHome, process.platform) !==
          normalizeCodexHomeKey(this.profile.normalizedHome, process.platform)
        )
          throw new CodexHomeMismatchError();
      } catch {
        throw new CodexHomeMismatchError();
      }
      this.write({ method: 'initialized' });
      this.assertOpen();
      this.verifiedHome = this.profile.normalizedHome;
      this.ready = true;
      for (const frame of this.bufferedNotifications) {
        try {
          this.handlers.onNotification(frame);
          this.assertOpen();
        } catch (error) {
          this.fail('Codex invalid protocol frame', error, frame.method);
          throw this.failure;
        }
      }
      this.bufferedNotifications.length = 0;
      this.logger?.info('Codex process started', {
        source: this.executable.source,
        version: redactCodexDiagnostics(
          this.executable.version,
          this.#activeSecret,
        ),
        startupDurationMs,
      });
    } catch (error) {
      if (!this.child) this.finishExit();
      this.fail('Codex initialization failed', error, 'initialize');
      throw this.failure;
    }
  }

  private spawn(
    request: ProcessSpawnRequest,
    signal?: AbortSignal,
  ): SpawnedProcessHandle {
    // Every App Server process starts here: lanes, catalog, history, probe,
    // login client and usage client. The host gate runs before any other step.
    assertCodexSpawnAllowed();
    if (
      this.profile.providerId !== 'codex-api' ||
      this.apiCredential === 'history'
    )
      return this.spawner.spawnProcess(request);

    // Only the probed local executable may receive the credential. A wrapper
    // cannot redirect it or replace the startup guards.
    if (
      request.command !== this.selectedExecutable.path ||
      request.args.length !== CODEX_API_APP_SERVER_ARGS.length ||
      CODEX_API_APP_SERVER_ARGS.some(
        (arg, index) => request.args[index] !== arg,
      )
    )
      throw new CodexApiOpenError('codexApiProviderUnsupported');

    let key: string | undefined;
    try {
      key = this.apiCredential?.materializeEnv().PTAH_CODEX_API_KEY;
    } catch {
      throw new CodexApiOpenError('codexApiKeyUnavailable');
    }
    if (!key) throw new CodexApiOpenError('codexApiKeyUnavailable');
    this.assertOpen();
    if (signal?.aborted) throw new Error('Codex process aborted');
    this.#activeSecret = key;
    this.stderr.setActiveSecret(key);
    const env = { ...request.env, PTAH_CODEX_API_KEY: key };
    try {
      const child = this.spawner.spawnProcess({ ...request, env });
      if (signal?.aborted || this.closing)
        Reflect.deleteProperty(env, 'PTAH_CODEX_API_KEY');
      return child;
    } catch {
      Reflect.deleteProperty(env, 'PTAH_CODEX_API_KEY');
      throw new CodexApiOpenError('codexApiProviderUnsupported');
    }
  }

  async request<M extends RequestMethod>(
    method: M,
    params: CodexRequestParams<M>,
    timeoutMs = REQUEST_TIMEOUT_MS,
    options?: { timeoutScope: 'request' },
  ): Promise<CodexRequestResult<M>> {
    this.assertOpen();
    if (!this.ready) throw new Error('Codex process not initialized');
    const result = await this.sendRequest(
      method,
      params,
      timeoutMs,
      options?.timeoutScope === 'request',
    );
    try {
      if (method === 'model/list') {
        const raw = z.object({ data: z.array(z.unknown()) }).safeParse(result);
        const parsed =
          codexRequestSchemas['model/list'].result.safeParse(result);
        if (raw.success && parsed.success) {
          const skipped = raw.data.data.length - parsed.data.data.length;
          if (skipped > 0)
            this.logger?.debug('Codex model entries skipped', {
              count: Math.min(skipped, 100),
              reason: 'invalidModelEntry',
            });
        }
      }
      return validateCodexResult(method, result);
    } catch (error) {
      // receive() normally validates first; keep the same safe diagnostic if
      // a future schema transform makes this second validation fail.
      if (error instanceof CodexProtocolError && error.code === 'invalidResult')
        this.logger?.warn('Codex response result rejected', {
          method: redactCodexDiagnostics(method),
          issues: JSON.stringify(error.issues),
        });
      throw error;
    }
  }

  private sendRequest(
    method: keyof typeof codexRequestSchemas,
    params: unknown,
    timeout: number,
    requestLocalTimeout = false,
  ): Promise<unknown> {
    this.assertOpen();
    if (this.pending.size >= MAX_PENDING)
      return Promise.reject(new Error('Codex request limit reached'));
    const optional = requestLocalTimeout || method === 'skills/list';
    const id = optional ? this.lastOptionalRequestId - 1 : this.nextId + 1;
    const frame = { id, method, params };
    validateCodexFrame(frame);
    // Measure the exact JSON we will write, including the proposed ID, before
    // registering the request. Only an oversized turn is a local refusal.
    const serialized = serializeFrame(frame);
    if (serialized.byteSize > CODEX_OUTBOUND_FRAME_BYTES) {
      if (method !== 'turn/start' && method !== 'turn/steer') {
        this.fail(
          'Codex request write failed',
          new Error('Codex outbound queue limit reached'),
          method,
        );
        throw this.failure;
      }
      this.logger?.warn('Codex turn refused', {
        method,
        stage: 'frame',
        byteSize: serialized.byteSize,
        limitBytes: CODEX_OUTBOUND_FRAME_BYTES,
        category: 'frame-too-large',
      });
      throw new CodexTurnTooLargeError('frame', CODEX_OUTBOUND_FRAME_BYTES);
    }
    if (optional) this.lastOptionalRequestId = id;
    else this.nextId = id;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        if (optional) {
          this.pending.delete(id);
          reject(
            new Error(
              method === 'skills/list'
                ? 'Codex skill catalog timed out'
                : 'Codex optional request timed out',
            ),
          );
          return;
        }
        this.fail('Codex request timed out', undefined, method);
      }, timeout);
      this.pending.set(id, { method, resolve, reject, timer });
      try {
        this.writeSerialized(serialized);
      } catch (error) {
        this.fail('Codex request write failed', error, method);
      }
    });
  }

  private readonly onData = (chunk: unknown): void => {
    if (this.closing) return;
    let method: string | undefined;
    try {
      if (!Buffer.isBuffer(chunk)) throw new Error('Invalid stream chunk');
      let offset = 0;
      while (offset < chunk.length && !this.closing) {
        method = undefined;
        const newline = chunk.indexOf(10, offset);
        const end = newline < 0 ? chunk.length : newline;
        const length = end - offset;
        const byteSize = this.frameBytes + length;
        if (byteSize > INBOUND_FRAME_BYTES)
          throw new CodexInboundFrameLimitError(byteSize);
        // Grow only when needed; small frames retain the cheap initial buffer.
        if (byteSize > this.frameBuffer.length)
          this.frameBuffer = Buffer.concat(
            [this.frameBuffer],
            Math.min(
              INBOUND_FRAME_BYTES,
              Math.max(byteSize, this.frameBuffer.length * 2),
            ),
          );
        chunk.copy(this.frameBuffer, this.frameBytes, offset, end);
        this.frameBytes += length;
        if (newline < 0) break;
        const bytes = this.frameBuffer.subarray(0, this.frameBytes);
        this.frameBytes = 0;
        const line = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
        if (this.#activeSecret && line.includes(this.#activeSecret))
          throw new Error('codexApiConfigRejected');
        const value: unknown = JSON.parse(line);
        // The frame is consumed; return a grown buffer to the cheap initial
        // size so one large response does not stay allocated for the process
        // lifetime. frameBytes is 0 here, so no partial frame is lost.
        if (this.frameBuffer.length > INITIAL_FRAME_BUFFER_BYTES)
          this.frameBuffer = Buffer.alloc(INITIAL_FRAME_BUFFER_BYTES);
        if (typeof value === 'object' && value !== null) {
          if ('method' in value && typeof value.method === 'string')
            method = value.method;
          else if ('id' in value && typeof value.id === 'number')
            method = this.pending.get(value.id)?.method;
        }
        this.receive(value);
        offset = end + 1;
      }
    } catch (error) {
      this.fail('Codex invalid protocol frame', error, method);
    }
  };

  private receive(value: unknown): void {
    if (
      this.toolsOff &&
      typeof value === 'object' &&
      value !== null &&
      !('id' in value) &&
      'method' in value &&
      typeof value.method === 'string'
    ) {
      const { method } = value;
      if (
        (method.startsWith('item/') &&
          !PASSIVE_ITEM_NOTIFICATIONS.has(method)) ||
        method === 'turn/plan/updated' ||
        method === 'turn/diff/updated' ||
        method === 'mcpServer/event/stream/notification'
      ) {
        throw new Error('Codex tools-off thread reported tool activity');
      }
    }
    // Lookup supplies validation context only; no correlation is settled before validation.
    const id =
      typeof value === 'object' && value !== null && 'id' in value
        ? value.id
        : undefined;
    const pending = typeof id === 'number' ? this.pending.get(id) : undefined;
    // Validate the envelope before replying to an unsupported server request.
    const unsupported = z
      .object({
        jsonrpc: z.literal('2.0').optional(),
        emittedAtMs: z.number().int().nonnegative().optional(),
        id: z.union([z.string(), z.number().int()]),
        method: z.string(),
        params: z.json().optional(),
      })
      .safeParse(value);
    if (
      this.ready &&
      unsupported.success &&
      !Object.hasOwn(codexServerRequestSchemas, unsupported.data.method) &&
      !Object.hasOwn(codexRequestSchemas, unsupported.data.method)
    ) {
      if (this.toolsOff)
        throw new Error('Codex tools-off thread received a server request');
      if (this.approvals.has(unsupported.data.id))
        throw new Error('Duplicate server request');
      this.write(
        {
          id: unsupported.data.id,
          error: { code: -32601, message: 'Method not found' },
        },
        'initialize',
      );
      return;
    }
    const detachedOptionalReply =
      !pending &&
      typeof id === 'number' &&
      Number.isInteger(id) &&
      id < 0 &&
      id >= this.lastOptionalRequestId;
    let frame: CodexProtocolFrame;
    try {
      frame = validateCodexFrame(
        value,
        detachedOptionalReply ? null : pending?.method,
      );
    } catch (error) {
      // unknownMethod is raised only after envelope validation. Requests and
      // malformed envelopes must retain their existing failure behaviour.
      if (
        error instanceof CodexProtocolError &&
        error.code === 'unknownMethod' &&
        typeof value === 'object' &&
        value !== null &&
        !('id' in value) &&
        'method' in value &&
        typeof value.method === 'string'
      ) {
        if (
          !this.unknownNotificationMethods.has(value.method) &&
          this.unknownNotificationMethods.size <
            MAX_UNKNOWN_NOTIFICATION_METHODS
        ) {
          this.unknownNotificationMethods.add(value.method);
          this.logger?.debug('Codex unknown notification ignored', {
            method: redactCodexDiagnostics(value.method, this.#activeSecret),
          });
        }
        return;
      }
      // A known response result is request-local. The validator checks the
      // envelope first, so malformed framing still fails closed in onData.
      if (
        pending &&
        typeof id === 'number' &&
        error instanceof CodexProtocolError &&
        error.code === 'invalidResult' &&
        error.method === pending.method
      ) {
        clearTimeout(pending.timer);
        this.pending.delete(id);
        this.logger?.warn('Codex response result rejected', {
          method: redactCodexDiagnostics(pending.method),
          issues: JSON.stringify(error.issues),
        });
        pending.reject(error);
        return;
      }
      throw error;
    }
    if ('method' in frame) {
      if ('id' in frame) {
        if (this.toolsOff)
          throw new Error('Codex tools-off thread received a server request');
        if (
          !this.ready ||
          !Object.hasOwn(codexServerRequestSchemas, frame.method)
        )
          throw new Error('Unexpected server request');
        this.dispatchApproval(frame);
      } else {
        if (!this.initializeResponseReceived || frame.method === 'initialized')
          throw new Error('Unexpected notification');
        if (!this.ready) {
          if (this.bufferedNotifications.length >= MAX_BUFFERED_NOTIFICATIONS)
            throw new Error(
              'Codex pre-ready notification buffer limit reached',
            );
          this.bufferedNotifications.push(frame);
          return;
        }
        this.handlers.onNotification(frame);
      }
      return;
    }
    if (detachedOptionalReply) return;
    if (!pending || typeof frame.id !== 'number')
      throw new Error('Unknown response');
    clearTimeout(pending.timer);
    this.pending.delete(frame.id);
    if ('error' in frame) {
      this.logger?.debug('Codex request rejected', {
        reason: 'Codex request rejected',
        method: redactCodexDiagnostics(pending.method),
        rpcCode: frame.error.code,
      });
      const race =
        (pending.method === 'turn/steer' ||
          pending.method === 'turn/interrupt') &&
        /expected.?turn.?id|no active turn|turn.*(?:not active|not found|mismatch|completed)/i.test(
          frame.error.message,
        );
      pending.reject(
        frame.error.code === -32601
          ? new CodexUnsupportedMethodError(
              pending.method,
              this.selectedExecutable.version,
              this.selectedExecutable.source,
            )
          : new CodexRequestRejectedError(
              pending.method,
              frame.error.code,
              race ? 'codexTurnNoLongerActive' : 'codexRequestRejected',
              pending.method === 'thread/read' &&
                /^thread(?: [^\r\n]{1,200})? not found\.?$/i.test(
                  frame.error.message,
                ),
            ),
      );
    } else {
      if (pending.method === 'initialize')
        this.initializeResponseReceived = true;
      pending.resolve(frame.result);
    }
  }

  private dispatchApproval(frame: ServerRequest): void {
    if (this.approvals.size >= MAX_PENDING || this.approvals.has(frame.id))
      throw new Error('Approval limit or duplicate');
    const controller = new AbortController();
    const timer = setTimeout(
      () => this.fail('Codex approval timed out', undefined, frame.method),
      300_000,
    );
    const approval = { controller, timer };
    this.approvals.set(frame.id, approval);
    void Promise.resolve()
      .then(() => {
        if (controller.signal.aborted) return undefined;
        return this.handlers.onRequest(frame, controller.signal);
      })
      .then((result) => {
        if (this.closing || this.approvals.get(frame.id) !== approval) return;
        this.write({ id: frame.id, result }, frame.method);
        clearTimeout(timer);
        this.approvals.delete(frame.id);
      })
      .catch((error: unknown) =>
        this.fail('Codex server request failed', error, frame.method),
      );
  }

  private write(frame: unknown, responseMethod?: string): void {
    this.assertOpen();
    validateCodexFrame(frame, responseMethod);
    this.writeSerialized(serializeFrame(frame), responseMethod);
  }

  private writeSerialized(
    { json, byteSize }: SerializedFrame,
    responseMethod?: string,
  ): void {
    this.assertOpen();
    if (byteSize > OUTBOUND_FRAME_BYTES)
      throw new Error('Codex outbound queue limit reached');
    const bytes = Buffer.from(json + '\n');
    if (this.#activeSecret && bytes.includes(this.#activeSecret))
      throw new Error('codexApiConfigRejected');
    if (this.queuedBytes + bytes.length > QUEUED_BYTES)
      throw new Error('Codex outbound queue limit reached');
    if (!this.child?.stdin) throw new Error('Codex stdin unavailable');
    this.queuedBytes += bytes.length;
    this.child.stdin.write(bytes, (error?: Error | null) => {
      this.queuedBytes = Math.max(0, this.queuedBytes - bytes.length);
      if (error) this.fail('Codex stdin failed', error, responseMethod);
    });
  }

  private assertOpen(): void {
    if (this.closing || this.failure)
      throw this.failure ?? new Error('Codex process closed');
  }

  private get toolsOff(): boolean {
    return (
      this.profile.consumer === 'background' &&
      this.profile.background?.toolPolicy === 'none'
    );
  }
  private readonly onStderr = (chunk: unknown): void => {
    if (typeof chunk === 'string' || Buffer.isBuffer(chunk))
      this.stderr.append(chunk);
  };
  private readonly onError = (error: unknown): void => {
    this.fail('Codex process failed', error);
  };
  private readonly onAbort = (): void => {
    this.fail('Codex process aborted');
  };
  private readonly onExit = (): void => {
    if (this.exitObserved) return;
    this.exitObserved = true;
    const child = this.child;
    // Query when the root exits by itself. After a host tree kill, query only
    // when the tree kill reports failure.
    this.cleanupOrphans(child);
    this.fail('Codex process exited');
  };
  private readonly onClose = (): void => {
    this.closed = true;
    this.fail('Codex process closed');
    this.cleanup();
    this.finishClose?.();
  };

  private readonly observeExit = (): void => {
    if (
      this.profile.consumer === 'background' &&
      process.platform !== 'win32' &&
      this.child?.pid
    ) {
      this.treeStop ??= this.stopPosixTree(this.child.pid, true);
    }
    this.exitObserved = true;
    if (this.treeRootExit)
      this.treeRootExit.at = (this.orphanCleanup.now ?? Date.now)();
    this.child?.off('close', this.observeExit);
    this.child?.off('exit', this.observeExit);
    this.finishExit();
  };

  private logCleanupError(message: string, error: Error): void {
    this.logger?.error(
      message,
      this.profile.providerId === 'codex-api' ? new Error(message) : error,
    );
  }

  private fail(message: string, cause?: unknown, method?: string): void {
    const first = !this.failure;
    const failedMethod =
      method ??
      (cause instanceof CodexProtocolError ||
      cause instanceof CodexRequestRejectedError
        ? cause.method
        : undefined) ??
      (this.pending.size === 1
        ? this.pending.values().next().value?.method
        : undefined);
    this.failure ??=
      cause instanceof CodexApiOpenError ||
      cause instanceof CodexHomeMismatchError ||
      cause instanceof CodexUnsupportedMethodError ||
      isCodexSpawnRefusal(cause)
        ? cause
        : new CodexProcessFailureError(
            message,
            failedMethod,
            this.profile.providerId === 'codex-api' ? undefined : { cause },
          );
    if (first) {
      const spawnStartedAt = this.spawnStartedAt;
      const initializeTimeout =
        message === 'Codex request timed out' &&
        failedMethod === 'initialize' &&
        spawnStartedAt !== undefined;
      const metadata = {
        reason: message,
        ...(failedMethod
          ? { method: redactCodexDiagnostics(failedMethod, this.#activeSecret) }
          : {}),
        ...(cause instanceof CodexRequestRejectedError
          ? { rpcCode: cause.rpcCode }
          : {}),
        ...(cause instanceof CodexInboundFrameLimitError
          ? { byteSize: cause.byteSize }
          : {}),
        ...(initializeTimeout && spawnStartedAt !== undefined
          ? {
              elapsedMs:
                (this.orphanCleanup.now ?? Date.now)() - spawnStartedAt,
              timeoutMs: CODEX_INITIALIZE_TIMEOUT_MS,
            }
          : {}),
      };
      if (initializeTimeout)
        this.logger?.warn('Codex process failure', metadata);
      else this.logger?.debug('Codex process failure', metadata);
    }
    void this.close();
  }

  /** Stops sends immediately; forces kill and releases listeners after a one-second ceiling. */
  close(): Promise<void> {
    if (this.closePromise) return this.closePromise;
    // The context may observe child exit first and close us before our own
    // exit/close listener runs. Preserve the outstanding RPC method then.
    if (
      !this.failure &&
      this.child &&
      childHasExited(this.child) &&
      this.pending.size > 0
    ) {
      const method =
        this.pending.size === 1
          ? this.pending.values().next().value?.method
          : undefined;
      this.failure = new CodexProcessFailureError(
        'Codex process exited',
        method,
      );
    }
    this.closePromise = new Promise<void>((resolve) => {
      this.finishClose = resolve;
    });
    this.closing = true;
    this.ready = false;
    this.bufferedNotifications.length = 0;
    this.unknownNotificationMethods.clear();
    const error = this.failure ?? new Error('Codex process closed');
    for (const entry of this.pending.values()) {
      clearTimeout(entry.timer);
      entry.reject(error);
    }
    this.pending.clear();
    for (const entry of this.approvals.values()) {
      clearTimeout(entry.timer);
      entry.controller.abort();
    }
    this.approvals.clear();
    this.frameBuffer = Buffer.alloc(0);
    this.frameBytes = 0;
    this.abortSignal?.removeEventListener('abort', this.onAbort);
    if (!this.child || this.closed) {
      if (!this.child) this.finishExit();
      this.cleanup();
      this.finishClose?.();
    } else {
      this.killTimer = setTimeout(() => {
        this.killTimer = undefined;
        // The legacy close deadline bounds shutdown work. The exit receipt
        // stays attached until the child actually emits exit or close.
        if (!this.closed) {
          const child = this.child;
          if (
            child &&
            !this.treeStop &&
            !this.forcedExit &&
            !this.exitObserved &&
            !childHasExited(child)
          ) {
            if (child.pid && process.platform === 'win32') {
              child.off('exit', this.onExit);
              this.treeStop = this.stopWindowsTree(child.pid);
            } else if (child.pid && this.profile.consumer === 'background') {
              this.treeStop = this.stopPosixTree(child.pid);
            } else {
              try {
                child.kill('SIGKILL');
              } catch (failure: unknown) {
                const error =
                  failure instanceof Error
                    ? failure
                    : new Error(String(failure));
                this.failure ??=
                  this.profile.providerId === 'codex-api'
                    ? new Error('Codex process kill failed')
                    : error;
                this.logCleanupError('Codex process kill failed', error);
              }
            }
          }
          if (!this.exitObserved)
            this.logger?.warn('Codex process settlement failed', {
              code: 'settlement-timeout',
              ...(child?.pid === undefined ? {} : { pid: child.pid }),
            });
        }
        this.cleanup();
        this.finishClose?.();
      }, 1000);
      try {
        this.child.stdin?.end();
      } catch {
        this.failure ??= new Error('Codex stdin close failed');
      }
    }
    return this.closePromise;
  }

  dispose(): Promise<void> {
    return this.close();
  }

  /** Fence an unstarted app server or immediately reap the owned process tree. */
  forceKill(): Promise<void> {
    this.forcedExit ??= this.forceKillAndConfirm();
    return this.forcedExit;
  }

  private async forceKillAndConfirm(): Promise<void> {
    const child = this.child;
    void this.close();
    const terminate = async () => {
      if (!child) return;
      const pid = child.pid ?? (await child.whenSpawned);
      if (pid && !this.exitObserved && !childHasExited(child)) {
        if (process.platform === 'win32') {
          child.off('exit', this.onExit);
          this.treeStop ??= this.stopWindowsTree(pid);
        } else {
          this.treeStop ??= this.stopPosixTree(pid);
        }
        await this.treeStop;
      }
    };
    const timer = new AbortController();
    try {
      await Promise.race([
        Promise.all([terminate(), this.exited]),
        delay(3500, undefined, { ref: false, signal: timer.signal }).then(
          () => {
            throw new Error('Codex emergency exit was not confirmed');
          },
        ),
      ]);
    } finally {
      timer.abort();
    }
  }

  private stopPosixTree(pid: number, groupOnly = false): Promise<void> {
    return killProcessTree(
      pid,
      'SIGKILL',
      () => {
        this.settlementFailure ??= new Error(
          'Codex process tree settlement failed',
        );
      },
      { groupOnly },
    );
  }

  private stopWindowsTree(pid: number): Promise<void> {
    const rootExit: { at?: number } = {};
    this.treeRootExit = rootExit;
    return killProcessTree(pid, 'SIGKILL', (failure: unknown) => {
      const error =
        failure instanceof Error ? failure : new Error(String(failure));
      this.failure ??=
        this.profile.providerId === 'codex-api'
          ? new Error('Codex process tree kill failed')
          : error;
      this.settlementFailure ??= new Error(
        'Codex process tree settlement failed',
      );
      this.logCleanupError('Codex process tree kill failed', error);
      const child = this.child;
      if (!child) return;
      const cleanup = () => this.cleanupOrphans(child, rootExit.at);
      if (this.exitObserved || childHasExited(child)) {
        cleanup();
        return;
      }
      void this.rootExit.then(cleanup);
      try {
        child.kill('SIGKILL');
      } catch (killFailure: unknown) {
        const killError =
          killFailure instanceof Error
            ? killFailure
            : new Error(String(killFailure));
        this.logCleanupError('Codex process fallback kill failed', killError);
      }
    });
  }

  private cleanupOrphans(
    child: SpawnedProcessHandle | undefined,
    exitedAt?: number,
  ): void {
    if (this.orphanCleanupDone) return;
    const pid = child?.pid;
    const startedAt = this.spawnStartedAt;
    if (
      process.platform !== 'win32' ||
      !pid ||
      !Number.isSafeInteger(pid) ||
      pid <= 0 ||
      startedAt === undefined
    )
      return;
    const report = (error: Error) => {
      this.settlementFailure ??= new Error(
        'Codex orphan descendant settlement failed',
      );
      this.logCleanupError('Codex orphan descendant cleanup failed', error);
    };
    const orphans = new WindowsOrphanDescendants(
      pid,
      startedAt,
      exitedAt ?? (this.orphanCleanup.now ?? Date.now)(),
      this.orphanCleanup.query ?? queryOrphanProcesses,
      this.orphanCleanup.kill ?? killOrphanDescendant,
      report,
    );
    // degradation-audit: reported - orphan cleanup failures are reported through the `report` callback.
    this.orphanCleanupDone = Promise.resolve()
      .then(() => orphans.stop())
      .catch(report);
  }

  private cleanup(): void {
    if (this.killTimer) clearTimeout(this.killTimer);
    this.killTimer = undefined;
    this.child?.off('close', this.onClose);
    this.child?.off('exit', this.onExit);
    this.child?.off('error', this.onError);
    this.child?.stdout?.off('data', this.onData);
    this.child?.stdout?.off('error', this.onError);
    this.child?.stdin?.off('error', this.onError);
    this.child?.stderr?.off('error', this.onError);
    this.child?.stderr?.off('data', this.onStderr);
    if (this.#activeSecret) {
      this.#activeSecret = undefined;
      this.stderr.setActiveSecret('');
    }
    this.queuedBytes = 0;
  }
}
