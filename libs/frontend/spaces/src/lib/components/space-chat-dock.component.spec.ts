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
import { SPACE_PROMPT_LIMITS } from '@ptah-extension/shared/mcp-apps-contracts';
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

  it('fills an empty draft, appends after a blank line, and applies each request once', () => {
    const { fixture } = setup();
    const root = fixture.nativeElement as HTMLElement;
    const field = root.querySelector('textarea');
    if (!field) throw new Error('Missing composer');

    fixture.componentRef.setInput('draftRequests', [
      { id: 1, text: 'First from app' },
    ]);
    fixture.detectChanges();
    expect(field.value).toBe('First from app');

    fixture.componentRef.setInput('snapshot', RECORDS);
    fixture.detectChanges();
    expect(field.value).toBe('First from app');

    field.value = 'My note\n\n';
    field.dispatchEvent(new Event('input'));
    fixture.detectChanges();

    fixture.componentRef.setInput('draftRequests', [
      { id: 1, text: 'First from app' },
      { id: 2, text: 'Second from app' },
    ]);
    fixture.detectChanges();
    expect(field.value).toBe('My note\n\nSecond from app');
  });

  it('applies back-to-back queued draft requests in order', () => {
    const { fixture } = setup();
    const root = fixture.nativeElement as HTMLElement;
    const field = root.querySelector('textarea');
    if (!field) throw new Error('Missing composer');

    fixture.componentRef.setInput('draftRequests', [
      { id: 1, text: 'First' },
      { id: 2, text: 'Second' },
    ]);
    fixture.detectChanges();

    expect(field.value).toBe('First\n\nSecond');
    expect(root.querySelector('[role="status"]')?.textContent?.trim()).toBe(
      'The app added more text to your message (2 additions). Review it, then press Send.',
    );

    fixture.componentRef.setInput('draftRequests', [
      { id: 1, text: 'First' },
      { id: 2, text: 'Second' },
      { id: 3, text: 'Third' },
    ]);
    fixture.detectChanges();
    expect(root.querySelector('[role="status"]')?.textContent?.trim()).toBe(
      'The app added more text to your message (3 additions). Review it, then press Send.',
    );
  });

  it('skips draft requests that exceed draftMax and increments refusal announcements', () => {
    const { fixture } = setup();
    const root = fixture.nativeElement as HTMLElement;
    const field = root.querySelector('textarea');
    if (!field) throw new Error('Missing composer');

    const nearLimit = 'a'.repeat(SPACE_PROMPT_LIMITS.draftMax - 4);
    fixture.componentRef.setInput('draftRequests', [
      { id: 1, text: nearLimit },
      { id: 2, text: 'Exceeds' },
    ]);
    fixture.detectChanges();

    expect(field.value).toBe(nearLimit);
    expect(root.querySelector('[role="status"]')?.textContent?.trim()).toBe(
      'The app tried to add more text, but your message is full.',
    );

    fixture.componentRef.setInput('draftRequests', [
      { id: 1, text: nearLimit },
      { id: 2, text: 'Exceeds' },
      { id: 3, text: 'Exceeds again' },
    ]);
    fixture.detectChanges();
    expect(field.value).toBe(nearLimit);
    expect(root.querySelector('[role="status"]')?.textContent?.trim()).toBe(
      'The app tried to add more text, but your message is full (2 times).',
    );
  });

  it('shows the app-draft status line without focusing the textarea and clears it on input', () => {
    const { fixture } = setup();
    const root = fixture.nativeElement as HTMLElement;
    const field = root.querySelector('textarea');
    if (!field) throw new Error('Missing composer');
    const focus = jest.spyOn(field, 'focus');

    const status = root.querySelector('[role="status"]');
    expect(status).not.toBeNull();
    expect(status?.textContent?.trim()).toBe('');

    fixture.componentRef.setInput('draftRequests', [
      { id: 1, text: 'Review this record' },
    ]);
    fixture.detectChanges();

    expect(focus).not.toHaveBeenCalled();
    expect(document.activeElement).not.toBe(field);
    expect(status?.textContent?.trim()).toBe(
      'The app added text to your message. Review it, then press Send.',
    );

    fixture.componentRef.setInput('draftRequests', [
      { id: 1, text: 'Review this record' },
      { id: 2, text: 'More detail' },
    ]);
    fixture.detectChanges();

    expect(status?.textContent?.trim()).toBe(
      'The app added more text to your message (2 additions). Review it, then press Send.',
    );

    field.value = 'Review this record please';
    field.dispatchEvent(new Event('input'));
    fixture.detectChanges();

    expect(root.querySelector('[role="status"]')).not.toBeNull();
    expect(status?.textContent?.trim()).toBe('');
  });

  it('emits sent and clears the status line only after a successful send', async () => {
    const { fixture, rpc } = setup();
    const root = fixture.nativeElement as HTMLElement;
    const sent = jest.fn();
    fixture.componentInstance.sent.subscribe(sent);

    fixture.componentRef.setInput('draftRequests', [
      { id: 1, text: 'Ask about this' },
    ]);
    fixture.detectChanges();

    rpc.mockResolvedValueOnce({ success: true, data: { ok: true } });
    rpc.mockResolvedValueOnce({ success: false, error: 'refused' });
    root
      .querySelector('form')
      ?.dispatchEvent(new Event('submit', { cancelable: true }));
    await flush();
    await fixture.whenStable();
    fixture.detectChanges();

    expect(sent).not.toHaveBeenCalled();
    expect(root.querySelector('[role="status"]')?.textContent?.trim()).toBe(
      'The app added text to your message. Review it, then press Send.',
    );

    rpc.mockResolvedValueOnce({
      success: true,
      data: { success: true, sessionId: SESSION_ID },
    });
    root
      .querySelector('form')
      ?.dispatchEvent(new Event('submit', { cancelable: true }));
    await flush();
    await fixture.whenStable();
    fixture.detectChanges();

    expect(sent).toHaveBeenCalledTimes(1);
    expect(root.querySelector('[role="status"]')?.textContent?.trim()).toBe('');
    expect(root.querySelector('textarea')?.value).toBe('');
  });

  it('strips only the sent prefix and preserves app text and status added while a send is in flight', async () => {
    const { fixture, rpc, target } = setup();
    const root = fixture.nativeElement as HTMLElement;
    const field = root.querySelector('textarea');
    if (!field) throw new Error('Missing composer');
    const sendStarted = jest.fn();
    const sent = jest.fn();
    fixture.componentInstance.sendStarted.subscribe(sendStarted);
    fixture.componentInstance.sent.subscribe(sent);

    field.value = 'Turn 1';
    field.dispatchEvent(new Event('input'));
    fixture.detectChanges();

    let finishChat!: (reply: {
      success: true;
      data: { success: true; settled: true; sessionId: string };
    }) => void;
    rpc.mockResolvedValueOnce({ success: true, data: { ok: true } });
    rpc.mockReturnValueOnce(
      new Promise((resolve) => {
        finishChat = resolve;
      }),
    );

    root
      .querySelector('form')
      ?.dispatchEvent(new Event('submit', { cancelable: true }));
    expect(sendStarted).toHaveBeenCalledTimes(1);
    expect(target.isProcessing()).toBe(true);
    await flush();

    fixture.componentRef.setInput('draftRequests', [
      { id: 1, text: '  Turn 2 from app' },
    ]);
    fixture.detectChanges();
    expect(field.value).toBe('Turn 1\n\n  Turn 2 from app');

    finishChat({
      success: true,
      data: { success: true, settled: true, sessionId: SESSION_ID },
    });
    await flush();
    await fixture.whenStable();
    fixture.detectChanges();

    expect(field.value).toBe('  Turn 2 from app');
    expect(root.querySelector('[role="status"]')?.textContent?.trim()).toBe(
      'The app added text to your message. Review it, then press Send.',
    );
    expect(sent).toHaveBeenCalledTimes(1);
  });

  it('keeps user edits typed during an in-flight send when no app request arrived', async () => {
    const { fixture, rpc } = setup();
    const root = fixture.nativeElement as HTMLElement;
    const field = root.querySelector('textarea');
    if (!field) throw new Error('Missing composer');

    field.value = 'Explain record';
    field.dispatchEvent(new Event('input'));
    fixture.detectChanges();

    let finishChat!: (reply: {
      success: true;
      data: { success: true; settled: true; sessionId: string };
    }) => void;
    rpc.mockResolvedValueOnce({ success: true, data: { ok: true } });
    rpc.mockReturnValueOnce(
      new Promise((resolve) => {
        finishChat = resolve;
      }),
    );

    root
      .querySelector('form')
      ?.dispatchEvent(new Event('submit', { cancelable: true }));
    await flush();

    field.value = 'Explain records';
    field.dispatchEvent(new Event('input'));
    fixture.detectChanges();

    finishChat({
      success: true,
      data: { success: true, settled: true, sessionId: SESSION_ID },
    });
    await flush();
    await fixture.whenStable();
    fixture.detectChanges();

    expect(field.value).toBe('Explain records');
  });

  it('excludes an in-flight draft from draftMax so a 4000-char app request applies after a 4500-char send', async () => {
    const { fixture, rpc } = setup();
    const root = fixture.nativeElement as HTMLElement;
    const field = root.querySelector('textarea');
    if (!field) throw new Error('Missing composer');

    const sentText = 'a'.repeat(4500);
    const appText = 'b'.repeat(4000);
    field.value = sentText;
    field.dispatchEvent(new Event('input'));
    fixture.detectChanges();

    let finishChat!: (reply: {
      success: true;
      data: { success: true; settled: true; sessionId: string };
    }) => void;
    rpc.mockResolvedValueOnce({ success: true, data: { ok: true } });
    rpc.mockReturnValueOnce(
      new Promise((resolve) => {
        finishChat = resolve;
      }),
    );

    root
      .querySelector('form')
      ?.dispatchEvent(new Event('submit', { cancelable: true }));
    await flush();

    fixture.componentRef.setInput('draftRequests', [{ id: 1, text: appText }]);
    fixture.detectChanges();

    expect(field.value).toBe(`${sentText}\n\n${appText}`);
    expect(root.querySelector('[role="status"]')?.textContent?.trim()).toBe(
      'The app added text to your message. Review it, then press Send.',
    );

    finishChat({
      success: true,
      data: { success: true, settled: true, sessionId: SESSION_ID },
    });
    await flush();
    await fixture.whenStable();
    fixture.detectChanges();

    expect(field.value).toBe(appText);
  });

  it('normalizes CRLF and CR line endings in app text and exposes focusComposer()', () => {
    const { fixture } = setup();
    const root = fixture.nativeElement as HTMLElement;
    const field = root.querySelector('textarea');
    if (!field) throw new Error('Missing composer');
    const focus = jest.spyOn(field, 'focus');

    fixture.componentRef.setInput('draftRequests', [
      { id: 1, text: 'Line 1\r\nLine 2\rLine 3' },
    ]);
    fixture.detectChanges();
    expect(field.value).toBe('Line 1\nLine 2\nLine 3');
    expect(focus).not.toHaveBeenCalled();

    fixture.componentInstance.focusComposer();
    expect(focus).toHaveBeenCalledTimes(1);
  });
});
