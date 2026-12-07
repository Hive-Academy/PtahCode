import {
  Component,
  Input,
  NgModule,
  ChangeDetectionStrategy,
  signal,
  input,
  output,
  type TemplateRef,
} from '@angular/core';

jest.mock('ngx-markdown', () => {
  @Component({
    // eslint-disable-next-line @angular-eslint/component-selector
    selector: 'markdown',
    standalone: true,
    changeDetection: ChangeDetectionStrategy.OnPush,
    template: '<div></div>',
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

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { TestBed, type ComponentFixture } from '@angular/core/testing';
import { By } from '@angular/platform-browser';
import { FILE_LINK_OPENER, SURFACE_ACTIVE } from '@ptah-extension/core';
import type {
  ExecutionNode,
  PermissionRequest,
  PermissionResponse,
} from '@ptah-extension/shared';
import { ExecutionNodeComponent } from './execution-node.component';
import { InlineAgentBubbleComponent } from './inline-agent-bubble.component';
import {
  SESSION_EMBED_CHROME,
  type SessionEmbedChrome,
} from '../../../tokens/session-embed-chrome.token';

/** Stand-in for the agent bubble: the real one injects agent-monitor stores. */
@Component({
  selector: 'ptah-inline-agent-bubble',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `<div data-testid="agent-bubble-stub">{{ node().id }}</div>`,
})
class InlineAgentBubbleStubComponent {
  readonly node = input.required<ExecutionNode>();
  readonly getPermissionForTool = input<
    ((toolCallId: string) => PermissionRequest | null) | undefined
  >();
  readonly nodeTemplate = input<TemplateRef<unknown>>();
  readonly isFinalizing = input<boolean>(false);
  readonly fillHeight = input(false);
  readonly permissionResponded = output<PermissionResponse>();
}

function sendMessageNode(children: ExecutionNode[]): ExecutionNode {
  return {
    id: 'tool-send',
    type: 'tool',
    status: 'complete',
    content: null,
    toolName: 'SendMessage',
    toolCallId: 'toolu_send_1',
    toolInput: { to: 'researcher', message: 'Keep going' },
    children,
  } as ExecutionNode;
}

const nestedAgent = {
  id: 'agent-nested',
  type: 'agent',
  status: 'streaming',
  content: null,
  agentType: 'researcher',
  children: [],
} as unknown as ExecutionNode;

const bashTool = {
  id: 'tool-bash',
  type: 'tool',
  status: 'complete',
  content: null,
  toolName: 'Bash',
  toolCallId: 'toolu_bash_1',
  toolInput: { command: 'ls' },
  toolOutput: 'a.txt\nb.txt',
  children: [],
} as unknown as ExecutionNode;

/**
 * Rail density (design-spec §1, §7): under session chrome 'rail' a node past
 * depth 1 drops its card frame for a 2 px base-300 left rule, and tool
 * output starts collapsed. Other chromes render today's markup.
 */
describe('ExecutionNodeComponent — rail chrome density', () => {
  function setup(chrome: SessionEmbedChrome | null): void {
    TestBed.configureTestingModule({
      imports: [ExecutionNodeComponent],
      providers: [
        { provide: SURFACE_ACTIVE, useValue: signal(true) },
        { provide: FILE_LINK_OPENER, useValue: { open: jest.fn() } },
        ...(chrome ? [{ provide: SESSION_EMBED_CHROME, useValue: chrome }] : []),
      ],
    });
    TestBed.overrideComponent(ExecutionNodeComponent, {
      remove: { imports: [InlineAgentBubbleComponent] },
      add: { imports: [InlineAgentBubbleStubComponent] },
    });
  }

  afterEach(() => TestBed.resetTestingModule());

  function render(
    node: ExecutionNode,
    depth: number,
  ): ComponentFixture<ExecutionNodeComponent> {
    const fixture = TestBed.createComponent(ExecutionNodeComponent);
    fixture.componentRef.setInput('node', node);
    fixture.componentRef.setInput('depth', depth);
    fixture.detectChanges();
    return fixture;
  }

  function nodeHosts(
    fixture: ComponentFixture<ExecutionNodeComponent>,
  ): HTMLElement[] {
    return [
      fixture.nativeElement as HTMLElement,
      ...fixture.debugElement
        .queryAll(By.directive(ExecutionNodeComponent))
        .map((d) => d.nativeElement as HTMLElement),
    ];
  }

  it('flattens the nested node at depth 2 and keeps depth 1 framed', () => {
    setup('rail');
    const fixture = render(sendMessageNode([nestedAgent]), 1);
    const [outer, nested] = nodeHosts(fixture);

    expect(outer.classList).not.toContain('exec-rail-flat');
    expect(nested.classList).toContain('exec-rail-flat');
    expect(
      nested.querySelector('[data-testid="agent-bubble-stub"]')?.textContent,
    ).toContain('agent-nested');
  });

  it('draws the left rule and drops the card frame in the component styles', () => {
    // The Jest preset does not attach component styles to the document.
    const css = readFileSync(
      join(__dirname, 'execution-node.component.ts'),
      'utf8',
    );

    expect(css).toMatch(
      /\.exec-rail-flat[^{]*\{\s*border-left: 2px solid oklch\(var\(--b3\)\);/,
    );
    expect(css).toMatch(
      /\.exec-rail-flat[^{]*ptah-inline-agent-bubble[^{]*\{\s*border-width: 0;\s*border-radius: 0;\s*background: transparent;/,
    );
  });

  it('flattens a node rendered directly at depth 2', () => {
    setup('rail');
    const fixture = render(bashTool, 2);
    expect((fixture.nativeElement as HTMLElement).classList).toContain(
      'exec-rail-flat',
    );
  });

  it('starts tool output collapsed in the rail', () => {
    setup('rail');
    const el: HTMLElement = render(bashTool, 2).nativeElement;

    expect(el.querySelector('ptah-tool-call-item')).not.toBeNull();
    expect(el.querySelector('#tool-tool-bash')).toBeNull();
    expect(el.textContent).not.toContain('b.txt');
  });

  it.each([null, 'full', 'bare'] as const)(
    'renders today\'s markup for chrome %s at every depth',
    (chrome) => {
      setup(chrome);
      const fixture = render(sendMessageNode([nestedAgent]), 1);
      for (const host of nodeHosts(fixture)) {
        expect(host.classList).not.toContain('exec-rail-flat');
      }
      expect(
        render(bashTool, 3).nativeElement.classList,
      ).not.toContain('exec-rail-flat');
    },
  );
});
