import { TestBed } from '@angular/core/testing';
import {
  AgentMonitorStore,
  PermissionHandlerService,
} from '@ptah-extension/chat-streaming';
import { AgentPermissionResponder } from '../../../services/agent-permission-responder';
import type { InspectorRequest } from '../../../services/session-inspector';
import { InspectorRequestPanelComponent } from './inspector-request-panel.component';

describe('InspectorRequestPanelComponent', () => {
  function buttons(toolName: string): (string | undefined)[] {
    TestBed.configureTestingModule({
      providers: [
        { provide: AgentPermissionResponder, useValue: {} },
        { provide: PermissionHandlerService, useValue: {} },
        { provide: AgentMonitorStore, useValue: {} },
      ],
    });
    const fixture = TestBed.createComponent(InspectorRequestPanelComponent);
    const request: InspectorRequest = {
      requestId: 'r1',
      kind: 'permission',
      source: 'session',
      ownerKey: 'orchestrator',
      ownerName: 'Claude',
      agentId: null,
      toolName,
      command: 'document.title',
      questionPreview: null,
      timestamp: 1,
    };
    fixture.componentRef.setInput('request', request);
    fixture.componentRef.setInput('pending', true);
    fixture.componentRef.setInput('tabId', 'tab-1');
    fixture.detectChanges();
    return Array.from(
      (fixture.nativeElement as HTMLElement).querySelectorAll('button'),
      (button) => button.textContent?.trim(),
    );
  }

  it('offers Allow and Deny for a usual request', () => {
    expect(buttons('Bash')).toEqual(['Allow', 'Deny']);
  });

  it('offers only Deny for a browser request, which is allowed on its full card', () => {
    expect(buttons('ptah_browser_evaluate')).toEqual(['Deny']);
  });
});
