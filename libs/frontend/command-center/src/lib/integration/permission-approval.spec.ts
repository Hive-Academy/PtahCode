import { TestBed } from '@angular/core/testing';
import { createHarness } from './integration-harness.testing';

function button(
  root: HTMLElement,
  label: string,
): HTMLButtonElement | undefined {
  return Array.from(root.querySelectorAll('button')).find(
    (item) => item.textContent?.trim() === label,
  );
}

describe('Command Center permission approval', () => {
  afterEach(() => TestBed.resetTestingModule());

  it.each(['ptah_browser_click', 'ptah_browser_type', 'ptah_browser_evaluate'])(
    'shows the full description and approves %s by click while refusing voice',
    async (toolName) => {
      const { fixture, chat } = createHarness();
      const page = fixture.componentInstance.page;
      await page.open();
      page.coordinator.chooseCurrentTab();
      const description =
        'First line\n' +
        'Full browser action detail '.repeat(80) +
        '\nLast line';
      chat.permissionRequests.set([
        {
          id: 'browser',
          tabId: page.store.markedTabId() ?? '',
          toolName,
          toolInput: { origin: 'https://example.com' },
          description,
          timestamp: 1,
          timeoutAt: 0,
        },
      ]);
      fixture.detectChanges();
      const root = fixture.nativeElement as HTMLElement;
      expect(
        root.querySelector('[data-testid="browser-approval-text"]')
          ?.textContent,
      ).toBe(description);
      expect(await page.submitDraft('Approve', 'voice')).toBe('refused');
      expect(chat.handlePermissionResponse).not.toHaveBeenCalled();
      const approve = button(root, 'Approve');
      expect(approve).toBeDefined();
      approve?.click();
      fixture.detectChanges();
      expect(chat.handlePermissionResponse).toHaveBeenCalledWith({
        id: 'browser',
        decision: 'allow',
      });
      expect(root.textContent).not.toContain(
        'That answer is not accepted here',
      );
      fixture.destroy();
    },
  );

  it.each([
    ['write', { path: '/workspace/file.txt', content: 'new content' }],
    [
      'edit',
      { path: '/workspace/file.txt', oldText: 'before', newText: 'after' },
    ],
    ['bash', { command: 'echo first\necho second' }],
  ])(
    'directs Pi %s to chat with no unusable Approve button and permits Deny',
    async (toolName, inputs) => {
      const { fixture, chat } = createHarness();
      const page = fixture.componentInstance.page;
      await page.open();
      page.coordinator.chooseCurrentTab();
      chat.permissionRequests.set([
        {
          id: 'pi',
          tabId: page.store.markedTabId() ?? '',
          toolName,
          toolInput: { ...inputs, chatMode: 'agent' },
          description: toolName,
          timestamp: 1,
          timeoutAt: 0,
        },
      ]);
      fixture.detectChanges();
      const root = fixture.nativeElement as HTMLElement;
      expect(
        root.querySelector('[data-testid="pending-chat-review"]')?.textContent,
      ).toContain('review the full tool inputs');
      expect(root.querySelector('ptah-browser-approval-details')).toBeNull();
      expect(button(root, 'Approve')).toBeUndefined();
      expect(await page.submitDraft('Approve', 'voice')).toBe('refused');
      expect(page.answerPermission('pi', 'Approve')).toBe(false);
      expect(chat.handlePermissionResponse).not.toHaveBeenCalled();
      button(root, 'Deny')?.click();
      expect(chat.handlePermissionResponse).toHaveBeenCalledWith({
        id: 'pi',
        decision: 'deny',
      });
      fixture.destroy();
    },
  );
});
