/**
 * Spaces (issue 2016): the JSON-RPC bridge between a Space frame and Ptah
 * (`implementation-plan.md` 3.4 and 7; MCP Apps spec 2026-01-26).
 *
 * One instance for each frame load. The rule numbers in this file are the
 * numbers of plan section 3.4.
 */
import {
  SPACE_BRIDGE_ERROR,
  SPACE_BRIDGE_FLOOD_LIMIT,
  SPACE_BRIDGE_MAX_MESSAGE_BYTES,
  SPACE_BRIDGE_PRE_INIT_METHODS,
  SPACE_BRIDGE_PROTOCOL_VERSION,
  SPACE_BRIDGE_RATE,
  SPACE_HOST_EXTENSION,
  SPACE_PROMPT_RATE,
  SpaceBridgeIdSchema,
  SpaceFloodMeter,
  SpaceNavigateParamsSchema,
  SpaceNavigateResultSchema,
  SpaceTokenBucket,
  parseSpaceInbound,
  spaceOrigin,
  type SpaceBridgeErrorObject,
  type SpaceBridgeId,
  type SpaceInboundParse,
  type SpaceLocationChangedParams,
  type SpaceNavigateParams,
  type SpaceNavigateResult,
  type SpacePromptRequest,
  type SpaceSelectionItem,
} from '@ptah-extension/shared/mcp-apps-contracts';
import type { SpaceHostContext } from './space-host-context';
import type {
  SpaceAppOutcome,
  SpaceAppRequest,
  SpaceHostPort,
  SpaceLaunch,
  SpaceRef,
  SpaceReport,
} from './space-host-port';
import { fitsJsonBytes } from './space-message-size';

/** The same limit as in main, so that a late navigation is not sent. */
export const SPACE_NAVIGATE_TIMEOUT_MS = 15_000;
export const SPACE_TEARDOWN_TIMEOUT_MS = 2_000;

export type SpaceTeardownReason = 'reloaded' | 'flood';

export type SpaceBridgeRequestFailure =
  | 'superseded'
  | 'timeout'
  | 'closed'
  /** The app answered with an error. Its text is not kept. */
  | 'refused'
  | 'invalid-response';

export class SpaceBridgeRequestError extends Error {
  /** The JSON-RPC code, for a failure that has one. */
  readonly code: number | undefined;

  constructor(readonly reason: SpaceBridgeRequestFailure) {
    super(reason);
    this.name = 'SpaceBridgeRequestError';
    this.code =
      reason === 'superseded' ? SPACE_BRIDGE_ERROR.superseded : undefined;
  }
}

export interface SpaceBridgeOptions {
  readonly frame: HTMLIFrameElement;
  readonly launch: SpaceLaunch;
  readonly port: SpaceHostPort;
  readonly context: SpaceHostContext;
  readonly visible: boolean;
  /** The bridge is already disposed when it calls this. */
  readonly onTeardown: (reason: SpaceTeardownReason) => void;
  readonly now?: () => number;
  readonly onReport?: (report: SpaceReport) => void;
  readonly onAppError?: (error: SpaceBridgeErrorObject) => void;
  readonly onPrompt?: (request: SpacePromptRequest) => boolean;
}

interface PendingRequest {
  readonly id: string;
  readonly method: string;
  readonly params: unknown;
  readonly resolve: (result: unknown) => void;
  readonly reject: (error: SpaceBridgeRequestError) => void;
  readonly timer: ReturnType<typeof setTimeout>;
}

type SpaceInboundRequest = Extract<SpaceInboundParse, { kind: 'request' }>;
type SpaceInboundNotification = Extract<
  SpaceInboundParse,
  { kind: 'notification' }
>;
type SpaceInboundResponse = Extract<SpaceInboundParse, { kind: 'response' }>;

const sameValues = (
  a: Readonly<Record<string, string>>,
  b: Readonly<Record<string, string>>,
): boolean => {
  const names = Object.keys(a);
  return (
    names.length === Object.keys(b).length &&
    names.every((name) => a[name] === b[name])
  );
};

export class SpaceBridge {
  private readonly frame: HTMLIFrameElement;
  private readonly launch: SpaceLaunch;
  private readonly space: SpaceRef;
  private readonly port: SpaceHostPort;
  private readonly onReport: SpaceBridgeOptions['onReport'];
  private readonly onAppError: SpaceBridgeOptions['onAppError'];
  private readonly onPrompt: SpaceBridgeOptions['onPrompt'];
  private readonly onTeardown: (reason: SpaceTeardownReason) => void;
  private readonly origin: string;
  private readonly bucket: SpaceTokenBucket;
  private readonly promptBucket: SpaceTokenBucket;
  private readonly flood: SpaceFloodMeter;

