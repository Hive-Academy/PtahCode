import { OverlayContainer } from '@angular/cdk/overlay';
import { Component, Input, signal } from '@angular/core';
import { TestBed, type ComponentFixture } from '@angular/core/testing';
import {
  ClaudeRpcService,
  VSCodeService,
  WorkspaceScopeService,
} from '@ptah-extension/core';
import { rpcError, rpcSuccess } from '@ptah-extension/core/testing';
import { Download, FileText, RotateCw, Sparkles } from 'lucide-angular';
import { MarkdownBlockComponent } from '@ptah-extension/markdown';
import type { EnhancedPromptsGetStatusResponse } from '@ptah-extension/shared';
import { SystemPromptDrawerComponent } from './system-prompt-drawer.component';
import { isDisabledControl } from '../feedback/busy-disabled.testing';
import { SettingsSaveFeedbackService } from '../feedback/settings-save-feedback.service';

@Component({
  selector: 'ptah-markdown-block',
  standalone: true,
  template: '<div data-testid="markdown-stub">{{ content }}</div>',
})
class MarkdownBlockStubComponent {
  @Input() content = '';
}

@Component({
  standalone: true,
  imports: [SystemPromptDrawerComponent],
  template: `
    <ptah-system-prompt-drawer
      [isOpen]="isOpen()"
      (closed)="onClosed()"
      (changed)="onChanged()"
      (statusObserved)="observedWorkspaces.push($event)"
    />
  `,
})
class TestHostComponent {
  readonly isOpen = signal(true);
  closedCalled = false;
  changedCalled = false;
  readonly observedWorkspaces: string[] = [];

  onClosed(): void {
    this.closedCalled = true;
  }

  onChanged(): void {
    this.changedCalled = true;
  }
}

