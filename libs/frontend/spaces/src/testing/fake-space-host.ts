import type {
  SpaceConnection,
  SpaceListResult,
  SpaceOpenResult,
  SpaceReportStateResult,
  SpaceSaveConnectionResult,
} from '@ptah-extension/shared';
import type {
  SpaceAppOutcome,
  SpaceAppRequest,
  SpaceHostPort,
  SpaceLaunch,
  SpaceRef,
  SpaceReport,
} from '../lib/bridge/space-host-port';

export const HOST = 'abcdefghijklmnopqrstuvwxyz';
export const SPACE_KEY = 'abcdefghijklmnop';
export const ORIGIN = `ptah-space://${HOST}`;

export const LAUNCH_RESULT = {
  content: [{ type: 'text', text: 'Opened' }],
  structuredContent: {
    path: '/overview',
    appDefined: { nested: [1, null, { flag: true }] },
  },
  _meta: { 'example.com/extra': { a: 1 } },
  isError: false,
  futureField: 'kept',
};

export function makeLaunch(overrides: Partial<SpaceLaunch> = {}): SpaceLaunch {
  return {
    host: HOST,
    spaceKey: SPACE_KEY,
    title: 'Sample dashboard',
    path: '/overview',
    launchResult: LAUNCH_RESULT,
    toolInfo: { tool: { name: 'open_dashboard' } },
    hostVersion: '2.1.5',
    ...overrides,
  };
}

/** Records what the renderer asks of the main process. */
export class FakeSpaceHostPort implements SpaceHostPort {
  public readonly list = jest
    .fn<Promise<SpaceListResult>, [string]>()
    .mockResolvedValue({ spaces: [], connections: [] });
  public readonly connection = jest
    .fn<Promise<SpaceConnection | undefined>, [string]>()
    .mockResolvedValue(undefined);
  public readonly open = jest.fn<Promise<SpaceOpenResult>, [string, string?]>();
  public readonly refreshManifest = jest
    .fn<Promise<SpaceReportStateResult>, [string]>()
    .mockResolvedValue({ ok: true });
  public readonly close = jest
    .fn<Promise<void>, [string]>()
    .mockResolvedValue(undefined);
  public readonly saveConnection = jest.fn<
    Promise<SpaceSaveConnectionResult>,
    [string, string]
  >();
  readonly requests: SpaceAppRequest[] = [];
  readonly links: string[] = [];
  readonly reports: SpaceReport[] = [];
  readonly teardownListeners = new Set<() => void>();
  outcome: () => Promise<SpaceAppOutcome> = async () => ({
    ok: true,
    result: { content: [] },
  });

  appRequest(
    _space: SpaceRef,
    request: SpaceAppRequest,
  ): Promise<SpaceAppOutcome> {
    this.requests.push(request);
    return this.outcome();
  }
  openLink(_space: SpaceRef, url: string): Promise<SpaceAppOutcome> {
    this.links.push(url);
    return this.outcome();
  }
  report(_space: SpaceRef, report: SpaceReport): void {
    this.reports.push(report);
  }
  onTeardown(_space: SpaceRef, listener: () => void): () => void {
    this.teardownListeners.add(listener);
    return () => this.teardownListeners.delete(listener);
  }
}

export interface SentMessage {
  readonly id?: string | number;
  readonly method?: string;
  readonly params?: unknown;
  readonly result?: unknown;
  readonly error?: { readonly code: number; readonly message: string };
}

/** Plays the app in a frame: sends to Ptah and records what Ptah sends. */
export class FakeApp {
  readonly received: SentMessage[] = [];
  readonly targetOrigins: unknown[] = [];

  constructor(readonly window: Window) {
    jest
      .spyOn(window, 'postMessage')
      .mockImplementation((message: unknown, target?: unknown) => {
        this.received.push(message as SentMessage);
        this.targetOrigins.push(target);
      });
  }

  send(
    message: unknown,
    from: { origin?: string; source?: Window | null } = {},
  ): void {
    window.dispatchEvent(
      new MessageEvent('message', {
        data: message,
        origin: from.origin ?? ORIGIN,
        source: from.source === undefined ? this.window : from.source,
      }),
    );
  }
  request(id: string | number, method: string, params?: unknown): void {
    this.send({ jsonrpc: '2.0', id, method, ...(params ? { params } : {}) });
  }
  notify(method: string, params?: unknown): void {
    this.send({ jsonrpc: '2.0', method, ...(params ? { params } : {}) });
  }
  initialize(): void {
    this.request('init', 'ui/initialize', {
      protocolVersion: '2026-01-26',
      appCapabilities: {},
    });
  }
  open(): void {
    this.initialize();
    this.notify('ui/notifications/initialized');
  }
  reply(id: string | number): SentMessage | undefined {
    return this.received.find(
      (message) => message.id === id && message.method === undefined,
    );
  }
  methods(): string[] {
    return this.received.flatMap(({ method }) => (method ? [method] : []));
  }
  lastOf(method: string): SentMessage | undefined {
    return this.received.filter((message) => message.method === method).at(-1);
  }
}

/** Lets settled promises run their handlers. */
export async function flush(): Promise<void> {
  for (let i = 0; i < 5; i++) await Promise.resolve();
}