  private phase: 'new' | 'greeted' | 'open' | 'disposed' = 'new';
  private context: SpaceHostContext;
  /** The context that the app knows. */
  private announced: SpaceHostContext;
  private visible: boolean;
  private currentPath: string | null = null;
  private nextId = 1;
  private readonly pending = new Map<string, PendingRequest>();
  /** The newest navigation from before `initialized`. */
  private held: PendingRequest | null = null;

  constructor(options: SpaceBridgeOptions) {
    this.frame = options.frame;
    this.launch = options.launch;
    const { host, spaceKey } = options.launch;
    const { instanceId, spaceId } = options.launch;
    this.space = { host, spaceKey, instanceId, spaceId };
    this.onReport = options.onReport;
    this.onAppError = options.onAppError;
    this.onPrompt = options.onPrompt;
    this.port = options.port;
    this.onTeardown = options.onTeardown;
    this.origin = spaceOrigin(host);
    this.bucket = new SpaceTokenBucket({
      ...SPACE_BRIDGE_RATE,
      now: options.now,
    });
    this.promptBucket = new SpaceTokenBucket({
      ...SPACE_PROMPT_RATE,
      now: options.now,
    });
    this.flood = new SpaceFloodMeter({
      ...SPACE_BRIDGE_FLOOD_LIMIT,
      now: options.now,
    });
    this.context = options.context;
    this.announced = options.context;
    this.visible = options.visible;
    window.addEventListener('message', this.onMessage);
  }

  /** Rejects with `SpaceBridgeRequestError`, or with a Zod error for bad params. */
  async navigate(params: SpaceNavigateParams): Promise<SpaceNavigateResult> {
    const checked = SpaceNavigateParamsSchema.parse(params);
    const result = SpaceNavigateResultSchema.safeParse(
      await this.request(
        'ptah/space/navigate',
        checked,
        SPACE_NAVIGATE_TIMEOUT_MS,
      ),
    );
    if (!result.success) throw new SpaceBridgeRequestError('invalid-response');
    return { path: result.data.path };
  }

  updateContext(context: SpaceHostContext): void {
    this.context = context;
    if (this.phase === 'open') this.announceContext();
  }

  setVisible(visible: boolean): void {
    if (visible === this.visible) return;
    this.visible = visible;
    if (this.phase === 'open') this.announceVisibility();
  }

  /** Lets the app finish its work. Resolves also when the app does not answer. */
  async requestTeardown(): Promise<void> {
    if (this.phase !== 'open') return;
    try {
      await this.request('ui/resource-teardown', {}, SPACE_TEARDOWN_TIMEOUT_MS);
    } catch (error: unknown) {
      // Each failure of the app ends in the same way: the frame goes.
      if (!(error instanceof SpaceBridgeRequestError)) throw error;
    }
  }

  dispose(): void {
    if (this.phase === 'disposed') return;
    this.phase = 'disposed';
    window.removeEventListener('message', this.onMessage);
    const open = [...this.pending.values()];
    if (this.held) open.push(this.held);
    for (const request of open) this.fail(request, 'closed');
  }

  private readonly onMessage = (event: MessageEvent<unknown>): void => {
    const target = this.frame.contentWindow;
    if (target === null || event.source !== target) return; // Rule 1
    if (event.origin !== this.origin) return; // Rule 2

    const message = event.data;
    // Rule 3
    if (!fitsJsonBytes(message, SPACE_BRIDGE_MAX_MESSAGE_BYTES)) {
      this.countDrop();
      return;
    }
    // Rule 4
    if (!this.bucket.tryTake()) {
      const id = requestIdOf(message);
      if (id !== null) {
        this.replyError(id, {
          code: SPACE_BRIDGE_ERROR.rateLimited,
          message: 'rate limited',
        });
      }
      this.countDrop();
      return;
    }
    // Rule 5
    const inbound = parseSpaceInbound(message);
    if (!inbound.ok) {
      if (inbound.reply) {
        const { id, ...error } = inbound.reply;
        this.replyError(id, error);
      }
      return;
    }
    if (inbound.kind === 'response') {
      this.settle(inbound);
      return;
    }
    // Rule 6
    if (
      this.phase !== 'open' &&
      !SPACE_BRIDGE_PRE_INIT_METHODS.has(inbound.method)
    )
      return;

    if (inbound.kind === 'request') this.onRequest(inbound);
    else this.onNotification(inbound);
  };

