/**
 * Starts the Spaces sample app (`server.mjs`) as a child process and gives a
 * typed control client. Specs use it; the server itself has no test code.
 */
import { spawn } from 'node:child_process';
import * as path from 'node:path';
import { createInterface } from 'node:readline';

export interface SpaceSampleState {
  readonly records: ReadonlyArray<{ id: string; status: string }>;
  readonly calls: Readonly<Record<string, number>>;
  readonly initializes: ReadonlyArray<Record<string, unknown>>;
  readonly redirectTargetRequests: ReadonlyArray<{
    method: string;
    hasAuthorization: boolean;
  }>;
}

/**
 * A fault applies one time, to the next matching request. For a POST, `target`
 * is a tool name or `resources/read`; the default is `update_record`.
 */
export type SpaceSampleFault = { target?: string } & (
  | { kind: 'unauthorized' | 'expire-session' | 'drop' }
  | { kind: 'delay'; delayMs: number }
  | { kind: 'redirect'; status: 307 | 308; method?: 'GET' | 'POST' }
);

export interface SpaceSampleApp {
  readonly mcpUrl: string;
  readonly assetOrigin: string;
  readonly appKey: string;
  readonly agentKey: string;
  readonly control: {
    state(): Promise<SpaceSampleState>;
    fault(fault: SpaceSampleFault): Promise<void>;
    reset(): Promise<void>;
  };
  stop(): Promise<void>;
}

interface ReadyLine {
  mcpUrl: string;
  controlUrl: string;
  assetOrigin: string;
  appKey: string;
  agentKey: string;
}

const START_TIMEOUT_MS = 30_000;

export async function startSpaceSampleApp(): Promise<SpaceSampleApp> {
  const child = spawn(process.execPath, [path.join(__dirname, 'server.mjs')], {
    stdio: ['pipe', 'pipe', 'inherit'],
  });
  const exited = new Promise<void>((resolve) =>
    child.once('exit', () => resolve()),
  );
  const lines = createInterface({ input: child.stdout });
  let timer: NodeJS.Timeout | undefined;
  const ready = await new Promise<ReadyLine>((resolve, reject) => {
    timer = setTimeout(
      () => reject(new Error('Spaces sample app did not start in time')),
      START_TIMEOUT_MS,
    );
    lines.once('line', (line) => {
      try {
        resolve(JSON.parse(line) as ReadyLine);
      } catch (error) {
        reject(error);
      }
    });
    child.once('error', reject);
    child.once('exit', (code) =>
      reject(new Error(`Spaces sample app stopped with code ${code}`)),
    );
  })
    .catch((error: unknown) => {
      child.kill();
      throw error;
    })
    .finally(() => clearTimeout(timer));

  async function control<T>(route: string, body?: unknown): Promise<T> {
    const response = await fetch(`${ready.controlUrl}/${route}`, {
      method: body === undefined ? 'GET' : 'POST',
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    if (!response.ok) {
      throw new Error(`Control ${route} failed: HTTP ${response.status}`);
    }
    return (await response.json()) as T;
  }

  return {
    mcpUrl: ready.mcpUrl,
    assetOrigin: ready.assetOrigin,
    appKey: ready.appKey,
    agentKey: ready.agentKey,
    control: {
      state: () => control<SpaceSampleState>('state'),
      fault: async (fault) => {
        await control('fault', fault);
      },
      reset: async () => {
        await control('reset', {});
      },
    },
    stop: async () => {
      lines.close();
      child.stdin.end();
      await exited;
    },
  };
}
