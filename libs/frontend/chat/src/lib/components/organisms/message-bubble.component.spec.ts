/**
 * MessageBubbleComponent specs — focused on the role-gated branch/rewind
 * action buttons added alongside the existing copy button.
 *
 * Mocks `ngx-markdown` (ESM-only, breaks Jest) and the lucide-angular module
 * via the same stub pattern used in chat-input.component.spec.ts.
 */

import { provideSurfaceActiveTesting } from '@ptah-extension/core/testing';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  Component,
  Input,
  NgModule,
  ChangeDetectionStrategy,
} from '@angular/core';

jest.mock('ngx-markdown', () => {
  @Component({
    // eslint-disable-next-line @angular-eslint/component-selector
    selector: 'markdown',
    standalone: true,
    changeDetection: ChangeDetectionStrategy.OnPush,
    template: `<div data-test="markdown-stub">{{ data }}</div>`,
  })
  class MarkdownStubComponent {
    @Input() data: string | null | undefined = '';
  }

  @NgModule({
    imports: [MarkdownStubComponent],
    exports: [MarkdownStubComponent],
  })
  class MarkdownModule {}

  return {
    MarkdownModule,
    MarkdownComponent: MarkdownStubComponent,
    provideMarkdown: () => [],
    MARKED_OPTIONS: 'MARKED_OPTIONS',
    CLIPBOARD_OPTIONS: 'CLIPBOARD_OPTIONS',
    MARKED_EXTENSIONS: 'MARKED_EXTENSIONS',
    MERMAID_OPTIONS: 'MERMAID_OPTIONS',
    SANITIZE: 'SANITIZE',
  };
});

import { signal } from '@angular/core';
import { TestBed, ComponentFixture } from '@angular/core/testing';
import { By } from '@angular/platform-browser';
import { createExecutionChatMessage } from '@ptah-extension/shared';
import type { ExecutionChatMessage } from '@ptah-extension/shared';
import { MessageBubbleComponent } from './message-bubble.component';
import { buildTurnContexts } from '../../utils/turn-facts.utils';
import { ExecutionNodeComponent } from './execution/execution-node.component';
import { VSCodeService } from '@ptah-extension/core';
import { ChatStore } from '../../services/chat.store';
import { PROJECT_PAGE_HOST_AVAILABLE } from '../../services/project-question-cards';
import {
  SESSION_EMBED_CHROME,
  type SessionEmbedChrome,
} from '../../tokens/session-embed-chrome.token';
import { SESSION_CONTEXT } from '../../tokens/session-context.token';
import { TabManagerService } from '@ptah-extension/chat-state';

/** Tab manager fake: the workflow of each known tab, and the active tab id. */
function tabManagerStub(
  workflows: Record<string, string | undefined> = {},
  activeTabId: string | null = null,
): Partial<TabManagerService> {
  return {
    activeTabId: signal(activeTabId).asReadonly(),
    findTabByIdAcrossWorkspaces: (id: string) =>
      id in workflows
        ? ({ tab: { id, workflow: workflows[id] } } as never)
        : null,
  };
}

