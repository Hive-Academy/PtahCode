import { DOCUMENT } from '@angular/common';
import { Component, inject, output } from '@angular/core';
import {
  DeferBlockBehavior,
  DeferBlockState,
  TestBed,
} from '@angular/core/testing';
import { By } from '@angular/platform-browser';
import { provideRouter, Router } from '@angular/router';
import {
  CliOrchestrationMatrixComponent,
  ProvidersModelsLoader,
  SettingsSaveFeedbackService,
  SettingsToastComponent,
} from '@ptah-extension/chat/settings-embed';
import {
  AppStateManager,
  ProvidersSettingsStateService,
} from '@ptah-extension/core';
import { PROVIDER_MODELS_LOADER } from '@ptah-extension/ui';
import { ReadyCliToolsComponent } from './ready-cli-tools.component';
import { READY_SETTINGS_PROVIDERS } from './ready-settings-step.page';

@Component({
  selector: 'ptah-cli-orchestration-matrix',
  standalone: true,
  template: `<button type="button" (click)="codexSettingsRequested.emit('cli-tools')">
    Codex settings
  </button>`,
})
class MatrixStub {
  public readonly codexSettingsRequested = output<string>();
  public readonly feedback = inject(SettingsSaveFeedbackService);
  public readonly loader = inject(PROVIDER_MODELS_LOADER);
}

@Component({ selector: 'ptah-settings-toast', standalone: true, template: '' })
class ToastStub {
  public readonly feedback = inject(SettingsSaveFeedbackService);
}

describe('ReadyCliToolsComponent', () => {
  const open = jest.fn().mockResolvedValue(undefined);
  const requestSettingsTab = jest.fn();
  const cancelSettingsTabRequest = jest.fn();
  const reload = jest.fn();

  async function render() {
    TestBed.configureTestingModule({
      imports: [ReadyCliToolsComponent],
      deferBlockBehavior: DeferBlockBehavior.Manual,
      providers: [
        ...READY_SETTINGS_PROVIDERS,
        provideRouter([]),
        { provide: ProvidersSettingsStateService, useValue: { open } },
        {
          provide: AppStateManager,
          useValue: { requestSettingsTab, cancelSettingsTabRequest },
        },
      ],
    });
    TestBed.overrideComponent(ReadyCliToolsComponent, {
      remove: {
        imports: [CliOrchestrationMatrixComponent, SettingsToastComponent],
      },
      add: { imports: [MatrixStub, ToastStub] },
    });
    const fixture = TestBed.createComponent(ReadyCliToolsComponent);
    fixture.detectChanges();
    const [block] = await fixture.getDeferBlocks();
    return { fixture, block, el: fixture.nativeElement as HTMLElement };
  }

  afterEach(() => {
    TestBed.resetTestingModule();
    jest.restoreAllMocks();
    jest.clearAllMocks();
  });

  it('defers only the matrix, opens state once, and shares page providers with the toast', async () => {
    const { fixture, block, el } = await render();
    const status = el.querySelector('[role="status"]');
    expect(status?.textContent?.trim()).toBe('Loading CLI tools');
    expect(status?.hasAttribute('aria-busy')).toBe(false);
    expect(el.querySelector('ptah-cli-orchestration-matrix')).toBeNull();
    await block.render(DeferBlockState.Complete);
    fixture.detectChanges();
    const matrix = fixture.debugElement.query(By.directive(MatrixStub))
      .componentInstance as MatrixStub;
    const toast = fixture.debugElement.query(By.directive(ToastStub))
      .componentInstance as ToastStub;
    expect(matrix.feedback).toBeInstanceOf(SettingsSaveFeedbackService);
    expect(matrix.feedback).toBe(toast.feedback);
    expect(matrix.loader).toBeInstanceOf(ProvidersModelsLoader);
    expect(open).toHaveBeenCalledTimes(1);
    expect(
      el.querySelector('ptah-providers-settings, [role="tablist"], h1'),
    ).toBeNull();
    el.focus();
    expect(document.activeElement).toBe(el);
    expect(el.dataset['focusKey']).toBe('cli-tools');
  });

  it('keeps the native Reload action available after a deferred load failure', async () => {
    const { fixture, block, el } = await render();
    TestBed.runInInjectionContext(() => {
      const doc = TestBed.inject(DOCUMENT);
      const view = new Proxy(window, {
        get(target, key, receiver) {
          return key === 'location'
            ? { ...target.location, reload }
            : Reflect.get(target, key, receiver);
        },
      });
      jest.spyOn(doc, 'defaultView', 'get').mockReturnValue(view);
    });
    await block.render(DeferBlockState.Error);
    fixture.detectChanges();
    const alert = el.querySelector('[role="alert"]');
    expect(alert?.textContent).toContain('The CLI tools page could not load.');
    const button = alert?.querySelector('button') as HTMLButtonElement;
    expect(button.type).toBe('button');
    button.focus();
    expect(document.activeElement).toBe(button);
    button.click();
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it('hands Codex to Settings with a return step and a focusable content key', async () => {
    const { fixture, block, el } = await render();
    const navigate = jest
      .spyOn(TestBed.inject(Router), 'navigate')
      .mockResolvedValue(true);
    await block.render(DeferBlockState.Complete);
    fixture.detectChanges();
    el.querySelector('button')?.click();
    await fixture.whenStable();
    expect(requestSettingsTab).toHaveBeenCalledWith(
      { tab: 'providers', drawer: 'codex-credentials' },
      { step: 'cli', focusKey: 'cli-tools' },
    );
    expect(navigate).toHaveBeenCalledWith(['/settings']);
    expect(cancelSettingsTabRequest).not.toHaveBeenCalled();
  });

  it.each(['cancelled', 'failed'])(
    'cancels its own Codex request when navigation is %s',
    async (result) => {
      const { fixture, block, el } = await render();
      const navigate = jest.spyOn(TestBed.inject(Router), 'navigate');
      if (result === 'failed')
        navigate.mockRejectedValue(new Error('synthetic navigation failure'));
      else navigate.mockResolvedValue(false);
      await block.render(DeferBlockState.Complete);
      fixture.detectChanges();
      el.querySelector('button')?.click();
      await fixture.whenStable();
      expect(cancelSettingsTabRequest).toHaveBeenCalledWith(
        requestSettingsTab.mock.calls[0][0],
      );
    },
  );
});
