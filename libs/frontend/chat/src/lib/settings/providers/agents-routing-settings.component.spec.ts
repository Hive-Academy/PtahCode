import { VSCodeService } from '@ptah-extension/core';
import {
  ChangeDetectionStrategy,
  Component,
  booleanAttribute,
  input,
  output,
  signal,
} from '@angular/core';
import {
  DeferBlockBehavior,
  DeferBlockState,
  TestBed,
  type ComponentFixture,
} from '@angular/core/testing';
import { By } from '@angular/platform-browser';
import {
  AppStateManager,
  ProvidersSettingsStateService,
  type ProvidersSettingsCommit,
  type ProvidersSettingsSection,
} from '@ptah-extension/core';
import { AgentsRoutingSettingsComponent } from './agents-routing-settings.component';
import { CliOrchestrationMatrixComponent } from '../ptah-ai/cli-orchestration-matrix.component';
import { ProviderConsumerAssignmentsComponent } from './provider-consumer-assignments.component';
import { EmbeddingProviderComponent } from '../embedding-provider.component';
import type { ProviderConsumerId } from './provider-consumer-rows';

@Component({
  selector: 'ptah-provider-consumer-assignments',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: '<p>Background roles</p>',
})
class ConsumerStub {
  readonly disabled = input(false);
  readonly initialEditingConsumerId = input<ProviderConsumerId | null>(null);
  readonly setupProviderRequested = output<string>();
  readonly deepLinkOpened = output<ProviderConsumerId>();
  readonly assignmentSaved = output<{
    id: ProviderConsumerId;
    provider: string;
    model: string;
  }>();
  readonly timeoutSaved = output<number>();
}

/** The deferred matrix: only its focus target, the table the `cli-agents` deep link lands on (Batch 34). */
@Component({
  selector: 'ptah-cli-orchestration-matrix',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  template:
    '<section data-testid="settings-cli-matrix"><table data-testid="cli-matrix" tabindex="-1" aria-label="CLI matrix"><tbody><tr><td>Codex</td></tr></tbody></table><ng-content select="[read-states]" /></section>',
})
class CliMatrixStub {
  readonly codexSettingsRequested = output<void>();
  readonly hostReadStates = input(false, { transform: booleanAttribute });
}

const ready = <T>(data: T): ProvidersSettingsSection<T> => ({
  status: 'ready',
  data,
  error: null,
});
const idle: ProvidersSettingsCommit = {
  status: 'idle',
  saved: [],
  unsaved: [],
  unconfirmed: [],
  refreshFailed: false,
  message: null,
};

/** The component's own reads (its children are stubs). */
class StateStub {
  readonly commit = signal<ProvidersSettingsCommit>(idle);
  readonly cliAgents = signal<ProvidersSettingsSection<unknown[]>>(ready([]));
  readonly cliModels = signal<
    ProvidersSettingsSection<Record<string, unknown>>
  >(ready({}));
  readonly orchestration = signal<
    ProvidersSettingsSection<Record<string, string>>
  >(ready({}));
  readonly open = jest.fn(async () => undefined);
  readonly refresh = jest.fn(async () => undefined);
  readonly refreshEnhancement = jest.fn(async () => undefined);
  readonly refreshCliAgents = jest.fn(async () => undefined);
  readonly refreshCliModels = jest.fn(async () => undefined);
  readonly refreshOrchestration = jest.fn(async () => undefined);
}

function button(element: HTMLElement, label: string): HTMLButtonElement {
  const result = Array.from(element.querySelectorAll('button')).find(
    (node) => node.textContent?.trim() === label,
  );
  if (!result) throw new Error(`Missing button: ${label}`);
  return result;
}

@Component({
  selector: 'ptah-embedding-provider',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: '<p>Embedding model</p>',
})
class EmbeddingModelStub {}