describe('MessageBubbleComponent — branch/rewind action buttons', () => {
  let fixture: ComponentFixture<MessageBubbleComponent>;

  // Minimal fakes — the component only reads `getPtahIconUri` /
  // `getPtahUserIconUri` from VSCodeService and `getPermissionForTool` /
  // `handlePermissionResponse` from ChatStore in code paths these tests don't
  // exercise. Returning safe defaults keeps the component happy in tests.
  const vscodeStub: Partial<VSCodeService> = {
    getPtahIconUri: () => 'data:image/svg+xml;base64,PHN2Zy8+',
    getPtahUserIconUri: () => 'data:image/svg+xml;base64,PHN2Zy8+',
  };
  const chatStoreStub: Partial<ChatStore> = {
    getPermissionForTool: () => null,
    handlePermissionResponse: jest.fn(),
  };

  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [MessageBubbleComponent],
      providers: [
        provideSurfaceActiveTesting(),
        { provide: VSCodeService, useValue: vscodeStub },
        { provide: ChatStore, useValue: chatStoreStub },
        { provide: TabManagerService, useValue: tabManagerStub() },
      ],
    }).compileComponents();
  });

  function setMessage(message: ExecutionChatMessage): void {
    fixture = TestBed.createComponent(MessageBubbleComponent);
    fixture.componentRef.setInput('message', message);
    fixture.detectChanges();
  }

  it('bounds narrow assistant answers while retaining the expanded width', () => {
    setMessage(
      createExecutionChatMessage({
        id: 'wide-answer',
        role: 'assistant',
        rawContent: '\x60\x60\x60\n' + 'x'.repeat(150) + '\n\x60\x60\x60',
      }),
    );
    const root = fixture.nativeElement as HTMLElement;
    const answer = root.querySelector('.cs-answer');
    for (const utility of [
      'max-w-[600px]',
      'compact:max-w-full',
      'medium:max-w-full',
    ]) {
      expect(answer?.classList.contains(utility)).toBe(true);
    }
  });

  it('sets automatic direction on assistant content and user markdown', () => {
    setMessage(
      createExecutionChatMessage({
        id: 'rtl-assistant',
        role: 'assistant',
        rawContent: 'مرحبا',
      }),
    );
    expect(
      (fixture.nativeElement as HTMLElement)
        .querySelector('.cs-answer')
        ?.getAttribute('dir'),
    ).toBe('auto');
    expect(
      (fixture.nativeElement as HTMLElement)
        .querySelector('.cs-answer markdown')
        ?.getAttribute('dir'),
    ).toBe('auto');

    setMessage(
      createExecutionChatMessage({
        id: 'rtl-user',
        role: 'user',
        rawContent: 'مرحبا',
      }),
    );
    expect(
      (fixture.nativeElement as HTMLElement)
        .querySelector('.cs-user-bubble markdown')
        ?.getAttribute('dir'),
    ).toBe('auto');
  });

  it.each([
    ['user-stop', 'Stopped by you'],
    ['parent-steer', 'Stopped by parent session'],
    ['runtime-cap', 'Runtime cap reached'],
    ['host-stop', 'Stopped by host'],
    ['send-now', 'Interrupted to send your queued message'],
  ] as const)(
    'shows %s after a partial assistant reply',
    (stopCause, label) => {
      setMessage(
        createExecutionChatMessage({
          id: 'partial',
          role: 'assistant',
          rawContent: 'Partial reply',
          isInterrupted: true,
          stopCause,
        }),
      );
      const root = fixture.nativeElement as HTMLElement;
      expect(root.textContent).toContain('Partial reply');
      expect(
        root.querySelector('[data-testid="chat-turn-interrupted"]')
          ?.textContent,
      ).toContain(label);
    },
  );

  it.each([undefined, 'internal-abort'] as const)(
    'shows a neutral interruption label with partial content (%s)',
    (stopCause) => {
      setMessage(
        createExecutionChatMessage({
          id: 'empty-interrupted',
          role: 'assistant',
          rawContent: 'Partial reply',
          isInterrupted: true,
          stopCause,
        }),
      );
      const root = fixture.nativeElement as HTMLElement;
      expect(
        root.querySelector('[data-testid="chat-turn-interrupted"]')
          ?.textContent,
      ).toContain('Response interrupted');
      expect(root.textContent).toContain('Partial reply');
    },
  );

  it('does not mark a normally completed reply', () => {
    setMessage(
      createExecutionChatMessage({
        id: 'complete',
        role: 'assistant',
        rawContent: 'Done',
      }),
    );
    expect(
      (fixture.nativeElement as HTMLElement).querySelector(
        '[data-testid="chat-turn-interrupted"]',
      ),
    ).toBeNull();
  });

  it('shows only the typing cursor for a streaming message with no rows yet', () => {
    fixture = TestBed.createComponent(MessageBubbleComponent);
    fixture.componentRef.setInput(
      'message',
      createExecutionChatMessage({
        id: 'empty-stream',
        role: 'assistant',
        rawContent: '',
        streamingState: {
          id: 'root',
          type: 'message',
          status: 'streaming',
          content: null,
          children: [],
          isCollapsed: false,
        },
      }),
    );
    fixture.componentRef.setInput('isStreaming', true);
    fixture.detectChanges();
    const root = fixture.nativeElement as HTMLElement;
    expect(
      root.querySelector('[data-testid="streaming-empty-cursor"]'),
    ).not.toBeNull();
    expect(root.querySelector('ptah-streaming-quotes')).toBeNull();

    fixture.componentRef.setInput('isStreaming', false);
    fixture.detectChanges();
    expect(
      root.querySelector('[data-testid="streaming-empty-cursor"]'),
    ).toBeNull();
  });

  it('forwards the opt-in agent tile mode to each execution tree row', () => {
    setMessage(
      createExecutionChatMessage({
        id: 'agent-message',
        role: 'assistant',
        rawContent: '',
        streamingState: {
          id: 'root',
          type: 'message',
          status: 'complete',
          content: null,
          children: [
            {
              id: 'text-1',
              type: 'text',
              status: 'complete',
              content: 'done',
              children: [],
              isCollapsed: false,
            },
          ],
          isCollapsed: false,
        },
      }),
    );
    fixture.componentRef.setInput('agentTileMode', true);
    fixture.detectChanges();
    // The bubble renders the root's children itself (work log / answer),
    // each through an unchanged ptah-execution-node.
    const row = fixture.debugElement.query(
      By.directive(ExecutionNodeComponent),
    );
    expect(row.componentInstance.node().id).toBe('text-1');
    expect(row.componentInstance.agentTileMode()).toBe(true);
  });

  it('renders branch + rewind buttons for user role messages', () => {
    setMessage(
      createExecutionChatMessage({
        id: 'msg-user-1',
        role: 'user',
        rawContent: 'hello',
      }),
    );

    const branch = fixture.debugElement.query(
      By.css('[data-testid="user-branch-button"]'),
    );
    const rewind = fixture.debugElement.query(
      By.css('[data-testid="user-rewind-button"]'),
    );

    expect(branch).not.toBeNull();
    expect(rewind).not.toBeNull();
    for (const action of [branch, rewind]) {
      const button = action.nativeElement as HTMLButtonElement;
      expect(button.classList.contains('compact:!min-h-11')).toBe(true);
      expect(button.classList.contains('compact:!min-w-11')).toBe(true);
      expect(button.parentElement?.classList.contains('cs-user-actions')).toBe(
        true,
      );
    }
    const header = fixture.debugElement.query(By.css('.cs-user-header'));
    const bubble = fixture.debugElement.query(By.css('.cs-user-bubble'));
    expect(bubble.nativeElement.contains(header.nativeElement)).toBe(true);
    expect(header.nativeElement.classList.contains('flex')).toBe(true);
    expect(header.nativeElement.classList.contains('items-center')).toBe(true);
    expect(header.nativeElement.querySelector('time')).not.toBeNull();
    expect(
      branch.nativeElement.parentElement.classList.contains('ml-auto'),
    ).toBe(true);
    expect(branch.nativeElement.parentElement.classList.contains('h-4')).toBe(
      true,
    );
    expect(
      branch.nativeElement.parentElement.classList.contains(
        'group-focus-within:opacity-100',
      ),
    ).toBe(true);
    expect(header.nativeElement.classList.contains('chat-header')).toBe(false);
    expect(header.nativeElement.contains(branch.nativeElement)).toBe(true);
    expect(header.nativeElement.contains(rewind.nativeElement)).toBe(true);
    expect(fixture.debugElement.query(By.css('.chat-footer'))).toBeNull();
    expect(bubble.nativeElement.classList.contains('surface-2')).toBe(false);
    expect(bubble.nativeElement.classList.contains('surface-1')).toBe(false);
    expect(bubble.nativeElement.classList.contains('cs-own-user-bubble')).toBe(
      true,
    );
  });

  it('hides branch and rewind on a user message without history actions', () => {
    setMessage(
      createExecutionChatMessage({
        id: 'msg-user-bot',
        role: 'user',
        rawContent: 'hello',
      }),
    );
    fixture.componentRef.setInput('historyActions', false);
    fixture.detectChanges();

    expect(
      fixture.nativeElement.querySelector(
        '[data-testid="user-branch-button"], [data-testid="user-rewind-button"]',
      ),
    ).toBeNull();
    expect(fixture.nativeElement.textContent).toContain('hello');
  });

  it('does NOT render branch/rewind buttons for assistant role messages', () => {
    setMessage(
      createExecutionChatMessage({
        id: 'msg-assistant-1',
        role: 'assistant',
        rawContent: 'response',
      }),
    );

    const branch = fixture.debugElement.query(
      By.css('[data-testid="user-branch-button"]'),
    );
    const rewind = fixture.debugElement.query(
      By.css('[data-testid="user-rewind-button"]'),
    );

    expect(branch).toBeNull();
    expect(rewind).toBeNull();
  });

  /** A settled assistant message as its turn's only message. */
  function setSettledTurn(message: ExecutionChatMessage): void {
    fixture = TestBed.createComponent(MessageBubbleComponent);
    fixture.componentRef.setInput('message', message);
    fixture.componentRef.setInput(
      'turn',
      buildTurnContexts([message]).get(message.id) ?? null,
    );
    fixture.detectChanges();
  }

  describe('Knowledge used strip (U9 limit 5)', () => {
    const injection = () => ({
      sessionId: 's1',
      baseId: 'b1',
      decisionArea: 'billing-model',
      toolName: 'AskUserQuestion',
      tokenCount: 120,
      injectedAt: 1_000,
      passages: [
        {
          chunkId: 'c1',
          conceptSlug: 'billing-model',
          heading: 'Charging per seat',
          excerpt: 'Seats are counted at the end of the period.',
          score: 0.8,
          vendors: [],
          classes: [],
          citation: {
            kind: 'document' as const,
            chunkId: 'c1',
            title: 'Pricing',
            url: null,
            relativePath: 'docs/pricing.md',
            anchor: null,
            startLine: null,
            endLine: null,
            commitSha: null,
            language: null,
            origin: 'user-authored' as const,
            extractedAt: 1,
          },
        },
      ],
    });

    it('renders no strip without injections', () => {
      setSettledTurn(
        createExecutionChatMessage({
          id: 'k-none',
          role: 'assistant',
          rawContent: 'Answer',
        }),
      );

      expect(
        (fixture.nativeElement as HTMLElement).querySelector(
          '[data-testid="knowledge-used-strip"]',
        ),
      ).toBeNull();
    });

    it('renders the strip on a turn that used knowledge', () => {
      setSettledTurn(
        createExecutionChatMessage({
          id: 'k-one',
          role: 'assistant',
          rawContent: 'Answer',
        }),
      );
      fixture.componentRef.setInput('knowledgeInjections', [injection()]);
      fixture.detectChanges();

      const strip = (fixture.nativeElement as HTMLElement).querySelector(
        '[data-testid="knowledge-used-strip"]',
      );
      expect(strip?.textContent).toContain('Knowledge used');
      expect(
        (fixture.nativeElement as HTMLElement)
          .querySelector('[data-testid="knowledge-used-toggle"]')
          ?.getAttribute('aria-controls'),
      ).toBe('turn-knowledge-k-one');
    });

    it('shows one strip per turn, on its last message', () => {
      const first = createExecutionChatMessage({
        id: 'k-first',
        role: 'assistant',
        rawContent: 'First',
      });
      const second = createExecutionChatMessage({
        id: 'k-second',
        role: 'assistant',
        rawContent: 'Second',
      });
      const turns = buildTurnContexts([first, second]);
      fixture = TestBed.createComponent(MessageBubbleComponent);
      fixture.componentRef.setInput('message', first);
      fixture.componentRef.setInput('turn', turns.get(first.id) ?? null);
      fixture.componentRef.setInput('knowledgeInjections', [injection()]);
      fixture.detectChanges();

      // The first of two assistant messages is not the turn's last.
      expect(
        (fixture.nativeElement as HTMLElement).querySelector(
          '[data-testid="knowledge-used-strip"]',
        ),
      ).toBeNull();

      fixture.componentRef.setInput('message', second);
      fixture.componentRef.setInput('turn', turns.get(second.id) ?? null);
      fixture.detectChanges();

      expect(
        (fixture.nativeElement as HTMLElement).querySelector(
          '[data-testid="knowledge-used-strip"]',
        ),
      ).not.toBeNull();
    });
  });

  it('shows one compact Ptah header per turn, including the turn after a lane report', () => {
    const first = createExecutionChatMessage({
      id: 'assistant-first',
      role: 'assistant',
      rawContent: 'First',
    });
    const second = createExecutionChatMessage({
      id: 'assistant-second',
      role: 'assistant',
      rawContent: 'Second',
    });
    const laneReport = createExecutionChatMessage({
      id: 'lane-report',
      role: 'user',
      rawContent: '<agent-report agent-id="lane-1">Done</agent-report>',
    });
    const next = createExecutionChatMessage({
      id: 'assistant-after-report',
      role: 'assistant',
      rawContent: 'Report received.',
    });
    const turns = buildTurnContexts([first, second, laneReport, next]);
    setMessage(first);
    fixture.componentRef.setInput('turn', turns.get(first.id) ?? null);
    fixture.detectChanges();
    const header = fixture.nativeElement.querySelector(
      '[data-testid="assistant-turn-header"]',
    ) as HTMLElement;
    expect(header.textContent).toContain('Ptah');
    expect(header.querySelector('ptah-agent-avatar')).not.toBeNull();
    expect(header.querySelector('time')).not.toBeNull();
    expect(
      fixture.nativeElement.querySelectorAll(
        '[data-testid="assistant-turn-header"]',
      ),
    ).toHaveLength(1);
    fixture.componentRef.setInput('message', second);
    fixture.componentRef.setInput('turn', turns.get(second.id) ?? null);
    fixture.detectChanges();
    expect(
      fixture.nativeElement.querySelector(
        '[data-testid="assistant-turn-header"]',
      ),
    ).toBeNull();
    fixture.componentRef.setInput('message', next);
    fixture.componentRef.setInput('turn', turns.get(next.id) ?? null);
    fixture.detectChanges();
    expect(
      fixture.nativeElement.querySelectorAll(
        '[data-testid="assistant-turn-header"]',
      ),
    ).toHaveLength(1);
    expect(
      fixture.nativeElement.querySelector(
        '[data-testid="assistant-turn-header"]',
      )?.textContent,
    ).toContain('Ptah');
  });

  it('omits the Ptah header for a lane agent while retaining it in the main transcript', () => {
    const message = createExecutionChatMessage({
      id: 'lane-answer',
      role: 'assistant',
      rawContent: 'done',
    });
    setSettledTurn(message);
    fixture.componentRef.setInput('agentTileMode', true);
    fixture.detectChanges();
    expect(
      fixture.nativeElement.querySelector(
        '[data-testid="assistant-turn-header"]',
      ),
    ).not.toBeNull();
    fixture.componentRef.setInput('userActions', false);
    fixture.detectChanges();
    expect(
      fixture.nativeElement.querySelector(
        '[data-testid="assistant-turn-header"]',
      ),
    ).toBeNull();
  });

  it('announces a live turn in a polite status region without visible text', () => {
    setSettledTurn(
      createExecutionChatMessage({
        id: 'live',
        role: 'assistant',
        rawContent: 'Hi',
      }),
    );
    const status = () =>
      fixture.nativeElement.querySelector(
        '[data-testid="turn-live-status"]',
      ) as HTMLElement | null;
    expect(status()?.getAttribute('aria-live')).toBe('polite');
    expect(status()?.classList.contains('sr-only')).toBe(true);
    expect(status()?.textContent?.trim()).toBe('');
    fixture.componentRef.setInput('turnLive', true);
    fixture.detectChanges();
    expect(status()?.textContent?.trim()).toBe('Working');
  });

  it('does not put a header above an empty assistant answer', () => {
    setSettledTurn(
      createExecutionChatMessage({
        id: 'empty',
        role: 'assistant',
        rawContent: '',
      }),
    );
    expect(
      fixture.nativeElement.querySelector(
        '[data-testid="assistant-turn-header"]',
      ),
    ).toBeNull();
  });

  it('renders assistant answers without a divider class or horizontal rule', () => {
    const message = createExecutionChatMessage({
      id: 'assistant-with-work',
      role: 'assistant',
      rawContent: 'DONE',
    });
    setSettledTurn(message);
    const article = fixture.nativeElement.querySelector(
      'article.cs-turn',
    ) as HTMLElement;
    const answer = article.querySelector('.cs-answer') as HTMLElement;
    expect(answer).not.toBeNull();
    expect(article.querySelectorAll('.border-t, .border-b, hr')).toHaveLength(
      0,
    );
  });

  function showActivityButton(): HTMLButtonElement | null {
    return fixture.nativeElement.querySelector(
      '[data-testid="turn-show-activity"]',
    );
  }

  function activityPanel(): HTMLElement | null {
    return fixture.nativeElement.querySelector(
      '[data-test="turn-activity-panel"]',
    );
  }

  it('keeps tokens and cost in the activity panel, closed by default (B-8, B-11)', async () => {
    setSettledTurn(
      createExecutionChatMessage({
        id: 'msg-assistant-priced',
        role: 'assistant',
        rawContent: 'response',
        tokens: { input: 10, output: 5 },
        cost: 0.5,
      }),
    );

    const button = showActivityButton();
    expect(button).not.toBeNull();
    expect(button?.getAttribute('aria-expanded')).toBe('false');
    expect(activityPanel()).toBeNull();

    button?.click();
    fixture.detectChanges();

    expect(button?.getAttribute('aria-expanded')).toBe('true');
    await fixture.whenStable();
    fixture.detectChanges();
    const panel = activityPanel();
    expect(panel?.id).toBe(button?.getAttribute('aria-controls'));
    expect(panel?.textContent).toContain('Tokens');
    expect(panel?.textContent).toContain('$0.50');
  });

  it('keeps the aria-controls target mounted while the activity panel loads', async () => {
    setSettledTurn(
      createExecutionChatMessage({
        id: 'msg-assistant-loading',
        role: 'assistant',
        rawContent: 'response',
        tokens: { input: 10, output: 5 },
      }),
    );

    const button = showActivityButton();
    button?.click();
    fixture.detectChanges();

    const controlledId = button?.getAttribute('aria-controls');
    expect(button?.getAttribute('aria-expanded')).toBe('true');
    expect(controlledId).toBeTruthy();
    expect(
      fixture.nativeElement.querySelector(`[id="${controlledId}"]`),
    ).not.toBeNull();
    expect(activityPanel()).toBeNull();

    await fixture.whenStable();
    fixture.detectChanges();
    expect(activityPanel()?.id).toBe(controlledId);
  });

  it('omits the cost item when usage has no known price', async () => {
    setSettledTurn(
      createExecutionChatMessage({
        id: 'msg-assistant-unpriced',
        role: 'assistant',
        rawContent: 'response',
        tokens: { input: 10, output: 5 },
        cost: null,
      }),
    );

    showActivityButton()?.click();
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();

    expect(activityPanel()?.textContent).toContain('Tokens');
    expect(activityPanel()?.textContent).not.toContain('Cost');
  });

  it('renders a genuinely known zero cost as $0.0000 in the activity panel', async () => {
    setSettledTurn(
      createExecutionChatMessage({
        id: 'msg-assistant-free',
        role: 'assistant',
        rawContent: 'response',
        tokens: { input: 10, output: 5 },
        cost: 0,
      }),
    );

    showActivityButton()?.click();
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();

    expect(activityPanel()?.textContent).toContain('$0.0000');
  });

  it('renders no cost badge when a message has no usage', () => {
    setMessage(
      createExecutionChatMessage({
        id: 'msg-user-no-usage',
        role: 'user',
        rawContent: 'hello',
      }),
    );

    expect(fixture.debugElement.query(By.css('ptah-cost-badge'))).toBeNull();
    expect(
      fixture.debugElement.query(By.css('[data-testid="cost-unavailable"]')),
    ).toBeNull();
  });

  it('hides Show activity when every activity item is unknown', () => {
    setSettledTurn(
      createExecutionChatMessage({
        id: 'msg-assistant-empty-metadata',
        role: 'assistant',
        rawContent: 'response',
        cost: null,
      }),
    );

    expect(
      fixture.nativeElement.querySelector('[data-testid="turn-action-row"]'),
    ).not.toBeNull();
    expect(showActivityButton()).toBeNull();
    expect(activityPanel()).toBeNull();
  });

  it('renders copy and report with compact touch targets on a settled assistant turn', () => {
    setSettledTurn(
      createExecutionChatMessage({
        id: 'msg-assistant-report',
        role: 'assistant',
        rawContent: 'response',
      }),
    );

    const root = fixture.nativeElement as HTMLElement;
    const actionRow = root.querySelector('[data-testid="turn-action-row"]');
    expect(
      actionRow?.querySelector(
        'ptah-copy-button button[aria-label="Copy message"]',
      ),
    ).toBeTruthy();
    const report = actionRow?.querySelector(
      'a[data-testid="report-response-button"]',
    );
    expect(report?.getAttribute('href')).toMatch(/^mailto:help@ptah\.live\?/);
    for (const utility of [
      'compact:[&_button]:!min-h-11',
      'compact:[&_button]:!min-w-11',
      'compact:[&_a]:!min-h-11',
      'compact:[&_a]:!min-w-11',
    ]) {
      expect(actionRow?.classList.contains(utility)).toBe(true);
    }
  });

  it('does NOT render the report control for user messages', () => {
    setMessage(
      createExecutionChatMessage({
        id: 'msg-user-report',
        role: 'user',
        rawContent: 'hello',
      }),
    );

    expect(
      fixture.nativeElement.querySelector(
        '[data-testid="report-response-button"]',
      ),
    ).toBeNull();
  });

  it('emits branchRequested with the message id when the branch button is clicked', () => {
    setMessage(
      createExecutionChatMessage({
        id: 'msg-user-7',
        role: 'user',
        rawContent: 'fork me',
      }),
    );

    const emitted: string[] = [];
    fixture.componentInstance.branchRequested.subscribe((id) =>
      emitted.push(id),
    );

    const button = fixture.debugElement.query(
      By.css('[data-testid="user-branch-button"]'),
    );
    button.nativeElement.click();

    expect(emitted).toEqual(['msg-user-7']);
  });

  it('emits rewindRequested with the message id when the rewind button is clicked', () => {
    setMessage(
      createExecutionChatMessage({
        id: 'msg-user-9',
        role: 'user',
        rawContent: 'rewind me',
      }),
    );

    const emitted: string[] = [];
    fixture.componentInstance.rewindRequested.subscribe((id) =>
      emitted.push(id),
    );

    const button = fixture.debugElement.query(
      By.css('[data-testid="user-rewind-button"]'),
    );
    button.nativeElement.click();

    expect(emitted).toEqual(['msg-user-9']);
  });

  // Sentry NODE-NESTJS-2Y / 2N / 2X — rewind on a historical session that
  // has no live SDK Query handle throws SessionNotActiveError on the
  // backend. The UI guard disables the button and suppresses the click
  // emission so the RPC never fires.
  it('disables the rewind button and suppresses emission when session is inactive', () => {
    fixture = TestBed.createComponent(MessageBubbleComponent);
    fixture.componentRef.setInput(
      'message',
      createExecutionChatMessage({
        id: 'msg-user-inactive',
        role: 'user',
        rawContent: 'cold session',
      }),
    );
    fixture.componentRef.setInput('isSessionActive', false);
    fixture.detectChanges();

    const button = fixture.debugElement.query(
      By.css('[data-testid="user-rewind-button"]'),
    );
    expect(button).not.toBeNull();
    expect(button.nativeElement.disabled).toBe(true);

    const emitted: string[] = [];
    fixture.componentInstance.rewindRequested.subscribe((id) =>
      emitted.push(id),
    );

    // Programmatic click bypasses the `[disabled]` pointer guard but the
    // component's onRewindClick early-returns when isSessionActive is false.
    button.nativeElement.click();
    expect(emitted).toEqual([]);
  });

  it('keeps the rewind button enabled and emits when session is active', () => {
    fixture = TestBed.createComponent(MessageBubbleComponent);
    fixture.componentRef.setInput(
      'message',
      createExecutionChatMessage({
        id: 'msg-user-active',
        role: 'user',
        rawContent: 'live session',
      }),
    );
    fixture.componentRef.setInput('isSessionActive', true);
    fixture.detectChanges();

    const button = fixture.debugElement.query(
      By.css('[data-testid="user-rewind-button"]'),
    );
    expect(button.nativeElement.disabled).toBe(false);

    const emitted: string[] = [];
    fixture.componentInstance.rewindRequested.subscribe((id) =>
      emitted.push(id),
    );
    button.nativeElement.click();
    expect(emitted).toEqual(['msg-user-active']);
  });

  describe('inbound peer bubble', () => {
    function peerMessage(label: string): ExecutionChatMessage {
      return createExecutionChatMessage({
        id: 'msg-peer-1',
        role: 'user',
        rawContent: '**check this**',
        inboundPeer: { label },
      });
    }

    it('renders the peer test id and the sender label instead of "You"', () => {
      setMessage(peerMessage('reviewer'));

      expect(
        fixture.debugElement.query(By.css('[data-testid="chat-peer-message"]')),
      ).toBeTruthy();
      expect(
        fixture.debugElement.query(By.css('[data-testid="chat-user-message"]')),
      ).toBeNull();
      expect(
        fixture.debugElement
          .query(By.css('[data-testid="chat-peer-label"]'))
          .nativeElement.textContent.trim(),
      ).toBe('reviewer');
      expect(
        fixture.debugElement.query(By.css('.cs-user-header')).nativeElement
          .textContent,
      ).not.toContain('You');
    });

    it('states that the sender is unverified', () => {
      setMessage(peerMessage('reviewer'));

      const caption = fixture.debugElement.query(
        By.css('[data-testid="chat-peer-unverified-caption"]'),
      );
      expect(caption.nativeElement.textContent).toContain('unverified');
      expect(
        fixture.debugElement
          .query(By.css('[data-testid="chat-peer-message"]'))
          .nativeElement.classList.contains('border-secondary'),
      ).toBe(true);
      const bubble = fixture.nativeElement.querySelector(
        '[data-testid="chat-peer-message"]',
      ) as HTMLElement;
      expect(bubble.classList.contains('border-l-4')).toBe(true);
      expect(bubble.classList.contains('cs-own-user-bubble')).toBe(false);
    });

    it('routes the body through <markdown>, not innerHTML', () => {
      setMessage(peerMessage('reviewer'));

      const markdown = fixture.debugElement.query(By.css('markdown'));
      expect(markdown).toBeTruthy();
      expect(markdown.componentInstance.data).toBe('**check this**');
    });

    it('shows the message under a neutral label when the label is blank', () => {
      setMessage(peerMessage('   '));

      expect(
        fixture.debugElement.query(By.css('[data-testid="chat-peer-message"]')),
      ).toBeTruthy();
      expect(
        fixture.debugElement
          .query(By.css('[data-testid="chat-peer-label"]'))
          .nativeElement.textContent.trim(),
      ).toBe('peer session');
    });

    it('leaves an ordinary user turn on the user bubble', () => {
      setMessage(
        createExecutionChatMessage({
          id: 'msg-plain',
          role: 'user',
          rawContent: 'typed by me',
        }),
      );

      expect(
        fixture.debugElement.query(By.css('[data-testid="chat-user-message"]')),
      ).toBeTruthy();
      expect(
        fixture.debugElement.query(
          By.css('[data-testid="chat-peer-unverified-caption"]'),
        ),
      ).toBeNull();
    });
  });
});

