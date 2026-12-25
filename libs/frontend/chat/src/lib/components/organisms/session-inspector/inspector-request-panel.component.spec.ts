import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import type { PermissionRequest } from '@ptah-extension/shared';
import {
  AgentMonitorStore,
  PermissionHandlerService,
} from '@ptah-extension/chat-streaming';
import { AgentPermissionResponder } from '../../../services/agent-permission-responder';
import type { InspectorRequest } from '../../../services/session-inspector';
import { InspectorRequestPanelComponent } from './inspector-request-panel.component';

describe('InspectorRequestPanelComponent', () => {
  function setup(toolName: string, toolInput: Record<string, unknown> = {}) {
    const permission: PermissionRequest = {
      id: 'r1',
      tabId: 'tab-1',
      toolName,
      toolInput,
      description: toolName,
      timestamp: 1,
      timeoutAt: 0,
    };
    const permissions = signal([permission]);
    const respondSession = jest.fn();
    TestBed.configureTestingModule({
      providers: [
        { provide: AgentPermissionResponder, useValue: { respondSession } },
        {
          provide: PermissionHandlerService,
          useValue: { permissionRequests: permissions },
        },
        { provide: AgentMonitorStore, useValue: {} },
      ],
    });
    const fixture = TestBed.createComponent(InspectorRequestPanelComponent);
    const request: InspectorRequest = {
      requestId: 'r1',
      kind: 'permission',
      source: 'session',
      ownerKey: 'orchestrator',
      ownerName: 'Pi',
      agentId: null,
      toolName,
      command: toolName,
      questionPreview: null,
      timestamp: 1,
    };
    fixture.componentRef.setInput('request', request);
    fixture.componentRef.setInput('pending', true);
    fixture.componentRef.setInput('tabId', 'tab-1');
    fixture.detectChanges();
    const root = fixture.nativeElement as HTMLElement;
    const buttons = () =>
      Array.from(root.querySelectorAll('button'), (button) =>
        button.textContent?.trim(),
      );
    return { fixture, root, buttons, permission, permissions, respondSession };
  }

  it('offers Allow and Deny for a usual request', () => {
    expect(setup('Bash').buttons()).toEqual(['Allow', 'Deny']);
  });

  it('offers only Deny for a browser request, which is allowed on its full card', () => {
    expect(setup('ptah_browser_evaluate').buttons()).toEqual(['Deny']);
  });

  it.each([
    ['write', { path: '/workspace/file.txt', content: 'new content' }],
    [
      'edit',
      { path: '/workspace/file.txt', oldText: 'before', newText: 'after' },
    ],
    ['bash', { command: 'echo first\necho second' }],
  ])(
    'requires the full chat card for Pi %s and keeps Deny working',
    (toolName, inputs) => {
      const { fixture, root, buttons, permission, respondSession } = setup(
        toolName,
        { ...inputs, chatMode: 'agent' },
      );
      expect(buttons()).toEqual(['Deny']);
      expect(
        root.querySelector('[data-testid="inspector-request-full-card"]')
          ?.textContent,
      ).toContain('full text on its card in the chat');
      // A programmatic activation must not bypass the hidden Allow button.
      fixture.componentInstance['respond']('allow');
      expect(respondSession).not.toHaveBeenCalled();
      root.querySelector('button')?.click();
      expect(respondSession).toHaveBeenCalledWith(permission, 'deny', 'tab-1');
    },
  );

  it('rechecks live Pi inputs even while the inspector still has an ordinary preview', () => {
    const { fixture, permissions, permission, respondSession } = setup('write');
    permissions.set([
      {
        ...permission,
        toolInput: {
          chatMode: 'agent',
          path: '/workspace/file.txt',
          content: 'changed',
        },
      },
    ]);
    fixture.componentInstance['respond']('allow');
    expect(respondSession).not.toHaveBeenCalled();
  });
});