describe('SystemPromptDrawerComponent', () => {
  let fixture: ComponentFixture<TestHostComponent>;
  let host: TestHostComponent;
  let element: HTMLElement;
  let call: jest.Mock;
  /** Regenerate and download outcomes go to the page toast, not into the drawer. */
  let announce: jest.Mock;

  const defaultStatus: EnhancedPromptsGetStatusResponse = {
    enabled: true,
    hasGeneratedPrompt: true,
    generatedAt: '2026-10-01T12:00:00.000Z',
    detectedStack: {
      frameworks: ['Angular', 'NestJS'],
      languages: ['TypeScript'],
      projectType: 'Monorepo',
      buildTools: [],
      testingFrameworks: [],
      additionalTools: [],
      configFiles: [],
    },
    cacheValid: true,
  };

  async function render(
    status: EnhancedPromptsGetStatusResponse = defaultStatus,
    statusError?: string,
  ): Promise<void> {
    call = jest.fn(async (method: string) => {
      if (method === 'enhancedPrompts:getStatus') {
        return statusError ? rpcError(statusError) : rpcSuccess(status);
      }
      if (method === 'enhancedPrompts:getPromptContent') {
        return rpcSuccess({
          content: '# Project Instructions\n\nFollow these rules.',
        });
      }
      if (method === 'enhancedPrompts:regenerate') {
        return rpcSuccess({
          success: true,
          enabled: true,
          hasGeneratedPrompt: true,
        });
      }
      if (method === 'enhancedPrompts:download') {
        return rpcSuccess({ success: true, filePath: '/path/to/prompt.md' });
      }
      return rpcSuccess(undefined);
    });

    announce = jest.fn();
    TestBed.configureTestingModule({
      imports: [TestHostComponent],
      providers: [
        { provide: ClaudeRpcService, useValue: { call } },
        { provide: SettingsSaveFeedbackService, useValue: { announce } },
      ],
    }).overrideComponent(SystemPromptDrawerComponent, {
      remove: { imports: [MarkdownBlockComponent] },
      add: { imports: [MarkdownBlockStubComponent] },
    });

    fixture = TestBed.createComponent(TestHostComponent);
    host = fixture.componentInstance;
    element = TestBed.inject(OverlayContainer).getContainerElement();
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
  }

  afterEach(() => {
    fixture?.destroy();
    TestBed.resetTestingModule();
  });

  describe('initial render and metadata (A14)', () => {
    it('loads status and renders generated-at timestamp and detected stack', async () => {
      await render();
      expect(call).toHaveBeenCalledWith('enhancedPrompts:getStatus', {
        workspacePath: '.',
      });

      const title = element.querySelector(
        '[data-testid="system-prompt-drawer-title"]',
      );
      expect(title?.textContent?.trim()).toBe('System prompt');

      const generatedAt = element.querySelector(
        '[data-testid="system-prompt-generated-at"]',
      );
      expect(generatedAt).not.toBeNull();
      expect(generatedAt?.textContent).toContain('Generated:');

      const stack = element.querySelector(
        '[data-testid="system-prompt-detected-stack"]',
      );
      expect(stack).not.toBeNull();
      expect(stack?.textContent).toContain('Angular, NestJS');
      expect(stack?.textContent).toContain('TypeScript');
      expect(stack?.textContent).toContain('Monorepo');
    });

    it('renders error alert when status loading fails', async () => {
      await render(defaultStatus, 'Failed to read config');

      const error = element.querySelector(
        '[data-testid="system-prompt-drawer-error"]',
      );
      expect(error).not.toBeNull();
      expect(error?.textContent).toContain(
        'Could not load the system prompt status.',
      );
      expect(error?.textContent).not.toContain('Failed to read config');
    });
  });

  describe('copy and icons (F24, F41)', () => {
    const drawer = (): SystemPromptDrawerComponent =>
      fixture.debugElement.children[0]
        ?.componentInstance as SystemPromptDrawerComponent;

    it('shows "Loading system prompt…" as the subtitle while the status loads', async () => {
      await render();
      drawer().isLoading.set(true);
      fixture.detectChanges();

      expect(drawer().subtitle()).toBe('Loading system prompt…');
      expect(
        element
          .querySelector('[data-testid="system-prompt-drawer-loading"]')
          ?.textContent?.trim(),
      ).toBe('Loading system prompt status…');
    });

    it('has no wrongly decoded character in the rendered drawer', async () => {
      await render({
        ...defaultStatus,
        regenerationStartedAt: new Date().toISOString(),
      });

      expect(
        element.querySelector('[data-testid="regenerate-may-be-running"]'),
      ).not.toBeNull();
      expect(element.textContent).not.toMatch(/\u00e2\u20ac/);
    });

    it('uses FileText for the empty state and keeps Sparkles for the header and the preview', async () => {
      await render();

      expect(drawer().FileTextIcon).toBe(FileText);
      expect(drawer().SparklesIcon).toBe(Sparkles);
    });
  });

  describe('empty state (A18)', () => {
    it('renders empty-state guidance and disables action buttons when no prompt generated', async () => {
      await render({
        enabled: false,
        hasGeneratedPrompt: false,
        generatedAt: null,
        detectedStack: null,
        cacheValid: false,
      });

      const emptyState = element.querySelector(
        '[data-testid="system-prompt-empty-state"]',
      );
      expect(emptyState).not.toBeNull();
      expect(emptyState?.textContent).toContain(
        'Run Setup to analyze your project, review skills, and prepare project guidance.',
      );

      const regenerateBtn = element.querySelector<HTMLButtonElement>(
        '[data-testid="system-prompt-regenerate-button"]',
      );
      const downloadBtn = element.querySelector<HTMLButtonElement>(
        '[data-testid="system-prompt-download-button"]',
      );
      expect(isDisabledControl(regenerateBtn)).toBe(true);
      expect(isDisabledControl(downloadBtn)).toBe(true);
    });
  });

  describe('prompt content preview (A17)', () => {
    it('toggles preview and displays content through markdown block', async () => {
      await render();

      const toggleBtn = element.querySelector<HTMLButtonElement>(
        '[data-testid="system-prompt-preview-toggle"]',
      );
      expect(toggleBtn).not.toBeNull();
      expect(toggleBtn?.textContent).toContain('View Generated Prompt');

      // Click to expand preview
      toggleBtn?.click();
      fixture.detectChanges();
      await fixture.whenStable();
      fixture.detectChanges();

      expect(call).toHaveBeenCalledWith('enhancedPrompts:getPromptContent', {
        workspacePath: '.',
      });
      expect(toggleBtn?.textContent).toContain('Hide Generated Prompt');

      const markdownBlock = element.querySelector(
        '[data-testid="system-prompt-markdown-preview"]',
      );
      expect(markdownBlock).not.toBeNull();
      expect(markdownBlock?.textContent).toContain('Project Instructions');

      // Click to collapse preview
      toggleBtn?.click();
      fixture.detectChanges();
      expect(
        element.querySelector('[data-testid="system-prompt-markdown-preview"]'),
      ).toBeNull();
      expect(toggleBtn?.textContent).toContain('View Generated Prompt');
    });

    it('clears cached previews and discards pending reads across workspace switches', async () => {
      await render();
      const scope = TestBed.inject(WorkspaceScopeService);
      const preview = () =>
        element.querySelector('[data-testid="system-prompt-markdown-preview"]');
      const toggle = () =>
        element.querySelector<HTMLButtonElement>(
          '[data-testid="system-prompt-preview-toggle"]',
        );
      const refresh = async () => {
        fixture.detectChanges();
        await fixture.whenStable();
        fixture.detectChanges();
      };
      const switchTo = async (path: string) => {
        scope.switchTo(path);
        await refresh();
      };
      const staleContent = rpcSuccess({ content: 'Workspace B prompt' });
      let finishRead: (result: typeof staleContent) => void = () => undefined;
      const pendingRead = new Promise<typeof staleContent>((resolve) => {
        finishRead = resolve;
      });
      call.mockImplementation(
        async (method: string, params: { workspacePath: string }) => {
          if (method === 'enhancedPrompts:getStatus')
            return rpcSuccess(defaultStatus);
          if (params.workspacePath === '/ws/b') return pendingRead;
          return rpcSuccess({ content: `Prompt for ${params.workspacePath}` });
        },
      );

      await switchTo('/ws/a');
      toggle()?.click();
      await refresh();
      expect(preview()?.textContent).toContain('Prompt for /ws/a');

      await switchTo('/ws/b');
      expect(preview()).toBeNull();
      expect(toggle()?.textContent).toContain('View Generated Prompt');
      toggle()?.click();
      expect(call).toHaveBeenCalledWith('enhancedPrompts:getPromptContent', {
        workspacePath: '/ws/b',
      });

      await switchTo('/ws/c');
      finishRead(staleContent);
      await refresh();
      expect(preview()).toBeNull();
      expect(toggle()?.textContent).toContain('View Generated Prompt');
      toggle()?.click();
      await refresh();
      expect(preview()?.textContent).toContain('Prompt for /ws/c');

      scope.switchTo('/ws/d');
      await switchTo('/ws/c');
      expect(preview()).toBeNull();
      expect(toggle()?.textContent).toContain('View Generated Prompt');
    });

    it('shows fixed error alert when preview loading fails (F1)', async () => {
      await render();

      call.mockImplementation(async (method: string) => {
        if (method === 'enhancedPrompts:getStatus')
          return rpcSuccess(defaultStatus);
        if (method === 'enhancedPrompts:getPromptContent') {
          return rpcError('Disk error reading prompt file');
        }
        return rpcSuccess(undefined);
      });

      const toggleBtn = element.querySelector<HTMLButtonElement>(
        '[data-testid="system-prompt-preview-toggle"]',
      );
      toggleBtn?.click();
      fixture.detectChanges();
      await fixture.whenStable();
      fixture.detectChanges();

      const error = element.querySelector(
        '[data-testid="system-prompt-drawer-error"]',
      );
      expect(error).not.toBeNull();
      expect(error?.textContent).toContain(
        'Could not load the prompt preview.',
      );
      expect(error?.textContent).not.toContain('Disk error');
    });
  });

  describe('regenerate flow (A15, S-confirm)', () => {
    it('requires confirmation before triggering regenerate RPC', async () => {
      await render();

      const regenerateBtn = element.querySelector<HTMLButtonElement>(
        '[data-testid="system-prompt-regenerate-button"]',
      );
      regenerateBtn?.click();
      fixture.detectChanges();

      // Inline confirm block opens, RPC not yet called
      const confirmBlock = element.querySelector(
        '[data-testid="regenerate-confirm"]',
      );
      expect(confirmBlock).not.toBeNull();
      expect(call).not.toHaveBeenCalledWith(
        'enhancedPrompts:regenerate',
        expect.anything(),
        expect.anything(),
      );

      // Cancel button dismisses confirm block
      const cancelBtn = element.querySelector<HTMLButtonElement>(
        '[data-testid="regenerate-cancel-button"]',
      );
      cancelBtn?.click();
      fixture.detectChanges();
      expect(
        element.querySelector('[data-testid="regenerate-confirm"]'),
      ).toBeNull();
    });

    it('re-reads status and shows a fixed error when generation fails', async () => {
      await render();

      call.mockImplementation(async (method: string) => {
        if (method === 'enhancedPrompts:getStatus')
          return rpcSuccess(defaultStatus);
        if (method === 'enhancedPrompts:regenerate') {
          return rpcSuccess({
            success: false,
            error: 'Generation failed: no workspace.',
          });
        }
        return rpcSuccess(undefined);
      });

      // Open confirm
      element
        .querySelector<HTMLButtonElement>(
          '[data-testid="system-prompt-regenerate-button"]',
        )
        ?.click();
      fixture.detectChanges();

      // Confirm
      call.mockClear();
      element
        .querySelector<HTMLButtonElement>(
          '[data-testid="regenerate-confirm-button"]',
        )
        ?.click();
      fixture.detectChanges();
      await new Promise<void>((resolve) => setTimeout(resolve, 0));
      await fixture.whenStable();
      fixture.detectChanges();

      expect(call).toHaveBeenCalledWith(
        'enhancedPrompts:regenerate',
        { workspacePath: '.', force: true },
        { timeout: 120000 },
      );
      expect(call).toHaveBeenCalledWith('enhancedPrompts:getStatus', {
        workspacePath: '.',
      });
      expect(host.changedCalled).toBe(false);

      expect(announce).toHaveBeenCalledWith(
        'Could not regenerate the system prompt.',
        'alert',
      );
      expect(
        element.querySelector('[data-testid="system-prompt-drawer-error"]'),
      ).toBeNull();
    });

    it('re-reads status and emits changed on successful regeneration', async () => {
      await render();

      call.mockImplementation(async (method: string) => {
        if (method === 'enhancedPrompts:getStatus')
          return rpcSuccess({
            ...defaultStatus,
            generatedAt: '2026-10-02T09:00:00.000Z',
          });
        if (method === 'enhancedPrompts:regenerate')
          return rpcSuccess({
            success: true,
            enabled: true,
            hasGeneratedPrompt: true,
          });
        return rpcSuccess(undefined);
      });

      // Open confirm and click confirm
      element
        .querySelector<HTMLButtonElement>(
          '[data-testid="system-prompt-regenerate-button"]',
        )
        ?.click();
      fixture.detectChanges();

      call.mockClear();
      element
        .querySelector<HTMLButtonElement>(
          '[data-testid="regenerate-confirm-button"]',
        )
        ?.click();
      fixture.detectChanges();
      // Regeneration also awaits a status refresh before emitting changed.
      await new Promise<void>((resolve) => setTimeout(resolve, 0));
      await fixture.whenStable();
      fixture.detectChanges();

      expect(call).toHaveBeenCalledWith(
        'enhancedPrompts:regenerate',
        { workspacePath: '.', force: true },
        { timeout: 120000 },
      );
      expect(call).toHaveBeenCalledWith('enhancedPrompts:getStatus', {
        workspacePath: '.',
      });
      expect(host.changedCalled).toBe(true);
      expect(
        element.querySelector('[data-testid="system-prompt-drawer-error"]'),
      ).toBeNull();
    });
  });

  describe('download flow (A16, D15 fix, F2)', () => {
    it('surfaces no alert when user cancels the save dialog (F2)', async () => {
      await render();

      call.mockImplementation(async (method: string) => {
        if (method === 'enhancedPrompts:getStatus')
          return rpcSuccess(defaultStatus);
        if (method === 'enhancedPrompts:download') {
          return rpcSuccess({
            success: false,
            error: 'Save cancelled by user',
          });
        }
        return rpcSuccess(undefined);
      });

      const downloadBtn = element.querySelector<HTMLButtonElement>(
        '[data-testid="system-prompt-download-button"]',
      );
      downloadBtn?.click();
      fixture.detectChanges();
      await fixture.whenStable();
      fixture.detectChanges();

      expect(
        element.querySelector('[data-testid="system-prompt-drawer-error"]'),
      ).toBeNull();
      expect(announce).not.toHaveBeenCalled();
    });

    it('surfaces alert with fixed error when download returns {success:false} (D15, F1)', async () => {
      await render();

      call.mockImplementation(async (method: string) => {
        if (method === 'enhancedPrompts:getStatus')
          return rpcSuccess(defaultStatus);
        if (method === 'enhancedPrompts:download') {
          return rpcSuccess({
            success: false,
            error: 'EACCES: permission denied',
          });
        }
        return rpcSuccess(undefined);
      });

      const downloadBtn = element.querySelector<HTMLButtonElement>(
        '[data-testid="system-prompt-download-button"]',
      );
      downloadBtn?.click();
      fixture.detectChanges();
      await fixture.whenStable();
      fixture.detectChanges();

      expect(announce).toHaveBeenCalledWith(
        'Could not download the system prompt.',
        'alert',
      );
      expect(announce).toHaveBeenCalledTimes(1);
      expect(
        element.querySelector('[data-testid="system-prompt-drawer-error"]'),
      ).toBeNull();
    });

    it('surfaces alert with fixed error when download RPC fails (F1)', async () => {
      await render();

      call.mockImplementation(async (method: string) => {
        if (method === 'enhancedPrompts:getStatus')
          return rpcSuccess(defaultStatus);
        if (method === 'enhancedPrompts:download') {
          return rpcError('Permission denied');
        }
        return rpcSuccess(undefined);
      });

      element
        .querySelector<HTMLButtonElement>(
          '[data-testid="system-prompt-download-button"]',
        )
        ?.click();
      fixture.detectChanges();
      await fixture.whenStable();
      fixture.detectChanges();

      expect(announce).toHaveBeenCalledWith(
        'Could not download the system prompt.',
        'alert',
      );
      expect(announce).toHaveBeenCalledTimes(1);
      expect(
        element.querySelector('[data-testid="system-prompt-drawer-error"]'),
      ).toBeNull();
    });

    it('succeeds cleanly when download returns {success:true}', async () => {
      await render();

      element
        .querySelector<HTMLButtonElement>(
          '[data-testid="system-prompt-download-button"]',
        )
        ?.click();
      fixture.detectChanges();
      await fixture.whenStable();
      fixture.detectChanges();

      expect(call).toHaveBeenCalledWith('enhancedPrompts:download', {
        workspacePath: '.',
      });
      expect(
        element.querySelector('[data-testid="system-prompt-drawer-error"]'),
      ).toBeNull();
      expect(announce).not.toHaveBeenCalledWith(expect.anything(), 'alert');
    });

    it('sends the active workspace root, not ".", when the host tracks one', async () => {
      await render();
      TestBed.inject(WorkspaceScopeService).switchTo('/ws/project-a');

      element
        .querySelector<HTMLButtonElement>(
          '[data-testid="system-prompt-download-button"]',
        )
        ?.click();
      fixture.detectChanges();
      await fixture.whenStable();

      expect(call).toHaveBeenCalledWith('enhancedPrompts:download', {
        workspacePath: '/ws/project-a',
      });
    });
  });

  describe('drawer close', () => {
    it('emits closed when Close button is clicked', async () => {
      await render();

      const closeBtn = element.querySelector<HTMLButtonElement>(
        '[data-testid="system-prompt-drawer-close"]',
      );
      closeBtn?.click();
      fixture.detectChanges();

      expect(host.closedCalled).toBe(true);
    });
  });

  describe('footer action icons (V1)', () => {
    it('uses RotateCw for Regenerate and Download icon for Download', async () => {
      await render();

      const drawer = fixture.debugElement.children[0]
        ?.componentInstance as SystemPromptDrawerComponent;
      expect(drawer.RotateCwIcon).toBe(RotateCw);
      expect(drawer.DownloadIcon).toBe(Download);

      const regenerateBtn = element.querySelector<HTMLButtonElement>(
        '[data-testid="system-prompt-regenerate-button"]',
      );
      const downloadBtn = element.querySelector<HTMLButtonElement>(
        '[data-testid="system-prompt-download-button"]',
      );
      expect(regenerateBtn?.querySelector('lucide-angular')).not.toBeNull();
      expect(downloadBtn?.querySelector('lucide-angular')).not.toBeNull();
    });
  });

  describe('Gate V 50 fixes', () => {
    const drawer = (): SystemPromptDrawerComponent =>
      fixture.debugElement.children[0]
        ?.componentInstance as SystemPromptDrawerComponent;
    const by = (testId: string): HTMLElement | null =>
      element.querySelector(`[data-testid="${testId}"]`);

    async function settle(): Promise<void> {
      fixture.detectChanges();
      // Let RPC continuations complete before waiting for their signal updates.
      await new Promise<void>((resolve) => setTimeout(resolve, 0));
      await fixture.whenStable();
      fixture.detectChanges();
    }

    it('reads the status once when the drawer is created open (Minor 13)', async () => {
      await render();
      expect(
        call.mock.calls.filter(
          ([method]) => method === 'enhancedPrompts:getStatus',
        ),
      ).toHaveLength(1);
    });

    it('a host-reported status error is a load failure with Retry, never the wizard empty state (Moderate 9)', async () => {
      await render({
        enabled: false,
        hasGeneratedPrompt: false,
        error: 'host detail: EPERM',
      } as EnhancedPromptsGetStatusResponse);

      expect(by('system-prompt-drawer-error')?.textContent).toContain(
        'Could not load the system prompt status.',
      );
      expect(by('system-prompt-drawer-error')?.textContent).not.toContain(
        'EPERM',
      );
      expect(by('system-prompt-empty-state')).toBeNull();

      const workspacePath = '/ws/retry';
      TestBed.inject(WorkspaceScopeService).switchTo(workspacePath);
      await settle();
      expect(host.observedWorkspaces).toEqual([]);

      call.mockImplementation(async () => rpcSuccess(defaultStatus));
      by('system-prompt-status-retry')?.click();
      await settle();

      expect(by('system-prompt-drawer-error')).toBeNull();
      expect(by('system-prompt-generated-at')).not.toBeNull();
      expect(host.observedWorkspaces).toEqual([workspacePath]);
    });

    it('a failed transport read also hides the empty state', async () => {
      await render(defaultStatus, 'timeout');
      expect(by('system-prompt-empty-state')).toBeNull();
      expect(by('system-prompt-status-retry')).not.toBeNull();
    });

    it('omits an unparseable timestamp instead of showing "Invalid Date" (Minor 13)', async () => {
      await render({ ...defaultStatus, generatedAt: 'not-a-date' });
      expect(by('system-prompt-generated-at')).toBeNull();
      expect(element.textContent).not.toContain('Invalid Date');
    });

    it('announces "Saved" only after the host reports a successful download (Minor 15)', async () => {
      await render();
      by('system-prompt-download-button')?.click();
      await settle();
      expect(announce).toHaveBeenCalledWith(
        'Saved to the chosen file.',
        'status',
      );
      expect(by('system-prompt-download-saved')).toBeNull();
    });

    describe('regenerate confirm focus and Esc (Moderate 7)', () => {
      it('takes focus on Cancel; Esc closes only the confirm and returns focus to Regenerate', async () => {
        await render();
        document.body.appendChild(element);
        try {
          by('system-prompt-regenerate-button')?.click();
          fixture.detectChanges();
          expect(document.activeElement).toBe(by('regenerate-cancel-button'));

          document.activeElement?.dispatchEvent(
            new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }),
          );
          await settle();

          expect(by('regenerate-confirm')).toBeNull();
          expect(host.closedCalled).toBe(false);
          expect(document.activeElement).toBe(
            by('system-prompt-regenerate-button'),
          );
        } finally {
          element.remove();
        }
      });
    });

    describe('host regeneration status', () => {
      const startedAt = '2026-10-02T08:00:00.000Z';
      const running: EnhancedPromptsGetStatusResponse = {
        ...defaultStatus,
        regenerationStartedAt: startedAt,
      };
      const newer: EnhancedPromptsGetStatusResponse = {
        ...defaultStatus,
        generatedAt: '2026-10-02T09:00:00.000Z',
        regenerationStartedAt: null,
      };

      beforeEach(() =>
        jest.useFakeTimers({ now: Date.parse(startedAt) + 2_000 }),
      );
      afterEach(() => jest.useRealTimers());

      async function flush(): Promise<void> {
        fixture.detectChanges();
        await fixture.whenStable();
        fixture.detectChanges();
      }

      it('blocks Regenerate on a fresh mount and shows host elapsed time', async () => {
        await render(running);
        expect(by('regenerate-may-be-running')?.textContent).toContain(
          '2 s elapsed',
        );
        expect(
          isDisabledControl(
            by('system-prompt-regenerate-button') as HTMLButtonElement,
          ),
        ).toBe(true);
        call.mockClear();
        drawer().requestRegenerate();
        await drawer().confirmRegenerate();
        expect(call).not.toHaveBeenCalled();
      });

      it('reconciles a cleared host flag and new generation on a coarse tick', async () => {
        await render(running);
        call.mockImplementation(async () => rpcSuccess(newer));
        call.mockClear();
        jest.advanceTimersByTime(30_000);
        await flush();
        expect(call).toHaveBeenCalledWith('enhancedPrompts:getStatus', {
          workspacePath: '.',
        });
        expect(by('regenerate-may-be-running')).toBeNull();
        expect(host.changedCalled).toBe(true);
      });

      it('keeps the status body mounted while a coarse reconciliation is pending', async () => {
        await render(running);
        const generatedAt = by('system-prompt-generated-at');
        expect(generatedAt).not.toBeNull();
        let releaseStatus = () => undefined;
        call.mockImplementation(
          () =>
            new Promise((resolve) => {
              releaseStatus = () => resolve(rpcSuccess(running));
            }),
        );

        jest.advanceTimersByTime(30_000);
        fixture.detectChanges();

        expect(call).toHaveBeenCalledWith('enhancedPrompts:getStatus', {
          workspacePath: '.',
        });
        expect(drawer().isLoading()).toBe(false);
        expect(by('system-prompt-generated-at')).toBe(generatedAt);
        expect(by('system-prompt-drawer-loading')).toBeNull();

        releaseStatus();
        await flush();
      });

      it('announces failure when the coarse refresh clears the flag without a new prompt', async () => {
        await render(running);
        call.mockImplementation(async () =>
          rpcSuccess({ ...defaultStatus, regenerationStartedAt: null }),
        );
        jest.advanceTimersByTime(30_000);
        await flush();
        expect(announce).toHaveBeenCalledWith(
          'Could not regenerate the system prompt.',
          'alert',
        );
        expect(by('regenerate-may-be-running')).toBeNull();
      });

      it('lets an older host without the field regenerate', async () => {
        await render(defaultStatus);
        expect(by('regenerate-may-be-running')).toBeNull();
        expect(
          isDisabledControl(
            by('system-prompt-regenerate-button') as HTMLButtonElement,
          ),
        ).toBe(false);
      });

      it('keeps the block after an RPC error when the host reports a run', async () => {
        await render();
        call.mockImplementation(async (method: string) =>
          method === 'enhancedPrompts:regenerate'
            ? rpcError('timeout')
            : rpcSuccess(running),
        );
        drawer().requestRegenerate();
        await drawer().confirmRegenerate();
        await flush();
        expect(by('regenerate-may-be-running')).not.toBeNull();
        expect(announce).not.toHaveBeenCalled();
      });
    });
  });

  describe('remote client (B9c)', () => {
    const find = (id: string) =>
      element.querySelector<HTMLElement>(`[data-testid="${id}"]`);

    it('shows a notice instead of Download and keeps preview and Regenerate', async () => {
      jest
        .spyOn(VSCodeService.prototype, 'isAvailableRemotely')
        .mockImplementation((method) => method !== 'enhancedPrompts:download');
      await render();

      expect(find('system-prompt-download-button')).toBeNull();
      expect(find('system-prompt-desktop-only')?.textContent?.trim()).toBe(
        'Download this prompt in the desktop app.',
      );
      expect(isDisabledControl(find('system-prompt-regenerate-button'))).toBe(
        false,
      );
      expect(isDisabledControl(find('system-prompt-preview-toggle'))).toBe(
        false,
      );
      jest.restoreAllMocks();
    });

    it('the desktop keeps Download and shows no notice', async () => {
      await render();
      expect(isDisabledControl(find('system-prompt-download-button'))).toBe(
        false,
      );
      expect(element.querySelector('[data-desktop-only-notice]')).toBeNull();
    });
  });
});