describe('AgentsRoutingSettingsComponent', () => {
  let fixture: ComponentFixture<AgentsRoutingSettingsComponent>;
  let element: HTMLElement;
  let state: StateStub;
  let appState: { requestSettingsTab: jest.Mock };

  beforeEach(async () => {
    state = new StateStub();
    appState = { requestSettingsTab: jest.fn() };
    await TestBed.configureTestingModule({
      imports: [AgentsRoutingSettingsComponent],
      providers: [
        { provide: ProvidersSettingsStateService, useValue: state },
        { provide: AppStateManager, useValue: appState },
      ],
    })
      .overrideComponent(AgentsRoutingSettingsComponent, {
        remove: {
          imports: [
            ProviderConsumerAssignmentsComponent,
            CliOrchestrationMatrixComponent,
            EmbeddingProviderComponent,
          ],
        },
        add: {
          imports: [ConsumerStub, CliMatrixStub, EmbeddingModelStub],
        },
      })
      .compileComponents();
    fixture = TestBed.createComponent(AgentsRoutingSettingsComponent);
    element = fixture.nativeElement as HTMLElement;
  });
  afterEach(() => {
    fixture.destroy();
    TestBed.resetTestingModule();
  });

  async function render() {
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
  }
  const consumer = () =>
    fixture.debugElement
      .query(By.directive(ConsumerStub))
      .injector.get(ConsumerStub);
  const rolesDetails = () =>
    element.querySelector<HTMLElement>(
      '[data-testid="background-roles-details"]',
    );
  const matrixTable = () =>
    element.querySelector<HTMLElement>('[data-testid="cli-matrix"]');

  it('omits the blocked CLI-model read error and Retry on a remote client', () => {
    fixture.destroy();
    jest
      .spyOn(TestBed.inject(VSCodeService), 'isRemoteClient', 'get')
      .mockReturnValue(true);
    state.cliModels.set({ status: 'error', data: null, error: 'blocked' });
    fixture = TestBed.createComponent(AgentsRoutingSettingsComponent);
    fixture.detectChanges();
    expect((fixture.nativeElement as HTMLElement).textContent).not.toContain(
      'CLI instance models',
    );
    expect(state.refreshCliModels).not.toHaveBeenCalled();
    expect(state.open).not.toHaveBeenCalled();
  });

  it('does not open the shared state (the Providers page beside it does)', async () => {
    await render();
    expect(state.open).not.toHaveBeenCalled();
  });
  it('forwards the Codex settings request from the matrix', async () => {
    const received = jest.fn();
    fixture.componentInstance.codexSettingsRequested.subscribe(received);
    await render();
    fixture.debugElement
      .query(By.directive(CliMatrixStub))
      .injector.get(CliMatrixStub)
      .codexSettingsRequested.emit();
    expect(received).toHaveBeenCalledTimes(1);
  });

  // Batch 34: the old Ptah CLI instance manager is gone; the matrix (deferred) holds every instance capability.
  it('mounts the CLI matrix (which holds the policy toolbar) and the background roles, in that order, and no old CLI manager', async () => {
    await render();
    const order = [
      '[data-testid="cli-matrix"]',
      '[data-testid="background-roles-details"]',
    ].map((selector) => element.querySelector(selector));
    expect(element.querySelector('ptah-agent-orchestration-config')).toBeNull();
    expect(
      element.querySelector(
        '#providers-cli-heading, [data-focus="cli-agents"]',
      ),
    ).toBeNull();
    expect(order.every(Boolean)).toBe(true);
    for (let i = 1; i < order.length; i += 1) {
      expect(order[i - 1]?.compareDocumentPosition(order[i] as Node)).toBe(
        Node.DOCUMENT_POSITION_FOLLOWING,
      );
    }
  });

  it.each([
    {
      host: 'the desktop',
      electron: true,
      remote: false,
      refused: false,
      shown: true,
    },
    {
      host: 'an allowed paired device',
      electron: true,
      remote: true,
      refused: false,
      shown: true,
    },
    {
      host: 'a host-refused paired device',
      electron: true,
      remote: true,
      refused: true,
      shown: false,
    },
    {
      host: 'VS Code',
      electron: false,
      remote: false,
      refused: false,
      shown: false,
    },
  ])(
    'shows the embedding model in Background models on $host: $shown',
    async ({ electron, remote, refused, shown }) => {
      fixture.destroy();
      const vscode = TestBed.inject(VSCodeService);
      jest.spyOn(vscode, 'isElectron', 'get').mockReturnValue(electron);
      jest.spyOn(vscode, 'isRemoteClient', 'get').mockReturnValue(remote);
      jest
        .spyOn(vscode, 'isAvailableRemotely')
        .mockImplementation(
          (method) => !refused || method !== 'embedder:configure',
        );
      fixture = TestBed.createComponent(AgentsRoutingSettingsComponent);
      element = fixture.nativeElement as HTMLElement;
      await render();
      for (const block of await fixture.getDeferBlocks())
        await block.render(DeferBlockState.Complete);
      const model = element.querySelector(
        '[data-testid="background-embedding-model"]',
      );
      expect(!!model?.querySelector('ptah-embedding-provider')).toBe(shown);
      if (shown)
        expect(
          element
            .querySelector('section[aria-label="Background models"]')
            ?.contains(model),
        ).toBe(true);
    },
  );

  it('keeps Background models visible to match the Settings prototype', async () => {
    await render();
    const details = rolesDetails();
    expect(details?.parentElement?.getAttribute('data-glass-surface')).toBe(
      'content',
    );
    expect(details?.tagName).toBe('DIV');
    expect(details?.closest('details')).toBeNull();
    expect(
      details?.querySelector('ptah-provider-consumer-assignments'),
    ).not.toBeNull();
    const summary = details?.querySelector('header');
    expect(summary?.getAttribute('data-testid')).toBe(
      'background-roles-summary',
    );
    expect(summary?.textContent).toContain('Background models');
    expect(summary?.textContent).toContain('6 roles');
    expect(
      summary
        ?.querySelector('[data-testid="background-roles-list"]')
        ?.textContent?.replace(/\s+/g, ' ')
        .trim(),
    ).toBe(
      'Setup, Memory curator, enhancement, Intern, Voice refiner, decision',
    );
    const list = Array.from(summary?.querySelectorAll('span') ?? []).find(
      (span) => span.textContent?.includes('enhancement'),
    );
    // Secondary helper text must use the theme's contrast-tested muted-content token.
    expect(list?.className).toContain('text-base-content-muted');
  });

  it('has no collapsible disclosure hiding the role controls', async () => {
    await render();
    expect(rolesDetails()?.querySelector('summary')).toBeNull();
    expect(
      rolesDetails()?.querySelector('ptah-provider-consumer-assignments'),
    ).not.toBeNull();
  });

  it.each(['setup', 'memory-curator', 'enhancement'] as const)(
    'opens the roles for the %s deep link, forwards the role and focuses the background section',
    async (target) => {
      fixture.componentRef.setInput('focusTarget', target);
      await render();
      expect(rolesDetails()?.closest('details')).toBeNull();
      expect(consumer().initialEditingConsumerId()).toBe(target);
      expect(document.activeElement).toBe(
        element.querySelector('[data-focus="background-models"]'),
      );
    },
  );

  it('opens the roles and focuses the section without preselecting a role for background-models', async () => {
    fixture.componentRef.setInput('focusTarget', 'background-models');
    await render();
    expect(rolesDetails()?.closest('details')).toBeNull();
    expect(consumer().initialEditingConsumerId()).toBeNull();
    expect(document.activeElement).toBe(
      element.querySelector('[data-focus="background-models"]'),
    );
  });

  it('focuses the CLI matrix table for cli-agents and keeps the background roles visible', async () => {
    fixture.componentRef.setInput('focusTarget', 'cli-agents');
    await render();
    expect(matrixTable()).not.toBeNull();
    expect(document.activeElement).toBe(matrixTable());
    expect(rolesDetails()?.closest('details')).toBeNull();
  });

  describe('deep-link consumption (Gate V 36, M-1)', () => {
    let consumed: jest.Mock;
    beforeEach(() => {
      consumed = jest.fn();
      fixture.componentInstance.focusTargetConsumed.subscribe(consumed);
    });

    it('consumes a role link only once the roles are focused and the role popover has opened', async () => {
      fixture.componentRef.setInput('focusTarget', 'enhancement');
      await render();
      expect(consumed).not.toHaveBeenCalled();
      consumer().deepLinkOpened.emit('enhancement');
      expect(consumed).toHaveBeenCalledTimes(1);
    });

    it('consumes when the popover opened first (rows loaded before the section focus ran)', async () => {
      await render();
      fixture.componentRef.setInput('focusTarget', 'memory-curator');
      consumer().deepLinkOpened.emit('memory-curator');
      expect(consumed).not.toHaveBeenCalled();
      await render();
      expect(consumed).toHaveBeenCalledTimes(1);
    });

    it.each(['cli-agents', 'background-models'] as const)(
      'consumes the %s link once its section is focused',
      async (target) => {
        fixture.componentRef.setInput('focusTarget', target);
        await render();
        expect(consumed).toHaveBeenCalledTimes(1);
      },
    );

    it('applies the same role again after the target was consumed and cleared: roles stay visible and take focus', async () => {
      fixture.componentRef.setInput('focusTarget', 'enhancement');
      await render();
      consumer().deepLinkOpened.emit('enhancement');
      fixture.componentRef.setInput('focusTarget', null);
      await render();
      expect(consumer().initialEditingConsumerId()).toBeNull();
      fixture.componentRef.setInput('focusTarget', 'enhancement');
      await render();
      expect(rolesDetails()?.closest('details')).toBeNull();
      expect(consumer().initialEditingConsumerId()).toBe('enhancement');
      expect(document.activeElement).toBe(
        element.querySelector('[data-focus="background-models"]'),
      );
      consumer().deepLinkOpened.emit('enhancement');
      expect(consumed).toHaveBeenCalledTimes(2);
    });
  });

  it('V36-2: the roles summary list is 12 px helper text', async () => {
    await render();
    const list = element.querySelector('[data-testid="background-roles-list"]');
    expect(list?.className).toContain('text-xs');
    expect(list?.className).not.toMatch(/text-\[1[01]px\]/);
  });

  it('re-focuses a target requested again after being cleared', async () => {
    fixture.componentRef.setInput('focusTarget', 'cli-agents');
    await render();
    (document.activeElement as HTMLElement).blur();
    fixture.componentRef.setInput('focusTarget', null);
    await render();
    fixture.componentRef.setInput('focusTarget', 'cli-agents');
    await render();
    expect(document.activeElement).toBe(matrixTable());
  });

  // Batch 35 (plan :772-774): the existing deep-link path opens the setup wizard on Providers.
  it("routes a role's provider setup to the Providers wizard for that provider, and refreshes after saves", async () => {
    await render();
    consumer().setupProviderRequested.emit('z-ai');
    consumer().assignmentSaved.emit({
      id: 'enhancement',
      provider: 'z-ai',
      model: 'kimi',
    });
    consumer().timeoutSaved.emit(30);
    expect(appState.requestSettingsTab).toHaveBeenCalledWith({
      tab: 'providers',
      providerId: 'z-ai',
    });
    expect(state.refresh).toHaveBeenCalledTimes(1);
    expect(state.refreshEnhancement).toHaveBeenCalledTimes(1);
  });

  it('disables the assignments while a save is in flight', async () => {
    state.commit.set({ ...idle, status: 'saving' });
    await render();
    expect(consumer().disabled()).toBe(true);
  });

  it('retries only the failed CLI read', async () => {
    state.cliModels.set({
      status: 'error',
      data: {},
      error: 'Could not load this section. Retry.',
    });
    await render();
    button(element, 'Retry CLI instance models').click();
    await render();
    expect(state.refreshCliModels).toHaveBeenCalledTimes(1);
    expect(state.refreshCliAgents).not.toHaveBeenCalled();
  });

  // TASK_2026_2256: the read states show inside the matrix card, and the matrix does not repeat its own loading line.
  it('shows the loading and error states of the CLI reads inside the matrix card', async () => {
    state.cliAgents.set({ status: 'loading', data: [], error: null });
    state.orchestration.set({
      status: 'error',
      data: {},
      error: 'Could not load this section. Retry.',
    });
    await render();
    const card = element.querySelector<HTMLElement>(
      '[data-testid="settings-cli-matrix"]',
    );
    const loading = element.querySelector<HTMLElement>(
      '[data-read-loading="cli"]',
    );
    const failed = element.querySelector<HTMLElement>(
      '[data-read-error="orchestration"]',
    );
    expect(card?.contains(loading)).toBe(true);
    expect(card?.contains(failed)).toBe(true);
    expect(loading?.getAttribute('role')).toBe('status');
    expect(loading?.textContent).toContain('Loading CLI agents…');
    expect(failed?.querySelector('[role="alert"]')).not.toBeNull();
    expect(failed?.textContent).toContain(
      'delegated CLI models could not be loaded. Your saved settings have',
    );
    expect(
      fixture.debugElement
        .query(By.directive(CliMatrixStub))
        .injector.get(CliMatrixStub)
        .hostReadStates(),
    ).toBe(true);
    button(element, 'Retry delegated CLI models').click();
    expect(state.refreshOrchestration).toHaveBeenCalledTimes(1);
  });

  it('shows no read state once every CLI read is ready', async () => {
    await render();
    expect(
      element.querySelector('[data-read-loading], [data-read-error]'),
    ).toBeNull();
  });
});

