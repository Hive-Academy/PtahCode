/**
 * McpStdioApprovalComponent specs (#1506).
 *
 * Built on the REAL inventory store with an RPC spy, so the params the host
 * receives are the ones production sends. The security expectation is the
 * point of the suite: the prompt prints the command, the arguments and the
 * environment variable NAMES, and nothing anywhere in the rendered markup
 * carries an environment VALUE.
 */

import { signal } from '@angular/core';
import { TestBed, type ComponentFixture } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import {
  ClaudeRpcService,
  CommandDiscoveryFacade,
  PluginCatalogService,
  WorkspaceScopeService,
} from '@ptah-extension/core';
import { TabManagerService } from '@ptah-extension/chat-state';
import { mcpStdioApprovalFingerprint } from '@ptah-extension/shared';
import type {
  InstalledMcpServer,
  McpStdioApproval,
  McpStdioConfig,
} from '@ptah-extension/shared';

import { MarketplaceInventoryStore } from '../../data/marketplace-inventory.store';
import {
  McpStdioApprovalComponent,
  stdioApprovalPrompts,
} from './mcp-stdio-approval.component';

/** An environment VALUE: it must never reach the rendered markup. */
const SECRET = 'env-value-must-not-render';

const STDIO: McpStdioConfig = {
  type: 'stdio',
  command: 'npx',
  args: ['-y', 'acme-mcp'],
  env: { ACME_TOKEN: SECRET },
};

const FINGERPRINT = mcpStdioApprovalFingerprint(STDIO);

const PENDING: McpStdioApproval = {
  state: 'pending',
  fingerprint: FINGERPRINT,
  requestedAt: '2026-11-01T08:00:00.000Z',
};

const DENIED: McpStdioApproval = {
  state: 'denied',
  fingerprint: FINGERPRINT,
  requestedAt: '2026-11-01T08:00:00.000Z',
  decidedAt: '2026-11-01T08:01:00.000Z',
};

const COMMAND_CHANGED_COPY =
  'This server asks to run a different command now. Review the new command and decide again.';

function intentRow(
  extra: Partial<InstalledMcpServer> = {},
): InstalledMcpServer {
  return {
    serverKey: 'acme',
    target: 'claude',
    configPath: 'C:\\Users\\me\\.ptah\\mcp-installed.json',
    config: STDIO,
    managedByPtah: true,
    origin: 'ptah-intent',
    originLabel: 'Ptah',
    removal: 'ptah-managed',
    scope: 'workspace',
    ...extra,
  };
}

function ok<T>(data: T) {
  return { success: true, data, error: undefined, isSuccess: () => true };
}

interface RpcCall {
  readonly method: string;
  readonly params: unknown;
}