  // `parseSpaceInbound` checked the params of each method, so the casts below
  // name the checked shape.
  private onRequest({ id, method, params }: SpaceInboundRequest): void {
    switch (method) {
      case 'ui/initialize':
        this.initialize(id);
        return;
      case 'ping':
        this.reply(id, {});
        return;
      case 'tools/call': {
        const call = params as {
          name: string;
          arguments?: Record<string, unknown>;
        };
        void this.forward(id, {
          method,
          params: {
            name: call.name,
            ...(call.arguments ? { arguments: call.arguments } : {}),
          },
        });
        return;
      }
      case 'resources/read': {
        const { uri } = params as { uri: string };
        void this.forward(id, { method, params: { uri } });
        return;
      }
      case 'ui/open-link':
        void this.openLink(id, (params as { url: string }).url);
        return;
      case 'ui/message':
      case 'ptah/space/submit-prompt':
        this.submitPrompt(id, params as SpacePromptRequest);
        return;
    }
  }

  private onNotification({ method, params }: SpaceInboundNotification): void {
    switch (method) {
      case 'ui/notifications/initialized':
        if (this.phase === 'greeted') this.open();
        return;
      case 'ptah/space/location-changed': {
        const { path, title } = params as SpaceLocationChangedParams;
        if (path === this.currentPath) return;
        this.currentPath = path;
        this.report({ kind: 'location', path, title });
        return;
      }
      case 'ptah/space/selection-changed': {
        const { items } = params as { items: SpaceSelectionItem[] };
        this.report({
          kind: 'selection',
          items: items.map(({ type, id, label }) => ({ type, id, label })),
        });
        return;
      }
      case 'ptah/space/menu-changed':
        this.report({ kind: 'menu' });
        return;
    }
  }

  private report(report: SpaceReport): void {
    this.port.report(this.space, report);
    this.onReport?.(report);
  }

  private initialize(id: SpaceBridgeId): void {
    if (this.phase !== 'new') {
      this.tearDown('reloaded'); // Rule 8
      return;
    }
    this.phase = 'greeted';
    this.announced = this.context;
    const { theme, locale, styleVariables, chatOpen } = this.context;
    const { clientWidth: width, clientHeight: height } = this.frame;
    this.reply(id, {
      protocolVersion: SPACE_BRIDGE_PROTOCOL_VERSION,
      hostInfo: { name: 'Ptah', version: this.launch.hostVersion },
      hostCapabilities: {
        serverTools: {},
        serverResources: {},
        ...(this.port.supportsOpenLink !== false ? { openLinks: {} } : {}),
        experimental: SPACE_HOST_EXTENSION,
      },
      hostContext: {
        theme,
        locale,
        chatOpen,
        timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
        platform: 'desktop',
        displayMode: 'fullscreen',
        // A hidden frame has no size yet.
        ...(width > 0 && height > 0
          ? { containerDimensions: { width, height } }
          : {}),
        styles: { variables: styleVariables },
        ...(this.launch.toolInfo === undefined
          ? {}
          : { toolInfo: this.launch.toolInfo }),
      },
    });
  }

  /** The order of these messages is fixed (plan 7.2). */
  private open(): void {
    this.phase = 'open';
    this.notify('ui/notifications/tool-input', {
      arguments: { path: this.launch.path },
    });
    this.notify('ui/notifications/tool-result', this.launch.launchResult);
    this.announceVisibility();
    this.announceContext();
    const held = this.held;
    this.held = null;
    if (held) this.sendRequest(held);
  }

  private announceVisibility(): void {
    this.notify('ptah/space/visibility-changed', { visible: this.visible });
  }

  private announceContext(): void {
    const { theme, locale, styleVariables, chatOpen } = this.context;
    const known = this.announced;
    this.announced = this.context;
    const changes = {
      ...(theme === known.theme ? {} : { theme }),
      ...(locale === known.locale ? {} : { locale }),
      ...(chatOpen === known.chatOpen ? {} : { chatOpen }),
      ...(sameValues(styleVariables, known.styleVariables)
        ? {}
        : { styles: { variables: styleVariables } }),
    };
    if (Object.keys(changes).length > 0)
      this.notify('ui/notifications/host-context-changed', changes);
  }