describe('AgentsRoutingSettingsComponent matrix chunk', () => {
  afterEach(() => TestBed.resetTestingModule());

  it('keeps the matrix in its own deferred chunk behind a same-footprint, aria-busy placeholder', async () => {
    const state = new StateStub();
    state.cliAgents.set({ status: 'loading', data: [], error: null });
    TestBed.configureTestingModule({
      imports: [AgentsRoutingSettingsComponent],
      providers: [
        { provide: ProvidersSettingsStateService, useValue: state },
        {
          provide: AppStateManager,
          useValue: { requestSettingsTab: jest.fn() },
        },
      ],
      deferBlockBehavior: DeferBlockBehavior.Manual,
    }).overrideComponent(AgentsRoutingSettingsComponent, {
      remove: {
        imports: [
          ProviderConsumerAssignmentsComponent,
          CliOrchestrationMatrixComponent,
        ],
      },
      add: { imports: [ConsumerStub, CliMatrixStub] },
    });
    const fixture = TestBed.createComponent(AgentsRoutingSettingsComponent);
    fixture.detectChanges();
    const element = fixture.nativeElement as HTMLElement;
    const placeholder = element.querySelector(
      '[data-testid="cli-matrix-placeholder"]',
    );
    expect(placeholder?.hasAttribute('aria-busy')).toBe(false);
    expect(
      placeholder
        ?.querySelector('[data-testid="cli-matrix-placeholder-busy"]')
        ?.getAttribute('aria-busy'),
    ).toBe('true');
    expect(element.querySelector('[data-testid="cli-matrix"]')).toBeNull();
    // The read states also show in the placeholder, so the page never shows them below an empty slot.
    const placeholderRead = placeholder?.querySelector(
      '[data-read-loading="cli"]',
    );
    expect(placeholderRead).not.toBeNull();
    // A live region under a busy ancestor can stay unannounced.
    expect(placeholderRead?.closest('[aria-busy="true"]')).toBeNull();
    const [block] = await fixture.getDeferBlocks();
    await block.render(DeferBlockState.Complete);
    expect(element.querySelector('[data-testid="cli-matrix"]')).not.toBeNull();
    const card = element.querySelector('[data-testid="settings-cli-matrix"]');
    expect(element.querySelectorAll('[data-read-loading="cli"]')).toHaveLength(
      1,
    );
    expect(card?.querySelector('[data-read-loading="cli"]')).not.toBeNull();
    fixture.destroy();
  });
});