describe('McpStdioApprovalComponent', () => {
  let fixture: ComponentFixture<McpStdioApprovalComponent>;
  let calls: RpcCall[];
  let responders: Record<string, () => unknown>;

  beforeEach(() => {
    calls = [];
    responders = {
      'mcpDirectory:listInstalled': () => ok({ servers: [] }),
      'mcpDirectory:setStdioApproval': () =>
        ok({ success: true, approval: { ...PENDING, state: 'approved' } }),
    };

    TestBed.configureTestingModule({
      providers: [
        provideRouter([]),
        MarketplaceInventoryStore,
        {
          provide: ClaudeRpcService,
          useValue: {
            call: jest.fn((method: string, params?: unknown) => {
              calls.push({ method, params });
              const responder = responders[method];
              return Promise.resolve(
                responder
                  ? responder()
                  : {
                      success: false,
                      error: `unexpected ${method}`,
                      isSuccess: () => false,
                    },
              );
            }),
          },
        },
        {
          provide: PluginCatalogService,
          useValue: {
            ensureLoaded: jest.fn(),
            refresh: jest.fn(),
            enabledPlugins: signal([]).asReadonly(),
            error: signal<string | null>(null).asReadonly(),
          },
        },
        { provide: CommandDiscoveryFacade, useValue: { clearCache: jest.fn() } },
        { provide: TabManagerService, useValue: { tabs: signal([]) } },
      ],
    });
  });

  afterEach(() => {
    TestBed.resetTestingModule();
  });

  const settle = async (): Promise<void> => {
    for (let i = 0; i < 3; i += 1) {
      fixture.detectChanges();
      await fixture.whenStable();
      await new Promise((resolve) => setTimeout(resolve, 0));
    }
    fixture.detectChanges();
  };

  const mount = async (
    servers: readonly InstalledMcpServer[],
  ): Promise<void> => {
    responders['mcpDirectory:listInstalled'] = () => ok({ servers });
    fixture = TestBed.createComponent(McpStdioApprovalComponent);
    void TestBed.inject(MarketplaceInventoryStore).ensure('installed');
    await settle();
  };

  const root = (): HTMLElement => fixture.nativeElement as HTMLElement;
  const rows = (): HTMLElement[] =>
    Array.from(root().querySelectorAll('[data-testid="stdio-approval-row"]'));
  const textsOf = (testId: string): string[] =>
    Array.from(root().querySelectorAll(`[data-testid="${testId}"]`)).map(
      (el) => el.textContent?.trim() ?? '',
    );
  const button = (testId: string): HTMLButtonElement | null =>
    root().querySelector<HTMLButtonElement>(`[data-testid="${testId}"]`);
  const approvalCalls = (): RpcCall[] =>
    calls.filter((call) => call.method === 'mcpDirectory:setStdioApproval');
  const listCalls = (): number =>
    calls.filter((call) => call.method === 'mcpDirectory:listInstalled').length;

  // ── What a pending prompt shows ────────────────────────────────────────────

  it('asks the question and shows the command, the arguments and the scope', async () => {
    await mount([intentRow({ approval: PENDING })]);

    expect(rows()).toHaveLength(1);
    expect(rows()[0].getAttribute('data-state')).toBe('pending');
    expect(textsOf('stdio-approval-question')).toEqual([
      'Allow this command to run?',
    ]);
    expect(textsOf('stdio-approval-name')).toEqual(['acme']);
    expect(textsOf('stdio-approval-scope')).toEqual(['This workspace']);
    expect(textsOf('stdio-approval-command')).toEqual(['npx']);
    expect(textsOf('stdio-approval-arg')).toEqual(['-y', 'acme-mcp']);
  });

  it('shows the environment variable NAME and never its value', async () => {
    await mount([intentRow({ approval: PENDING })]);

    expect(textsOf('stdio-approval-env-name')).toEqual(['ACME_TOKEN']);
    // The whole rendered subtree, attributes included: no value, anywhere.
    expect(root().innerHTML).not.toContain(SECRET);
    expect(root().textContent ?? '').not.toContain(SECRET);
  });

  // ── Decisions ──────────────────────────────────────────────────────────────

  it('sends Allow with the scope and the fingerprint of the command shown', async () => {
    await mount([intentRow({ approval: PENDING })]);
    const listsBefore = listCalls();

    button('stdio-approval-allow')?.click();
    await settle();

    expect(approvalCalls()).toEqual([
      {
        method: 'mcpDirectory:setStdioApproval',
        params: {
          serverKey: 'acme',
          scope: 'workspace',
          decision: 'approved',
          fingerprint: FINGERPRINT,
          requestedAt: PENDING.requestedAt,
        },
      },
    ]);
    // The list re-reads, so an approved command no longer prompts.
    expect(listCalls()).toBe(listsBefore + 1);
  });

  it('sends Block with the same address and fingerprint', async () => {
    await mount([intentRow({ approval: PENDING, scope: 'global' })]);

    button('stdio-approval-block')?.click();
    await settle();

    expect(approvalCalls()[0].params).toEqual({
      serverKey: 'acme',
      scope: 'global',
      decision: 'denied',
      fingerprint: FINGERPRINT,
      requestedAt: PENDING.requestedAt,
    });
  });

  it('disables both buttons of the row while a decision is in flight', async () => {
    let release: ((value: unknown) => void) | undefined;
    responders['mcpDirectory:setStdioApproval'] = () =>
      new Promise((resolve) => {
        release = resolve;
      });
    await mount([intentRow({ approval: PENDING })]);

    button('stdio-approval-allow')?.click();
    fixture.detectChanges();

    expect(button('stdio-approval-allow')?.disabled).toBe(true);
    expect(button('stdio-approval-block')?.disabled).toBe(true);
    expect(approvalCalls()).toHaveLength(1);

    release?.(ok({ success: true }));
    await settle();
  });

  // ── Blocked rows ───────────────────────────────────────────────────────────

  it('shows a denied command as blocked, with the command and an Allow button', async () => {
    await mount([intentRow({ approval: DENIED })]);

    expect(rows()[0].getAttribute('data-state')).toBe('denied');
    expect(textsOf('stdio-approval-blocked-badge')).toEqual(['Blocked']);
    expect(textsOf('stdio-approval-question')).toEqual([
      'This command is blocked. Ptah does not run it.',
    ]);
    expect(textsOf('stdio-approval-command')).toEqual(['npx']);
    expect(button('stdio-approval-allow')).not.toBeNull();
    expect(button('stdio-approval-block')).toBeNull();
  });

  // ── Refusals ───────────────────────────────────────────────────────────────

  it('shows the refusal copy and re-reads the list when the command changed', async () => {
    responders['mcpDirectory:setStdioApproval'] = () =>
      ok({
        success: false,
        commandChanged: true,
        error: COMMAND_CHANGED_COPY,
      });
    await mount([intentRow({ approval: PENDING })]);
    const listsBefore = listCalls();

    button('stdio-approval-allow')?.click();
    await settle();

    expect(textsOf('stdio-approval-error')).toEqual([COMMAND_CHANGED_COPY]);
    expect(listCalls()).toBe(listsBefore + 1);
    // One call only: the refusal is never retried.
    expect(approvalCalls()).toHaveLength(1);
    expect(button('stdio-approval-allow')?.disabled).toBe(false);
  });

  /**
   * The store re-reads the installed slice before it reports a changed
   * command, so by the time the message arrives the row on screen is the NEW
   * revision. A message keyed by the prompt would be invisible.
   */
  it('keeps the refusal visible after the list reloads with a new revision', async () => {
    const newer: McpStdioApproval = {
      ...PENDING,
      requestedAt: '2026-11-01T09:00:00.000Z',
    };
    responders['mcpDirectory:setStdioApproval'] = () => {
      responders['mcpDirectory:listInstalled'] = () =>
        ok({ servers: [intentRow({ approval: newer })] });
      return ok({
        success: false,
        commandChanged: true,
        error: COMMAND_CHANGED_COPY,
      });
    };
    await mount([intentRow({ approval: PENDING })]);

    button('stdio-approval-allow')?.click();
    await settle();

    expect(textsOf('stdio-approval-error')).toEqual([COMMAND_CHANGED_COPY]);
    expect(approvalCalls()[0].params).toMatchObject({
      requestedAt: PENDING.requestedAt,
    });

    // A second Allow decides the run now on screen, not the refused one.
    button('stdio-approval-allow')?.click();
    await settle();

    expect(approvalCalls()[1].params).toMatchObject({
      requestedAt: newer.requestedAt,
    });
  });

  /**
   * A linked worktree lists its main checkout's records, but the decision
   * writes to the open workspace's bucket, so it would always fail here.
   */
  it('states where to decide, and offers no button, for a main checkout row', async () => {
    await mount([
      intentRow({
        approval: PENDING,
        approvalBlockedReason:
          '"acme" was recorded for the main checkout D:\\repo. Open that folder in Ptah to allow or block its command.',
      }),
    ]);

    expect(textsOf('stdio-approval-command')).toEqual(['npx']);
    expect(textsOf('stdio-approval-elsewhere')).toEqual([
      '"acme" was recorded for the main checkout D:\\repo. Open that folder in Ptah to allow or block its command.',
    ]);
    expect(button('stdio-approval-allow')).toBeNull();
    expect(button('stdio-approval-block')).toBeNull();
  });

  it('shows fixed copy, and keeps the prompt, when the call fails', async () => {
    responders['mcpDirectory:setStdioApproval'] = () => {
      throw new Error('socket closed C:\\Users\\me');
    };
    await mount([intentRow({ approval: PENDING })]);

    button('stdio-approval-allow')?.click();
    await settle();

    expect(textsOf('stdio-approval-error')).toEqual([
      'Could not save your decision. Nothing was changed.',
    ]);
    expect(root().textContent ?? '').not.toContain('socket closed');
    expect(rows()).toHaveLength(1);
  });

  /**
   * A message is keyed by the record key and the scope, and both repeat across
   * workspaces. A refusal of the workspace the user left must not appear under
   * the waiting row of the workspace now open.
   */
  it('reports nothing when the refusal arrives after a workspace switch', async () => {
    responders['mcpDirectory:setStdioApproval'] = () => {
      TestBed.inject(WorkspaceScopeService).switchTo('D:\\other-workspace');
      return ok({ success: false, error: COMMAND_CHANGED_COPY });
    };
    await mount([intentRow({ approval: PENDING })]);

    button('stdio-approval-allow')?.click();
    await settle();

    expect(approvalCalls()).toHaveLength(1);
    expect(textsOf('stdio-approval-error')).toEqual([]);
    expect(rows()).toHaveLength(1);
  });

  it('drops a message of the workspace the user left', async () => {
    responders['mcpDirectory:setStdioApproval'] = () =>
      ok({ success: false, error: COMMAND_CHANGED_COPY });
    await mount([intentRow({ approval: PENDING })]);

    button('stdio-approval-allow')?.click();
    await settle();
    expect(textsOf('stdio-approval-error')).toEqual([COMMAND_CHANGED_COPY]);

    TestBed.inject(WorkspaceScopeService).switchTo('D:\\other-workspace');
    await settle();

    expect(textsOf('stdio-approval-error')).toEqual([]);
  });

  // ── Rows that ask nothing ──────────────────────────────────────────────────

  /**
   * The gateway serves no `approved` record whose fingerprint does not
   * describe the config beside it, which only a hand edit of the intent file
   * can cause. Hiding the row would leave the server dead with no control.
   */
  it('asks again for an approved record whose fingerprint lost its command', async () => {
    await mount([
      intentRow({
        approval: {
          ...PENDING,
          state: 'approved',
          fingerprint: '["npx",["an-older-command"],[]]',
          decidedAt: '2026-11-01T08:01:00.000Z',
        },
      }),
    ]);

    expect(rows()).toHaveLength(1);
    expect(rows()[0].getAttribute('data-state')).toBe('pending');
    expect(textsOf('stdio-approval-command')).toEqual(['npx']);

    button('stdio-approval-allow')?.click();
    await settle();

    // The decision names the CURRENT command, so the store heals the record.
    expect(approvalCalls()[0].params).toMatchObject({
      fingerprint: FINGERPRINT,
      requestedAt: PENDING.requestedAt,
    });
  });

  it('renders no panel for a row with no approval record', async () => {
    await mount([
      intentRow(),
      intentRow({
        serverKey: 'approved-one',
        approval: { ...PENDING, state: 'approved' },
      }),
      intentRow({
        serverKey: 'from-disk',
        origin: 'harness-config',
        originLabel: 'Config file',
        approval: PENDING,
      }),
    ]);

    expect(
      root().querySelector('[data-testid="stdio-approval-panel"]'),
    ).toBeNull();
    expect(rows()).toEqual([]);
  });

  // ── De-duplication (one prompt per decision) ───────────────────────────────

  it('gives one prompt per server key and scope, however many targets recorded it', async () => {
    await mount([
      intentRow({ approval: PENDING, target: 'claude' }),
      intentRow({ approval: PENDING, target: 'codex' }),
      intentRow({ approval: PENDING, scope: 'global', target: 'claude' }),
    ]);

    expect(rows().map((row) => row.getAttribute('data-scope'))).toEqual([
      'workspace',
      'global',
    ]);
  });

  it('keeps two prompts when the two scopes recorded different commands', () => {
    const other: McpStdioConfig = {
      type: 'stdio',
      command: 'uvx',
      args: ['acme-mcp'],
    };
    const prompts = stdioApprovalPrompts([
      {
        key: 'ptah-intent acme',
        serverKey: 'acme',
        origin: 'ptah-intent',
        originLabel: 'Ptah',
        showOriginLabel: true,
        removal: 'ptah-managed',
        servers: [
          intentRow({ approval: PENDING }),
          intentRow({ approval: PENDING, scope: 'global', config: other }),
        ],
        targets: ['claude'],
        configPaths: ['C:\\Users\\me\\.ptah\\mcp-installed.json'],
      },
    ]);

    expect(prompts.map((prompt) => prompt.command)).toEqual(['npx', 'uvx']);
    expect(prompts.map((prompt) => prompt.envNames)).toEqual([
      ['ACME_TOKEN'],
      [],
    ]);
    expect(prompts[1].fingerprint).toBe(mcpStdioApprovalFingerprint(other));
  });
});
