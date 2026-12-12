import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { By } from '@angular/platform-browser';
import {
  AgentPermissionResponder,
  ChatStore,
  CompactSessionCardComponent,
  SessionGitDockOpener,
  SessionGitStatsStore,
  SessionOrganizationCache,
  SessionOrganizerService,
  SessionRowActionsService,
  SessionWorktreeLookup,
  TabManagerService,
} from '@ptah-extension/chat';
import { ConversationRegistry, TabSessionBinding } from '@ptah-extension/chat-state';
import { AgentMonitorStore, PermissionHandlerService } from '@ptah-extension/chat-streaming';
import type { TabState } from '@ptah-extension/chat-types';
import { NotificationService } from '@ptah-extension/core';
import { provideMarkdown } from 'ngx-markdown';
import { CanvasDetailService } from '../canvas-detail/canvas-detail.service';
import { DEFAULT_TILE_WIDTH } from '../canvas-layout-intent';
import { CanvasStore } from '../canvas.store';
import { CanvasRailCardComponent } from './canvas-rail-card.component';
import { CanvasRailComponent } from './canvas-rail.component';

const workspacePath = '/board';
function tab(id: string, overrides: Partial<TabState> = {}): TabState {
  return {
    id, title: id, status: 'loaded', claudeSessionId: 'sdk-' + id,
    messages: [], streamingState: null, sessionStats: null, liveModelStats: null, ...overrides,
  } as TabState;
}

function mount(model?: TabState[]) {
  const tabs = signal(model ?? [
    tab('Predecessor', { claudeSessionId: 'sdk-Old' as TabState['claudeSessionId'] }),
    tab('Successor', { handoffFrom: [{ tabId: 'Predecessor', aliasId: null, sessionId: 'sdk-Predecessor' }] }),
    tab('Other'),
    tab('Child', { agentOrigin: { parentSessionId: 'sdk-Predecessor' } as TabState['agentOrigin'] }),
  ]);
  const rename = jest.fn().mockResolvedValue('renamed');
  TestBed.configureTestingModule({
    imports: [CanvasRailComponent],
    providers: [
      provideMarkdown(),
      { provide: TabManagerService, useValue: {
        tabs, getWorkspaceTabs: tabs, backgroundTabsRevision: () => 0, activeTabId: () => null,
        findTabByIdAcrossWorkspaces: (id: string) => {
          const found = tabs().find(item => item.id === id);
          return found ? { tab: found, workspacePath } : null;
        },
        findTabBySessionId: () => null,
      } },
      { provide: CanvasStore, useValue: { isSessionRunning: () => false } },
      { provide: CanvasDetailService, useValue: {} },
      { provide: SessionOrganizerService, useValue: { available: () => false } },
      { provide: SessionRowActionsService, useValue: { rename } },
      { provide: ChatStore, useValue: { sessions: () => [] } },
      { provide: SessionOrganizationCache, useValue: { organizationFor: () => () => null } },
      { provide: PermissionHandlerService, useValue: {
        permissionRequests: () => [], questionRequests: () => [], routingTargetRevision: () => 0,
      } },
      { provide: TabSessionBinding, useValue: { conversationFor: () => null } },
      { provide: ConversationRegistry, useValue: {} },
      { provide: AgentMonitorStore, useValue: {
        agents: () => [], agentsOwnedBySession: () => [], subagents: () => new Map(),
      } },
      { provide: SessionGitStatsStore, useValue: {
        track: () => () => undefined, stateFor: () => ({ kind: 'none' }),
      } },
      { provide: SessionWorktreeLookup, useValue: { worktreeFor: () => ({ worktreePath: null }) } },
      { provide: SessionGitDockOpener, useValue: {} },
      { provide: AgentPermissionResponder, useValue: {} },
    ],
  });
  const fixture = TestBed.createComponent(CanvasRailComponent);
  const host: HTMLElement = fixture.nativeElement;
  fixture.componentRef.setInput('workspacePath', workspacePath);
  fixture.componentRef.setInput('tiles', tabs().map(({ id: tabId }, order) => ({
    tabId, order, width: DEFAULT_TILE_WIDTH, rowBreakBefore: false,
  })));
  const render = () => fixture.detectChanges();
  const row = (id: string) => host.querySelector<HTMLElement>('[data-rail-row-id="' + id + '"]')!;
  const card = (id: string) => fixture.debugElement.queryAll(By.directive(CanvasRailCardComponent))
    .map(debug => debug.injector.get(CanvasRailCardComponent)).find(component => component.tabId() === id)!;
  const compact = (id: string) => fixture.debugElement.queryAll(By.directive(CompactSessionCardComponent))
    .map(debug => debug.injector.get(CompactSessionCardComponent)).find(component => component.tab().id === id)!;
  const reparent = () => tabs.update(list => list.map(item => item.id === 'Child' ? {
    ...item, agentOrigin: { ...item.agentOrigin!, parentTabId: 'Other', parentSessionId: 'sdk-Other' },
  } : item));
  render();
  return { fixture, host, row, card, compact, reparent, render, rename };
}