describe('chat markdown bidi styles', () => {
  it('uses logical edges for callouts, bordered headings, and list cards', () => {
    const css = readFileSync(
      join(__dirname, 'message-bubble-prose.component.css'),
      'utf8',
    );
    const rules = [
      '.callout',
      '.callout-note',
      '.callout-tip',
      '.callout-warning',
      '.callout-important',
      '.callout-caution',
      '.prose-heading-bordered',
      '.prose-list-card ul',
      '.prose-list-card li',
      '.prose-list-card ul > li::before',
    ];
    for (const selector of rules) {
      const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const rule = css.match(new RegExp(`${escaped}\\s*\\{([^}]*)\\}`))?.[1];
      expect(rule).toBeDefined();
      expect(rule).not.toMatch(
        /(?:padding|border|margin)-(?:left|right)\s*:|(?:^|[;\n])\s*(?:left|right)\s*:/,
      );
    }
    expect(css).toMatch(/\.callout \{[^}]*border-inline-start:/);
    expect(css).toMatch(
      /\.prose-heading-bordered \{[^}]*padding-inline-start:[^}]*border-inline-start:/,
    );
    expect(css).toMatch(
      /\.prose-list-card ol,[^{]*\{[^}]*padding-inline-start:/,
    );
    expect(css).toMatch(
      /\.prose-list-card ul > li::before \{[^}]*inset-inline-start:/,
    );
    expect(css).toMatch(
      /\.prose-list-card:has\(> :dir\(rtl\)\) \{\s*direction: rtl;/,
    );
  });

  it('treats plain-text code notes as prose and isolates code controls', () => {
    const css = readFileSync(
      join(__dirname, 'message-bubble.component.css'),
      'utf8',
    );
    const html = readFileSync(
      join(__dirname, 'message-bubble.component.html'),
      'utf8',
    );
    expect(css).toMatch(
      /th, td, \.code-block-note\) \{\s*unicode-bidi: plaintext;/,
    );
    expect(css).toMatch(
      /\.code-block-container \{\s*direction: ltr;\s*unicode-bidi: isolate;/,
    );
    expect(html).toContain(
      '[attr.dir]="mermaidFallbackText() ? null : \'auto\'"',
    );
  });
});

describe('MessageBubbleComponent — rail chrome answer clamp', () => {
  let answerHeight = 0;
  let current: ComponentFixture<MessageBubbleComponent>;

  beforeAll(() => {
    // jsdom has no layout: report the answer's content height from the test.
    Object.defineProperty(HTMLElement.prototype, 'scrollHeight', {
      configurable: true,
      get(this: HTMLElement) {
        return this.classList.contains('cs-answer') ? answerHeight : 0;
      },
    });
  });

  afterAll(() => {
    delete (HTMLElement.prototype as unknown as Record<string, unknown>)[
      'scrollHeight'
    ];
  });

  function render(
    chrome: SessionEmbedChrome | null,
    height: number,
  ): HTMLElement {
    answerHeight = height;
    TestBed.configureTestingModule({
      imports: [MessageBubbleComponent],
      providers: [
        provideSurfaceActiveTesting(),
        { provide: VSCodeService, useValue: { isElectron: false } },
        {
          provide: ChatStore,
          useValue: { getPermissionForTool: () => null },
        },
        { provide: TabManagerService, useValue: tabManagerStub() },
        ...(chrome
          ? [{ provide: SESSION_EMBED_CHROME, useValue: chrome }]
          : []),
      ],
    });
    const fixture = TestBed.createComponent(MessageBubbleComponent);
    fixture.componentRef.setInput(
      'message',
      createExecutionChatMessage({
        id: 'rail-answer',
        role: 'assistant',
        rawContent: 'A long answer',
      }),
    );
    fixture.detectChanges();
    fixture.detectChanges();
    current = fixture;
    return fixture.nativeElement as HTMLElement;
  }

  const toggle = (root: HTMLElement) =>
    root.querySelector<HTMLButtonElement>(
      '[data-testid="rail-answer-clamp-toggle"]',
    );

  it('clamps an answer taller than 20 rem and toggles Show more / Show less', () => {
    const root = render('rail', 900);
    const answer = root.querySelector('.cs-answer') as HTMLElement;
    const button = toggle(root);
    expect(answer.classList).toContain('cs-rail-clamped');
    expect(button?.textContent?.trim()).toBe('Show more');
    expect(button?.getAttribute('aria-expanded')).toBe('false');
    expect(button?.getAttribute('aria-controls')).toBe(answer.id);
    expect(answer.id).toBe('turn-answer-rail-answer');

    button?.click();
    current.detectChanges();
    expect(answer.classList).not.toContain('cs-rail-clamped');
    expect(button?.textContent?.trim()).toBe('Show less');
    expect(button?.getAttribute('aria-expanded')).toBe('true');

    button?.click();
    current.detectChanges();
    expect(answer.classList).toContain('cs-rail-clamped');
    expect(button?.getAttribute('aria-expanded')).toBe('false');
  });

  it('does not clamp a rail answer at or below 20 rem', () => {
    const root = render('rail', 320);
    expect(root.querySelector('.cs-answer')?.classList).not.toContain(
      'cs-rail-clamped',
    );
    expect(toggle(root)).toBeNull();
  });

  it.each([null, 'full', 'bare'] as const)(
    'keeps the default answer markup for chrome %s',
    (chrome) => {
      const root = render(chrome, 900);
      const answer = root.querySelector('.cs-answer') as HTMLElement;
      expect(answer.classList).not.toContain('cs-rail-clamped');
      expect(answer.hasAttribute('id')).toBe(false);
      expect(toggle(root)).toBeNull();
    },
  );
});

describe('MessageBubbleComponent — wizard progress line', () => {
  const message = createExecutionChatMessage({
    id: 'wizard-turn',
    role: 'assistant',
    rawContent: 'Updating the page',
  });

  /** A turn with `tools` tool calls, so the disclosure row renders. */
  function turnWithTools(tools: number) {
    const base = buildTurnContexts([message]).get(message.id);
    if (!base) throw new Error('turn context missing');
    return {
      ...base,
      hasActivity: true,
      messages: [
        {
          id: message.id,
          timestamp: null,
          toolCount: tools,
          filesChanged: 0,
        },
      ],
    };
  }

  function render(options: {
    workflows?: Record<string, string | undefined>;
    activeTabId?: string | null;
    context?: string | null;
    live: boolean;
    logOpen?: boolean | null;
    tools?: number;
    pageHost?: boolean;
  }): ComponentFixture<MessageBubbleComponent> {
    TestBed.configureTestingModule({
      imports: [MessageBubbleComponent],
      providers: [
        provideSurfaceActiveTesting(),
        { provide: VSCodeService, useValue: { isElectron: false } },
        {
          provide: PROJECT_PAGE_HOST_AVAILABLE,
          useValue: () => options.pageHost ?? true,
        },
        { provide: ChatStore, useValue: { getPermissionForTool: () => null } },
        {
          provide: TabManagerService,
          useValue: tabManagerStub(
            options.workflows ?? {},
            options.activeTabId ?? null,
          ),
        },
        ...(options.context !== undefined
          ? [
              {
                provide: SESSION_CONTEXT,
                useValue: signal(options.context),
              },
            ]
          : []),
      ],
    });
    const fixture = TestBed.createComponent(MessageBubbleComponent);
    fixture.componentRef.setInput('message', message);
    fixture.componentRef.setInput('turn', turnWithTools(options.tools ?? 3));
    fixture.componentRef.setInput('isStreaming', options.live);
    fixture.componentRef.setInput('turnLive', options.live);
    fixture.componentRef.setInput('logOpen', options.logOpen ?? null);
    fixture.detectChanges();
    return fixture;
  }

  const row = (fixture: ComponentFixture<MessageBubbleComponent>) =>
    (fixture.nativeElement as HTMLElement).querySelector<HTMLButtonElement>(
      '[data-test="turn-disclosure-row"]',
    );

  it('starts collapsed with the project-page label while a wizard tab streams', () => {
    const fixture = render({
      workflows: { w1: 'harness-new-project' },
      activeTabId: 'w1',
      live: true,
    });
    expect(row(fixture)?.getAttribute('aria-expanded')).toBe('false');
    expect(row(fixture)?.textContent).toContain(
      'Working: updating the project page - 3 steps',
    );
  });

  it('reads the wizard tab from SESSION_CONTEXT before the active tab', () => {
    const fixture = render({
      workflows: { w1: 'harness-new-project', other: undefined },
      activeTabId: 'other',
      context: 'w1',
      live: true,
    });
    expect(row(fixture)?.getAttribute('aria-expanded')).toBe('false');
    expect(row(fixture)?.textContent).toContain('Working: updating');
  });

  it('shows "Done: N steps" once the wizard turn settles', () => {
    const fixture = render({
      workflows: { w1: 'harness-new-project' },
      activeTabId: 'w1',
      live: false,
      tools: 1,
    });
    expect(row(fixture)?.textContent).toContain('Done: 1 step');
    expect(row(fixture)?.textContent).not.toContain('1 steps');
    expect(row(fixture)?.getAttribute('aria-expanded')).toBe('false');
  });

  it('lets the user expand the wizard log', () => {
    const fixture = render({
      workflows: { w1: 'harness-new-project' },
      activeTabId: 'w1',
      live: true,
      logOpen: true,
    });
    expect(row(fixture)?.getAttribute('aria-expanded')).toBe('true');
  });

  it('keeps the plain tool lines and label for a wizard tab in a host without the project page', () => {
    const fixture = render({
      workflows: { w1: 'harness-new-project' },
      activeTabId: 'w1',
      live: true,
      pageHost: false,
    });
    expect(row(fixture)?.getAttribute('aria-expanded')).toBe('true');
    expect(row(fixture)?.textContent).toContain('Working');
    expect(row(fixture)?.textContent).not.toContain('project page');
  });

  it('leaves other tabs unchanged: open while streaming, plain label', () => {
    const fixture = render({
      workflows: { t1: undefined },
      activeTabId: 't1',
      live: true,
    });
    expect(row(fixture)?.getAttribute('aria-expanded')).toBe('true');
    expect(row(fixture)?.textContent).toContain('Working');
    expect(row(fixture)?.textContent).not.toContain('project page');
  });

  it('keeps the plain settled label on other tabs', () => {
    const fixture = render({
      workflows: { t1: 'harness-configure' },
      activeTabId: 't1',
      live: false,
    });
    expect(row(fixture)?.textContent).toContain('Worked');
    expect(row(fixture)?.textContent).not.toContain('Done:');
  });
});

describe('MessageBubbleComponent — Antigravity generating disclosure row (B4b-2)', () => {
  const vscodeStub: Partial<VSCodeService> = {
    getPtahIconUri: () => 'data:image/svg+xml;base64,PHN2Zy8+',
    getPtahUserIconUri: () => 'data:image/svg+xml;base64,PHN2Zy8+',
  };
  const chatStoreStub: Partial<ChatStore> = {
    getPermissionForTool: () => null,
    handlePermissionResponse: jest.fn(),
  };

  function setup(): void {
    TestBed.configureTestingModule({
      imports: [MessageBubbleComponent],
      providers: [
        provideSurfaceActiveTesting(),
        { provide: VSCodeService, useValue: vscodeStub },
        { provide: ChatStore, useValue: chatStoreStub },
        { provide: TabManagerService, useValue: tabManagerStub() },
      ],
    });
  }

  it('shows noninteractive status row on a text-only Antigravity generating turn and hides it once settled', () => {
    setup();
    const user = createExecutionChatMessage({
      id: 'u1',
      role: 'user',
      timestamp: 5_000,
      rawContent: 'hi',
    });
    const assistant = createExecutionChatMessage({
      id: 'a1',
      role: 'assistant',
      timestamp: 5_000,
      rawContent: 'Hello',
    });
    const baseTurn = buildTurnContexts([user, assistant]).get('a1');
    expect(baseTurn).toBeDefined();
    if (!baseTurn) return;

    const fixture = TestBed.createComponent(MessageBubbleComponent);
    fixture.componentRef.setInput('message', assistant);
    fixture.componentRef.setInput('turn', {
      ...baseTurn,
      generatingStatus: {
        startedAt: 1_000,
        backgroundWorking: true,
        stallNotice: { reason: 'reply-unsettled', silentMs: 30_000 },
      },
    });
    fixture.componentRef.setInput('isStreaming', true);
    fixture.componentRef.setInput('turnLive', true);
    fixture.componentRef.setInput('now', 15_000);
    fixture.detectChanges();

    const root = fixture.nativeElement as HTMLElement;
    expect(
      root.querySelector('button[data-test="turn-disclosure-row"]'),
    ).toBeNull();
    const status = root.querySelector<HTMLElement>(
      'div[role="status"][data-test="turn-disclosure-row"]',
    );
    expect(status).not.toBeNull();
    expect(status?.textContent).toContain('Working in background');
    expect(status?.textContent).toContain('14s');
    expect(
      status?.querySelector('[data-test="turn-disclosure-meta"]')?.textContent,
    ).toBe('Waiting for turn to finish · click Stop to end');

    // Once settled, text-only turns remain hidden.
    fixture.componentRef.setInput('turn', baseTurn);
    fixture.componentRef.setInput('isStreaming', false);
    fixture.componentRef.setInput('turnLive', false);
    fixture.detectChanges();
    expect(root.querySelector('[data-test="turn-disclosure-row"]')).toBeNull();
  });

  it('keeps non-Antigravity text-only live turns free of the disclosure row', () => {
    setup();
    const user = createExecutionChatMessage({
      id: 'u1',
      role: 'user',
      timestamp: 5_000,
      rawContent: 'hi',
    });
    const assistant = createExecutionChatMessage({
      id: 'a1',
      role: 'assistant',
      timestamp: 5_000,
      rawContent: 'Hello',
    });
    const baseTurn = buildTurnContexts([user, assistant]).get('a1');
    expect(baseTurn).toBeDefined();
    if (!baseTurn) return;

    const fixture = TestBed.createComponent(MessageBubbleComponent);
    fixture.componentRef.setInput('message', assistant);
    fixture.componentRef.setInput('turn', baseTurn);
    fixture.componentRef.setInput('isStreaming', true);
    fixture.componentRef.setInput('turnLive', true);
    fixture.componentRef.setInput('now', 15_000);
    fixture.detectChanges();

    const root = fixture.nativeElement as HTMLElement;
    expect(root.querySelector('[data-test="turn-disclosure-row"]')).toBeNull();
  });

  it('keeps collapsible button and attaches stall notice when Antigravity generating turn has activity', () => {
    setup();
    const user = createExecutionChatMessage({
      id: 'u1',
      role: 'user',
      timestamp: 5_000,
      rawContent: 'hi',
    });
    const assistant = createExecutionChatMessage({
      id: 'a1',
      role: 'assistant',
      timestamp: 5_000,
      rawContent: 'Done',
    });
    const baseTurn = buildTurnContexts([user, assistant]).get('a1');
    expect(baseTurn).toBeDefined();
    if (!baseTurn) return;

    const fixture = TestBed.createComponent(MessageBubbleComponent);
    fixture.componentRef.setInput('message', assistant);
    fixture.componentRef.setInput('turn', {
      ...baseTurn,
      hasActivity: true,
      messages: [
        {
          id: 'a1',
          timestamp: 5_000,
          toolCount: 1,
          filesChanged: 0,
        },
      ],
      generatingStatus: {
        startedAt: 2_000,
        backgroundWorking: true,
        stallNotice: { reason: 'inactive', silentMs: 900_000 },
      },
    });
    fixture.componentRef.setInput('isStreaming', true);
    fixture.componentRef.setInput('turnLive', true);
    fixture.componentRef.setInput('now', 12_000);
    fixture.detectChanges();

    const root = fixture.nativeElement as HTMLElement;
    const btn = root.querySelector<HTMLButtonElement>(
      'button[data-test="turn-disclosure-row"]',
    );
    expect(btn).not.toBeNull();
    expect(btn?.getAttribute('aria-controls')).toBe('turn-log-u1');
    expect(btn?.textContent).toContain('Working in background');
    expect(btn?.textContent).toContain('10s');
    expect(
      btn?.querySelector('[data-test="turn-disclosure-meta"]')?.textContent,
    ).toBe('1 tool · No updates for 15m · click Stop to end');
  });
});
