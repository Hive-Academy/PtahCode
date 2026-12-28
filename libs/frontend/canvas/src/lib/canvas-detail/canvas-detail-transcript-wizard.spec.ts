import { NgTemplateOutlet } from '@angular/common';
import { Component, input, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { PROJECT_PAGE_HOST_AVAILABLE } from '@ptah-extension/chat';
import { TabManagerService } from '@ptah-extension/chat-state';
import { EffortStateService, ModelStateService } from '@ptah-extension/core';
import { CanvasStore } from '../canvas.store';
import { CanvasDetailTranscriptComponent } from './canvas-detail-transcript.component';

@Component({
  selector: 'ptah-project-page-host',
  standalone: true,
  template: '<ng-content />',
})
class HostStub {
  readonly tabId = input.required<string>();
}

@Component({
  selector: 'ptah-session-embed',
  standalone: true,
  template: '<textarea></textarea>',
})
class EmbedStub {
  readonly tabId = input<string>();
  readonly contentVisible = input<boolean>();
  readonly focused = input<boolean>();
  readonly minContentWidth = input<number | null>();
  readonly startGuard = input<unknown>();
  readonly cardActions = input<unknown>();
  readonly retainRailTranscript = input<boolean>();
}

function render(tab: { workflow?: string } | null, pageHost = true) {
  TestBed.configureTestingModule({
    providers: [
      { provide: PROJECT_PAGE_HOST_AVAILABLE, useValue: () => pageHost },
      { provide: CanvasStore, useValue: { startBlockReason: jest.fn() } },
      {
        provide: TabManagerService,
        useValue: {
          tabs: signal([]),
          findTabByIdAcrossWorkspaces: () => (tab ? { tab, workspacePath: '/w' } : null),
        },
      },
      { provide: EffortStateService, useValue: { isLoaded: signal(false) } },
      { provide: ModelStateService, useValue: { isLoaded: signal(false) } },
    ],
  });
  TestBed.overrideComponent(CanvasDetailTranscriptComponent, {
    set: { imports: [NgTemplateOutlet, HostStub, EmbedStub] },
  });
  const fixture = TestBed.createComponent(CanvasDetailTranscriptComponent);
  fixture.componentRef.setInput('tabId', 'tab-1');
  fixture.detectChanges();
  return fixture.nativeElement as HTMLElement;
}

describe('CanvasDetailTranscriptComponent project page host', () => {
  afterEach(() => TestBed.resetTestingModule());

  it('puts the chat inside the page host for a New Project wizard tab', () => {
    const root = render({ workflow: 'harness-new-project' });
    expect(root.querySelectorAll('ptah-project-page-host')).toHaveLength(1);
    expect(root.querySelectorAll('ptah-session-embed')).toHaveLength(1);
    expect(root.querySelector('ptah-project-page-host ptah-session-embed')).not.toBeNull();
  });

  it.each([['another workflow', { workflow: 'other-workflow' }], ['no workflow', {}], ['no tab', null]])(
    'renders only the chat for %s',
    (_label, tab) => {
      const root = render(tab);
      expect(root.querySelector('ptah-project-page-host')).toBeNull();
      expect(root.querySelectorAll('ptah-session-embed')).toHaveLength(1);
    },
  );

  it('renders only the chat for a wizard tab in a host without the project page', () => {
    const root = render({ workflow: 'harness-new-project' }, false);
    expect(root.querySelector('ptah-project-page-host')).toBeNull();
    expect(root.querySelectorAll('ptah-session-embed')).toHaveLength(1);
  });

  it('keeps the status notice region in both layouts', () => {
    const wizard = render({ workflow: 'harness-new-project' });
    expect(wizard.querySelector(':scope > [role="status"]')).not.toBeNull();
    TestBed.resetTestingModule();
    const chatOnly = render({});
    expect(chatOnly.querySelector(':scope > [role="status"]')).not.toBeNull();
  });
});