describe('Canvas rail with real cards', () => {
  it('restores remounted row and action focus and drives tint using the resolved parent', () => {
    const { row, compact, reparent, render } = mount();
    const child = row('Child');
    child.focus();
    render();
    expect(compact('Successor').relatedHighlight()).toBe(true);
    expect(compact('Predecessor').relatedHighlight()).toBe(false);
    row('Successor').querySelector<HTMLElement>('.rail-actions-trigger')!.focus();
    render();
    expect(compact('Child').relatedHighlight()).toBe(true);
    child.querySelector<HTMLElement>('.rail-actions-trigger')!.focus();
    render();
    reparent();
    render();
    expect(row('Child')).not.toBe(child);
    expect(document.activeElement).toBe(row('Child'));
    render();
    expect(compact('Other').relatedHighlight()).toBe(true);
    expect(compact('Successor').relatedHighlight()).toBe(false);
    const outside = document.createElement('button');
    document.body.append(outside);
    try {
      outside.focus();
      render();
      expect(compact('Other').relatedHighlight()).toBe(false);
    } finally {
      outside.remove();
    }
  });

  it('keeps Rename composition mounted and restores its draft and focus after reparent and regroup', async () => {
    const { fixture, row, card, compact, reparent, render, rename } = mount();
    const editor = () => document.querySelector<HTMLInputElement>('input[aria-label="Session name"]')!;
    row('Child').focus();
    card('Child').startRename();
    render();
    await fixture.whenStable();
    const first = editor();
    expect(document.activeElement).toBe(first);
    expect(compact('Successor').relatedHighlight()).toBe(true);
    first.dispatchEvent(new Event('compositionstart', { bubbles: true }));
    first.value = 'Renamed child';
    first.dispatchEvent(new Event('input', { bubbles: true }));
    reparent();
    fixture.componentRef.setInput('states', new Map([['Other', 'running']]));
    render();
    expect(editor()).toBe(first);
    expect(document.activeElement).toBe(first);
    first.dispatchEvent(new Event('compositionend', { bubbles: true }));
    render();
    await fixture.whenStable();
    const reopened = editor();
    expect(reopened).not.toBe(first);
    expect(reopened.value).toBe('Renamed child');
    expect(document.activeElement).toBe(reopened);
    reopened.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    reopened.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    await fixture.whenStable();
    expect(rename).toHaveBeenCalledTimes(1);
  });

  it('exposes the full treeitem name for an orphan parent in both densities and widths', () => {
    const { fixture, row, render } = mount([
      tab('Orphan', { agentOrigin: { parentTabId: 'Missing' } as TabState['agentOrigin'] }),
      tab('Child', { agentOrigin: { parentTabId: 'Orphan' } as TabState['agentOrigin'] }),
    ]);
    const orphan = row('Orphan');
    const child = row('Child');
    for (const density of ['comfortable', 'dense']) {
      fixture.componentRef.setInput('density', density);
      for (const collapsed of [false, true]) {
        fixture.componentRef.setInput('collapsed', collapsed);
        render();
        const orphanName = document.getElementById(orphan.getAttribute('aria-labelledby')!)?.textContent;
        const childName = document.getElementById(child.getAttribute('aria-labelledby')!)?.textContent;
        expect(orphanName).toContain('Orphan, Idle');
        expect(orphanName).toContain('1 child session');
        expect(orphanName).toContain('parent: agent session');
        expect(childName).toContain('Child, Idle');
        expect(childName).not.toContain('parent:');
      }
    }
  });

  it('renders one dot and one action per tile at 56 px with a folded child request', () => {
    const { fixture, host, row, render } = mount();
    TestBed.inject(NotificationService).upsert({
      key: 'permission:child', generation: 1, workspacePath, tabId: 'Child', source: 'chat',
      workspaceName: 'Board', severity: 'warning', actionable: true, soundEligible: false,
      kind: 'permission', sessionTitle: 'Child', title: 'Permission', detail: 'Continue?',
      actions: [{ id: 'allow', label: 'Allow' }],
    });
    row('Successor').querySelector<HTMLElement>('[data-rail-twisty]')!.click();
    render();
    expect(row('Child').closest('[hidden]')).not.toBeNull();
    fixture.componentRef.setInput('collapsed', true);
    render();
    expect(host.querySelectorAll('.rail-collapsed')).toHaveLength(4);
    expect(host.querySelectorAll('.rail-actions-trigger')).toHaveLength(4);
    expect(host.querySelectorAll('[role=treeitem][tabindex="0"]')).toHaveLength(1);
    expect(row('Child').closest('[hidden]')).toBeNull();
    expect(row('Child').querySelector('.rail-collapsed')?.getAttribute('aria-label')).toContain('Needs input, 1');
    fixture.componentRef.setInput('collapsed', false);
    render();
    expect(row('Child').closest('[hidden]')).not.toBeNull();
  });

  it('keeps the denial editor in the roving row Tab and Shift+Tab sequence', async () => {
    const { fixture, host, row, render } = mount();
    TestBed.inject(NotificationService).upsert({
      key: 'permission:child', generation: 1, workspacePath, tabId: 'Child', source: 'chat',
      workspaceName: 'Board', severity: 'warning', actionable: true, soundEligible: false,
      kind: 'permission', sessionTitle: 'Child', title: 'Permission', detail: 'Continue?',
      actions: [
        { id: 'allow', label: 'Allow' }, { id: 'deny', label: 'Deny' },
        { id: 'deny_with_message', label: 'Deny with message' },
      ],
    });
    const child = row('Child');
    child.focus();
    render();
    child.querySelector<HTMLButtonElement>('[aria-label="More permission actions"]')!.click();
    render();
    [...child.querySelectorAll<HTMLButtonElement>('button')]
      .find(button => button.textContent?.trim() === 'Deny with message')!.click();
    render();
    await fixture.whenStable();
    const editor = child.querySelector<HTMLInputElement>('form input')!;
    expect(document.activeElement).toBe(editor);
    const tabs = [...host.querySelectorAll<HTMLElement>('[tabindex], button, input')]
      .filter(element => element.tabIndex >= 0 && !element.closest('[hidden]') && !element.matches(':disabled'));
    const index = tabs.indexOf(editor);
    expect(index).toBeGreaterThan(tabs.indexOf(child));
    expect(tabs[index + 1].textContent?.trim()).toBe('Send denial');
    for (const shiftKey of [false, true]) {
      const event = new KeyboardEvent('keydown', { key: 'Tab', shiftKey, bubbles: true, cancelable: true });
      editor.dispatchEvent(event);
      expect(event.defaultPrevented).toBe(false);
    }
    expect(host.querySelectorAll('[role=treeitem][tabindex="0"]')).toHaveLength(1);
  });
});
