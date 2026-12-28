import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import {
  StreamRouter,
  StreamingSurfaceRegistry,
  WorkflowSessionClaimService,
} from '@ptah-extension/chat-routing';
import {
  ConversationRegistry,
  SessionLivenessRegistry,
  TabSessionBinding,
} from '@ptah-extension/chat-state';
import {
  ExecutionTreeBuilderService,
  PermissionHandlerService,
  TurnStateApplier,
} from '@ptah-extension/chat-streaming';
import { ClaudeRpcService } from '@ptah-extension/core';
import type { SpaceSharedSnapshot } from '@ptah-extension/shared';
import { flush } from '../../testing/fake-space-host';
import { SpaceChatDockComponent } from './space-chat-dock.component';

const HOME: SpaceSharedSnapshot = {
  space: { title: 'Desk', origin: 'https://app.example' },
  path: '/home',
  title: 'Home',
  selection: [],
};
const RECORDS: SpaceSharedSnapshot = {
  ...HOME,
  path: '/records',
  title: 'Records',
  selection: [{ type: 'record', id: '1', label: 'First' }],
};
const SESSION_ID = '2ff89740-4061-413e-bf39-ff3b523c77fa';

function setup() {
  const rpc = jest.fn();
  const revision = signal<number | undefined>(undefined);
  TestBed.configureTestingModule({
    providers: [
      { provide: ClaudeRpcService, useValue: { call: rpc } },
      {
        provide: StreamRouter,
        useValue: { onSurfaceCreated: jest.fn(), onSurfaceClosed: jest.fn() },
      },
      {
        provide: WorkflowSessionClaimService,
        useValue: { claim: jest.fn(), release: jest.fn() },
      },
      {
        provide: TabSessionBinding,
        useValue: { conversationForSurface: () => undefined },
      },
      {
        provide: ConversationRegistry,
        useValue: { getRecord: () => undefined },
      },
      {
        provide: ExecutionTreeBuilderService,
        useValue: { buildTree: () => [] },
      },
      {
        provide: PermissionHandlerService,
        useValue: {
          routingTargetRevision: signal(0),
          permissionRequests: signal([]),
          questionRequests: signal([]),
        },
      },
      { provide: TurnStateApplier, useValue: { surfaceRevisionFor: revision } },
    ],
  });
  const fixture = TestBed.createComponent(SpaceChatDockComponent);
  fixture.componentRef.setInput('instanceId', 'space-instance');
  fixture.componentRef.setInput('snapshot', HOME);
  fixture.detectChanges();
  return {
    fixture,
    target: {
      send: (prompt: string) => fixture.componentInstance['send'](prompt),
      isProcessing: fixture.componentInstance['isProcessing'],
    },
    rpc,
    revision,
    liveness: TestBed.inject(SessionLivenessRegistry),
    surfaces: TestBed.inject(StreamingSurfaceRegistry),
  };
}

describe('Space chat dock', () => {
  it('sends on Enter, preserves Shift+Enter and composition, and keeps drafts on failure', async () => {
    const { fixture, rpc } = setup();
    const root = fixture.nativeElement as HTMLElement;
    const field = root.querySelector('textarea');
    if (!field) throw new Error('Missing composer');
    field.value = 'Hello';
    field.dispatchEvent(new Event('input'));
    for (const options of [{ shiftKey: true }, { isComposing: true }]) {
      const newline = new KeyboardEvent('keydown', {
        key: 'Enter',
        cancelable: true,
        ...options,
      });
      field.dispatchEvent(newline);
      expect(newline.defaultPrevented).toBe(false);
    }
    expect(rpc).not.toHaveBeenCalled();
    rpc.mockResolvedValueOnce({ success: true, data: { ok: true } });
    rpc.mockResolvedValueOnce({ success: false, error: 'refused' });
    field.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Enter', cancelable: true }),
    );
    await flush();
    await fixture.whenStable();
    fixture.detectChanges();
    expect(field.value).toBe('Hello');
    expect(root.textContent).toContain('refused');
    rpc.mockResolvedValueOnce({
      success: true,
      data: { success: true, settled: true, sessionId: SESSION_ID },
    });
    root
      .querySelector('form')
      ?.dispatchEvent(new Event('submit', { cancelable: true }));
    await flush();
    await fixture.whenStable();
    fixture.detectChanges();
    expect(field.value).toBe('');
  });

  it('captures the current snapshot before binding and uses one session for both turns', async () => {
    const { fixture, target, rpc, surfaces } = setup();
    let finishBinding!: (reply: { success: true; data: { ok: true } }) => void;
    rpc.mockReturnValueOnce(
      new Promise((resolve) => {
        finishBinding = resolve;
      }),
    );
    const done = {
      success: true,
      data: { success: true, settled: true, sessionId: SESSION_ID },
    };
    rpc.mockResolvedValue(done);

    expect(surfaces.isInteractive(surfaces.surfaces()[0])).toBe(true);
    const first = target.send('First prompt');
    const [[, binding]] = rpc.mock.calls;
    expect(rpc).toHaveBeenCalledWith('space:bindSession', {
      sessionId: expect.any(String),
      spaceInstanceId: 'space-instance',
    });
    expect(target.isProcessing()).toBe(true);
    fixture.componentRef.setInput('snapshot', RECORDS);
    finishBinding({ success: true, data: { ok: true } });
    await expect(first).resolves.toBe(true);
    expect(rpc).toHaveBeenNthCalledWith(
      2,
      'chat:start',
      expect.objectContaining({
        tabId: binding.sessionId,
        prompt: 'First prompt',
        mcpToolProfile: 'apps',
        surfaceMode: true,
        spaceTurn: { spaceInstanceId: 'space-instance', snapshot: HOME },
      }),
    );

    await expect(target.send('Second prompt')).resolves.toBe(true);
    expect(rpc).toHaveBeenNthCalledWith(
      3,
      'chat:continue',
      expect.objectContaining({
        tabId: binding.sessionId,
        sessionId: SESSION_ID,
        prompt: 'Second prompt',
        admission: 'require-idle',
        spaceTurn: { spaceInstanceId: 'space-instance', snapshot: RECORDS },
      }),
    );
  });

  it('releases the composer when a turn starts and ends before a render', async () => {
    const { target, rpc, revision, liveness } = setup();
    rpc.mockResolvedValueOnce({ success: true, data: { ok: true } });
    rpc.mockResolvedValueOnce({
      success: true,
      data: { success: true, settled: true, sessionId: SESSION_ID },
    });
    liveness.markIdle(SESSION_ID);
    revision.set(1);
    await target.send('First prompt');

    rpc.mockImplementationOnce(async () => {
      liveness.markStreaming(SESSION_ID);
      revision.set(2);
      liveness.markIdle(SESSION_ID);
      revision.set(3);
      return { success: true, data: { success: true, sessionId: SESSION_ID } };
    });
    await expect(target.send('Fast prompt')).resolves.toBe(true);
    expect(target.isProcessing()).toBe(false);
  });
});