  private submitPrompt(id: SpaceBridgeId, raw: SpacePromptRequest): void {
    if (!this.promptBucket.tryTake()) {
      this.replyError(id, {
        code: SPACE_BRIDGE_ERROR.rateLimited,
        message: 'rate limited',
      });
      return;
    }
    if (!this.onPrompt) {
      this.replyError(id, {
        code: SPACE_BRIDGE_ERROR.chatUnavailable,
        message: 'Chat unavailable',
      });
      return;
    }
    const request: SpacePromptRequest = {
      prompt: raw.prompt,
      ...(raw.path !== undefined ? { path: raw.path } : {}),
      ...(raw.items !== undefined
        ? {
            items: raw.items.map(({ type, id: itemId, label }) => ({
              type,
              id: itemId,
              label,
            })),
          }
        : {}),
    };
    let accepted: boolean;
    try {
      accepted = this.onPrompt(request);
    } catch {
      // degradation-audit: reported — the app gets an internal error and no details.
      this.replyError(id, {
        code: SPACE_BRIDGE_ERROR.internalError,
        message: 'Internal error',
      });
      return;
    }
    if (accepted) {
      this.reply(id, { delivered: true });
    } else {
      this.replyError(id, {
        code: SPACE_BRIDGE_ERROR.chatUnavailable,
        message: 'Chat unavailable',
      });
    }
  }

  private async forward(
    id: SpaceBridgeId,
    request: SpaceAppRequest,
  ): Promise<void> {
    const outcome = await this.ask(() =>
      this.port.appRequest(this.space, request),
    );
    if (outcome.ok) {
      this.reply(id, outcome.result);
    } else {
      this.replyError(id, outcome.error);
      this.onAppError?.(outcome.error);
    }
  }

  private async openLink(id: SpaceBridgeId, url: string): Promise<void> {
    const outcome = await this.ask(() => this.port.openLink(this.space, url));
    if (outcome.ok) this.reply(id, {});
    else this.replyError(id, outcome.error);
  }

  /** A failure of the port itself is internal: the app gets no details. */
  private async ask(
    call: () => Promise<SpaceAppOutcome>,
  ): Promise<SpaceAppOutcome> {
    try {
      return await call();
    } catch {
      return {
        ok: false,
        error: {
          code: SPACE_BRIDGE_ERROR.internalError,
          message: 'Internal error',
        },
      };
    }
  }

  private request(
    method: string,
    params: unknown,
    timeoutMs: number,
  ): Promise<unknown> {
    if (this.phase === 'disposed')
      return Promise.reject(new SpaceBridgeRequestError('closed'));
    return new Promise((resolve, reject) => {
      const request: PendingRequest = {
        id: `ptah-${this.nextId++}`,
        method,
        params,
        resolve,
        reject,
        timer: setTimeout(() => this.fail(request, 'timeout'), timeoutMs),
      };
      if (this.phase === 'open') {
        this.sendRequest(request);
        return;
      }
      if (this.held) this.fail(this.held, 'superseded');
      this.held = request;
    });
  }

  private sendRequest(request: PendingRequest): void {
    this.pending.set(request.id, request);
    const { id, method, params } = request;
    this.post({ id, method, params });
  }

  private settle(response: SpaceInboundResponse): void {
    const request = this.pending.get(String(response.id));
    if (!request) return;
    if ('error' in response) {
      this.fail(request, 'refused');
      return;
    }
    this.release(request);
    request.resolve(response.result);
  }

  private fail(
    request: PendingRequest,
    reason: SpaceBridgeRequestFailure,
  ): void {
    this.release(request);
    request.reject(new SpaceBridgeRequestError(reason));
  }

  private release(request: PendingRequest): void {
    clearTimeout(request.timer);
    this.pending.delete(request.id);
    if (this.held === request) this.held = null;
  }

  private countDrop(): void {
    if (this.flood.recordDrop()) this.tearDown('flood');
  }

  private tearDown(reason: SpaceTeardownReason): void {
    this.dispose();
    this.onTeardown(reason);
  }

  private notify(method: string, params: unknown): void {
    this.post({ method, params });
  }

  private reply(id: SpaceBridgeId, result: unknown): void {
    this.post({ id, result });
  }

  private replyError(id: SpaceBridgeId, error: SpaceBridgeErrorObject): void {
    this.post({ id, error });
  }

  /** Rule 7: the only place that sends to the frame. */
  private post(message: object): void {
    if (this.phase === 'disposed') return;
    this.frame.contentWindow?.postMessage(
      { jsonrpc: '2.0', ...message },
      this.origin,
    );
  }
}

/** The id of a JSON-RPC request, or null for every other message. */
function requestIdOf(message: unknown): SpaceBridgeId | null {
  if (message === null || typeof message !== 'object') return null;
  const { jsonrpc, id, method } = message as Record<string, unknown>;
  if (jsonrpc !== '2.0' || typeof method !== 'string') return null;
  const parsed = SpaceBridgeIdSchema.safeParse(id);
  return parsed.success ? parsed.data : null;
}
