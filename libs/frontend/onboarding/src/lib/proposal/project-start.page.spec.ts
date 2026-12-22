import { signal, type WritableSignal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { Router } from '@angular/router';
import {
  ComposerAttachmentsService,
  FilePickerService,
} from '@ptah-extension/chat';
import {
  AppStateManager,
  ClaudeRpcService,
  ModelStateService,
  RpcResult,
} from '@ptah-extension/core';
import type {
  HarnessExtractFactsResult,
  NewProjectIntake,
  SdkModelInfo,
} from '@ptah-extension/shared';
import {
  HarnessChatLauncherService,
  type HarnessChatLaunchOptions,
  type LauncherAttachmentSnapshot,
} from '../launcher/harness-chat-launcher.service';
import { OnboardingWorkspaceStore } from '../shell/onboarding-workspace.store';
import { ProjectStartPage } from './project-start.page';
import { START_EXAMPLES } from './project-start.model';

const EXTRACTED: HarnessExtractFactsResult = {
  success: true,
  facts: [
    {
      id: 'what',
      label: 'What it is',
      value: 'A paid community',
      source: 'text',
    },
    { id: 'platform', label: 'Platform', value: null, source: 'unknown' },
  ],
  groups: [{ id: 'creators', label: 'Creators', source: 'text' }],
};

const MODELS: SdkModelInfo[] = [
  {
    id: 'model-a',
    name: 'Model A',
    description: '',
    isSelected: true,
    providerModelId: null,
  },
  {
    id: 'model-b',
    name: 'Model B',
    description: '',
    isSelected: false,
    providerModelId: null,
  },
];

describe('ProjectStartPage', () => {
  let workspaceRoot: WritableSignal<string>;
  let checkFolderEmpty: jest.Mock<Promise<boolean>, [string?]>;
  let launchNewProject: jest.Mock<
    Promise<{ tabId: string }>,
    [NewProjectIntake, LauncherAttachmentSnapshot, HarnessChatLaunchOptions?]
  >;
  let rpcCall: jest.Mock;
  let navigate: jest.Mock<Promise<boolean>, [readonly string[]]>;
  let availableModels: WritableSignal<SdkModelInfo[]>;
  let currentModel: WritableSignal<string>;
  let isLoaded: WritableSignal<boolean>;
  let switchModel: jest.Mock<Promise<void>, [string]>;
  let refreshModels: jest.Mock<Promise<void>, []>;
  let openSettingsTab: jest.Mock;

  const rpcOk = (data: unknown) => new RpcResult(true, data);
  const rpcFail = (error: string) => new RpcResult(false, undefined, error);

  function setup() {
    const fixture = TestBed.createComponent(ProjectStartPage);
    fixture.detectChanges();
    const el: HTMLElement = fixture.nativeElement;
    const flush = async () => {
      await fixture.whenStable();
      fixture.detectChanges();
    };
    const button = (text: string) =>
      Array.from(el.querySelectorAll('button')).find((b) =>
        b.textContent?.includes(text),
      ) as HTMLButtonElement | undefined;
    return { fixture, page: fixture.componentInstance, el, flush, button };
  }

  beforeEach(() => {
    workspaceRoot = signal('/ws');
    checkFolderEmpty = jest.fn().mockResolvedValue(true);
    launchNewProject = jest.fn(async (_intake, snapshot) => {
      snapshot.removeSent();
      return { tabId: 'tab-new' };
    });
    rpcCall = jest.fn().mockResolvedValue(rpcOk(EXTRACTED));
    navigate = jest.fn().mockResolvedValue(true);
    availableModels = signal(MODELS);
    currentModel = signal('model-a');
    isLoaded = signal(true);
    switchModel = jest.fn(async (model: string) => currentModel.set(model));
    refreshModels = jest.fn().mockResolvedValue(undefined);
    openSettingsTab = jest.fn();
    TestBed.configureTestingModule({
      providers: [
        {
          provide: HarnessChatLauncherService,
          useValue: { workspaceRoot, checkFolderEmpty, launchNewProject },
        },
        { provide: Router, useValue: { navigate } },
        {
          provide: ModelStateService,
          useValue: {
            availableModels,
            currentModel,
            isLoaded,
            isPending: signal(false),
            switchModel,
            refreshModels,
          },
        },
        { provide: AppStateManager, useValue: { openSettingsTab } },
        ComposerAttachmentsService,
        { provide: ClaudeRpcService, useValue: { call: rpcCall } },
        {
          provide: FilePickerService,
          useValue: { isFileSupported: () => true },
        },
        {
          provide: OnboardingWorkspaceStore,
          useValue: {
            isElectron: false,
            active: signal(null),
            activePath: signal('/ws'),
            folders: signal([]),
            activeIndex: signal(-1),
            openFolder: jest.fn(),
          },
        },
      ],
    });
  });

  afterEach(() => TestBed.resetTestingModule());

  async function toFacts(ctx: ReturnType<typeof setup>) {
    await ctx.flush();
    ctx.page.what.set('A paid community');
    await ctx.page.continueWithText();
    await ctx.flush();
  }

  it('sets the 160 px minimum through the field token, which the shared textarea rules read', async () => {
    const ctx = setup();
    await ctx.flush();
    const box = ctx.el.querySelector('textarea') as HTMLTextAreaElement;
    // The shared rules use `min-height: var(--ptah-field-textarea-min-h)` and beat a
    // `min-h-*` utility, so the box sets the token itself.
    expect(box.classList.contains('[--ptah-field-textarea-min-h:160px]')).toBe(true);
    expect(box.classList.contains('min-h-[160px]')).toBe(false);
  });

  it('shows an error and focuses the box when Continue is pressed with empty text', async () => {
    const ctx = setup();
    await ctx.flush();
    const box = ctx.el.querySelector('textarea') as HTMLTextAreaElement;
    const focus = jest.spyOn(box, 'focus');
    await ctx.page.continueWithText();
    await ctx.flush();
    expect(ctx.page.whatError()).toBe('Describe your project to continue.');
    expect(ctx.el.textContent).toContain('Describe your project to continue.');
    expect(focus).toHaveBeenCalled();
    expect(rpcCall).not.toHaveBeenCalled();
  });

  it('shows the understood facts after the host read the text, with badges and unknown kept', async () => {
    const ctx = setup();
    await toFacts(ctx);
    expect(rpcCall).toHaveBeenCalledWith(
      'harness:extract-facts',
      { text: 'A paid community' },
      expect.objectContaining({ timeout: expect.any(Number) }),
    );
    expect(ctx.page.screen()).toBe('facts');
    expect(ctx.el.querySelector('h1')?.textContent).toContain(
      'Here is what I understood',
    );
    expect(
      ctx.el
        .querySelector('[data-testid="badge-platform"]')
        ?.textContent?.trim(),
    ).toBe('Unknown');
  });

  it('moves focus to the heading of each screen', async () => {
    const ctx = setup();
    await toFacts(ctx);
    expect(document.activeElement).toBe(ctx.el.querySelector('h1'));
    ctx.page.backToText();
    await ctx.flush();
    expect(ctx.page.screen()).toBe('start');
    expect(document.activeElement).toBe(ctx.el.querySelector('h1'));
  });

  it('offers "Continue with my text only" when reading fails and keeps the text', async () => {
    rpcCall.mockResolvedValueOnce(rpcFail('Timed out'));
    const ctx = setup();
    await ctx.flush();
    ctx.page.what.set('A paid community');
    await ctx.page.continueWithText();
    await ctx.flush();
    expect(ctx.page.screen()).toBe('start');
    expect(
      ctx.el.querySelector('[data-testid="extract-error"]')?.textContent,
    ).toContain('Timed out');
    ctx.button('Continue with my text only')?.click();
    await ctx.flush();
    expect(ctx.page.screen()).toBe('facts');
    expect(ctx.page.rows().map((row) => row.value)).toEqual([
      'A paid community',
    ]);
    expect(ctx.el.querySelector('[data-testid="facts-notice"]')).not.toBeNull();
  });

  it('shows a plain message for a transport timeout or abort, not the method name', async () => {
    for (const raw of [
      'RPC timeout: harness:extract-facts',
      'RPC aborted: harness:extract-facts',
    ]) {
      rpcCall.mockResolvedValueOnce(rpcFail(raw));
      const ctx = setup();
      await ctx.flush();
      ctx.page.what.set('A paid community');
      await ctx.page.continueWithText();
      await ctx.flush();
      const text =
        ctx.el.querySelector('[data-testid="extract-error"]')?.textContent ??
        '';
      expect(text).toContain('The request took too long. Try again.');
      expect(text).not.toContain('RPC');
      expect(text).not.toContain('harness:');
      ctx.fixture.destroy();
    }
  });

  describe('while the text is being read', () => {
    function slowExtraction() {
      let resolve!: (value: RpcResult<unknown>) => void;
      let signal: AbortSignal | undefined;
      rpcCall.mockImplementationOnce(
        (
          _method: string,
          _params: unknown,
          options?: { signal?: AbortSignal },
        ) => {
          signal = options?.signal;
          return new Promise((res) => {
            resolve = res;
          });
        },
      );
      return {
        resolve: (value: RpcResult<unknown>) => resolve(value),
        wasAborted: () => signal?.aborted === true,
      };
    }

    it('ignores the old result when the text changes and keeps the user able to continue', async () => {
      const slow = slowExtraction();
      const ctx = setup();
      await ctx.flush();
      ctx.page.what.set('A paid community');
      const pending = ctx.page.continueWithText();
      expect(ctx.page.extracting()).toBe(true);

      ctx.page.setWhat('A paid community with a free tier');
      expect(slow.wasAborted()).toBe(true);
      expect(ctx.page.extracting()).toBe(false);

      slow.resolve(rpcOk(EXTRACTED));
      await pending;
      await ctx.flush();
      expect(ctx.page.screen()).toBe('start');
      expect(ctx.page.rows()).toEqual([]);

      // The new text reads again and its facts are the ones shown.
      await ctx.page.continueWithText();
      await ctx.flush();
      expect(rpcCall).toHaveBeenLastCalledWith(
        'harness:extract-facts',
        { text: 'A paid community with a free tier' },
        expect.anything(),
      );
      expect(ctx.page.screen()).toBe('facts');
    });

    it('does not let the aborted read clear a newer read', async () => {
      const first = slowExtraction();
      const ctx = setup();
      await ctx.flush();
      ctx.page.what.set('one');
      const firstPending = ctx.page.continueWithText();
      ctx.page.setWhat('two');
      const second = slowExtraction();
      const secondPending = ctx.page.continueWithText();
      first.resolve(rpcFail('RPC aborted: harness:extract-facts'));
      await firstPending;
      expect(ctx.page.extracting()).toBe(true);
      second.resolve(rpcOk(EXTRACTED));
      await secondPending;
      expect(ctx.page.extracting()).toBe(false);
      expect(ctx.page.screen()).toBe('facts');
    });

    it('reads once when Continue is pressed twice', async () => {
      const slow = slowExtraction();
      const ctx = setup();
      await ctx.flush();
      ctx.page.what.set('A paid community');
      const first = ctx.page.continueWithText();
      await ctx.page.continueWithText();
      expect(rpcCall).toHaveBeenCalledTimes(1);
      slow.resolve(rpcOk(EXTRACTED));
      await first;
      expect(ctx.page.screen()).toBe('facts');
    });
  });

  it('reports a failure result from the host the same way', async () => {
    rpcCall.mockResolvedValueOnce(
      rpcOk({ success: false, error: 'No model is available.' }),
    );
    const ctx = setup();
    await ctx.flush();
    ctx.page.what.set('x');
    await ctx.page.continueWithText();
    expect(ctx.page.extractFailure()).toBe('No model is available.');
  });

  it('starts with the confirmed facts, no audience or stack, and the active workspace folder', async () => {
    const ctx = setup();
    await toFacts(ctx);
    await ctx.page.start();
    expect(launchNewProject).toHaveBeenCalledTimes(1);
    const intake = launchNewProject.mock.calls[0][0];
    expect(intake.what).toBe('A paid community');
    expect(intake.unknown).toEqual([{ id: 'platform', label: 'Platform' }]);
    expect(intake.facts?.map((fact) => fact.id)).toEqual(['what']);
    expect(intake.groups?.map((group) => group.id)).toEqual(['creators']);
    expect('audience' in intake).toBe(false);
    expect('stack' in intake).toBe(false);
  });

  describe('guards around the launch and the page exit', () => {
    /** A launch that stays pending and exposes the signal the page passed. */
    function slowLaunch() {
      let finish!: () => void;
      let launchSignal: AbortSignal | undefined;
      launchNewProject.mockImplementationOnce((_intake, snapshot, options) => {
        launchSignal = options?.signal;
        return new Promise((done) => {
          finish = () => {
            snapshot.removeSent();
            done({ tabId: 'tab-new' });
          };
        });
      });
      return {
        finish: () => finish(),
        wasAborted: () => launchSignal?.aborted === true,
      };
    }

    it('launches once when "Looks right, start" is pressed twice', async () => {
      const slow = slowLaunch();
      const ctx = setup();
      await toFacts(ctx);
      const first = ctx.page.start();
      expect(ctx.page.starting()).toBe(true);
      await ctx.page.start();
      expect(launchNewProject).toHaveBeenCalledTimes(1);
      slow.finish();
      await first;
      expect(ctx.page.starting()).toBe(false);
    });

    it('does not launch into a folder that changed since the check', async () => {
      const ctx = setup();
      await toFacts(ctx);
      // The folder switches before the page re-checked it: the confirmed facts are for the old one.
      workspaceRoot.set('/other');
      await ctx.page.start();
      expect(launchNewProject).not.toHaveBeenCalled();
      expect(ctx.page.starting()).toBe(false);
    });

    it('aborts a pending launch when the page is destroyed', async () => {
      const slow = slowLaunch();
      const ctx = setup();
      await toFacts(ctx);
      const pending = ctx.page.start();
      expect(slow.wasAborted()).toBe(false);
      ctx.fixture.destroy();
      expect(slow.wasAborted()).toBe(true);
      slow.finish();
      await pending;
    });

    it('aborts a pending read of the text when the page is destroyed', async () => {
      let readSignal: AbortSignal | undefined;
      rpcCall.mockImplementationOnce(
        (
          _method: string,
          _params: unknown,
          options?: { signal?: AbortSignal },
        ) => {
          readSignal = options?.signal;
          return new Promise(() => undefined);
        },
      );
      const ctx = setup();
      await ctx.flush();
      ctx.page.what.set('A paid community');
      void ctx.page.continueWithText();
      expect(readSignal?.aborted).toBe(false);
      ctx.fixture.destroy();
      expect(readSignal?.aborted).toBe(true);
    });
  });

  it('shows a start failure on the facts screen and lets the user try again', async () => {
    launchNewProject.mockRejectedValueOnce(
      new Error('Could not start New Project. Try again.'),
    );
    const ctx = setup();
    await toFacts(ctx);
    await ctx.page.start();
    await ctx.flush();
    expect(
      ctx.el.querySelector('[data-testid="facts-error"]')?.textContent,
    ).toContain('Could not start');
    expect(ctx.page.starting()).toBe(false);
  });

  it('holds the start until the folder check succeeds and keeps the non-empty folder panel', async () => {
    checkFolderEmpty.mockResolvedValueOnce(false);
    const ctx = setup();
    await ctx.flush();
    expect(ctx.el.textContent).toContain('Folder is not empty');
    ctx.page.what.set('x');
    await ctx.page.continueWithText();
    expect(rpcCall).not.toHaveBeenCalled();
    ctx.page.confirmedNonEmpty.set(true);
    await ctx.page.continueWithText();
    expect(rpcCall).toHaveBeenCalledTimes(1);
  });

  it('tells the user attached files are not read for facts', async () => {
    const ctx = setup();
    await ctx.flush();
    expect(
      ctx.el.querySelector('[data-testid="files-note"]')?.textContent,
    ).toContain('Attached files are not read to find facts.');
  });

  it('loads an example only into an empty box and says it is sample text', async () => {
    const ctx = setup();
    await ctx.flush();
    ctx.button(START_EXAMPLES[0].label)?.click();
    await ctx.flush();
    expect(ctx.page.what()).toBe(START_EXAMPLES[0].text);
    expect(ctx.el.textContent).toContain(
      'This is sample text. Replace it with your own.',
    );
    ctx.page.setWhat('my own words');
    await ctx.flush();
    expect(ctx.button(START_EXAMPLES[1].label)).toBeUndefined();
  });

  it('keeps the classic form reachable behind the advanced link', async () => {
    const ctx = setup();
    await ctx.flush();
    ctx.button('Use the classic form instead')?.click();
    expect(navigate).toHaveBeenCalledWith(['/onboarding/new-project/classic']);
  });

  describe('blueprint entry', () => {
    it('links to the blueprint list next to the text box', async () => {
      const ctx = setup();
      await ctx.flush();
      (
        ctx.el.querySelector(
          '[data-testid="start-from-blueprint"]',
        ) as HTMLButtonElement
      ).click();
      expect(navigate).toHaveBeenCalledWith([
        '/onboarding/new-project/blueprints',
      ]);
    });

    it('gives the typed text back when the page is opened again (the offer says it stays)', async () => {
      const first = setup();
      await first.flush();
      first.page.setWhat('A paid community for chess coaches');
      (
        first.el.querySelector(
          '[data-testid="start-from-blueprint"]',
        ) as HTMLButtonElement
      ).click();
      // The route change destroys the page. The next one is a new instance.
      first.fixture.destroy();
      const second = setup();
      await second.flush();
      expect(second.page.what()).toBe('A paid community for chess coaches');
      const box = second.el.querySelector('textarea') as HTMLTextAreaElement;
      expect(box.value).toBe('A paid community for chess coaches');
    });

    it('starts empty again after Back and after a project started', async () => {
      const first = setup();
      await first.flush();
      first.page.setWhat('Left with Back');
      await first.page.back();
      first.fixture.destroy();
      const second = setup();
      await second.flush();
      expect(second.page.what()).toBe('');

      second.page.setWhat('A paid community');
      await toFacts(second);
      await second.page.start();
      second.fixture.destroy();
      const third = setup();
      await third.flush();
      expect(third.page.what()).toBe('');
    });

    it('only offers a matching blueprint: nothing is opened, chosen or started', async () => {
      const ctx = setup();
      await ctx.flush();
      expect(
        ctx.el.querySelector('[data-testid="blueprint-offer"]'),
      ).toBeNull();
      ctx.page.setWhat(
        'A paid community where members subscribe and creators run spaces.',
      );
      await ctx.flush();
      const offer = ctx.el.querySelector('[data-testid="blueprint-offer"]');
      expect(offer?.textContent).toContain('Paid community');
      expect(offer?.textContent).toContain('only an offer');
      expect(navigate).not.toHaveBeenCalled();
      expect(launchNewProject).not.toHaveBeenCalled();
      expect(ctx.page.screen()).toBe('start');
      (
        ctx.el.querySelector(
          '[data-testid="offer-paid-community"]',
        ) as HTMLButtonElement
      ).click();
      expect(navigate).toHaveBeenCalledWith([
        '/onboarding/new-project/blueprints',
        'paid-community',
      ]);
    });

    it('offers nothing for text that shares fewer than two hint words', async () => {
      const ctx = setup();
      await ctx.flush();
      ctx.page.setWhat('A tool for my team.');
      await ctx.flush();
      expect(
        ctx.el.querySelector('[data-testid="blueprint-offer"]'),
      ).toBeNull();
    });
  });

  describe('Advanced model list', () => {
    const select = (el: HTMLElement) =>
      el.querySelector('[data-testid="model-select"]') as HTMLSelectElement;

    it('lists the available models with the current one selected and a visible label', async () => {
      const ctx = setup();
      await ctx.flush();
      const box = select(ctx.el);
      expect(
        Array.from(box.options).map((option) => option.textContent?.trim()),
      ).toEqual(['Model A', 'Model B']);
      expect(box.value).toBe('model-a');
      const label = ctx.el.querySelector(`label[for="${box.id}"]`);
      expect(label?.textContent?.trim()).toBe('Model');
      expect(ctx.el.textContent).toContain(
        'This model is used for all your Ptah sessions, not only this project.',
      );
    });

    it('calls switchModel once when the user picks another model', async () => {
      const ctx = setup();
      await ctx.flush();
      const box = select(ctx.el);
      box.value = 'model-b';
      box.dispatchEvent(new Event('change'));
      await ctx.flush();
      expect(switchModel).toHaveBeenCalledTimes(1);
      expect(switchModel).toHaveBeenCalledWith('model-b');
      expect(ctx.el.querySelector('[data-testid="model-error"]')).toBeNull();
    });

    it('keeps the old model and shows a message when the switch fails', async () => {
      switchModel.mockImplementation(async () => undefined);
      const ctx = setup();
      await ctx.flush();
      const box = select(ctx.el);
      box.value = 'model-b';
      box.dispatchEvent(new Event('change'));
      await ctx.flush();
      expect(box.value).toBe('model-a');
      expect(
        ctx.el.querySelector('[data-testid="model-error"]')?.textContent,
      ).toContain('Could not change the model');
    });

    it('shows a message when switchModel throws', async () => {
      switchModel.mockRejectedValue(new Error('boom'));
      const ctx = setup();
      await ctx.flush();
      const box = select(ctx.el);
      box.value = 'model-b';
      box.dispatchEvent(new Event('change'));
      await ctx.flush();
      expect(box.value).toBe('model-a');
      expect(
        ctx.el.querySelector('[data-testid="model-error"]'),
      ).not.toBeNull();
    });

    it('says when no model is available and still offers Settings', async () => {
      availableModels.set([]);
      const ctx = setup();
      await ctx.flush();
      expect(select(ctx.el)).toBeNull();
      expect(
        ctx.el.querySelector('[data-testid="no-models"]')?.textContent,
      ).toContain('No models are available');
      ctx.button('Change provider in Settings')?.click();
      expect(openSettingsTab).toHaveBeenCalledWith('providers');
    });

    it('shows a loading note and loads models when the disclosure opens', async () => {
      isLoaded.set(false);
      const ctx = setup();
      await ctx.flush();
      expect(select(ctx.el)).toBeNull();
      expect(ctx.el.textContent).toContain('Loading models');
      const details = ctx.el.querySelector(
        '[data-testid="advanced"]',
      ) as HTMLDetailsElement;
      details.open = true;
      details.dispatchEvent(new Event('toggle'));
      expect(refreshModels).toHaveBeenCalledTimes(1);
    });

    it('does not reload models that are already loaded', async () => {
      const ctx = setup();
      await ctx.flush();
      const details = ctx.el.querySelector(
        '[data-testid="advanced"]',
      ) as HTMLDetailsElement;
      details.open = true;
      details.dispatchEvent(new Event('toggle'));
      expect(refreshModels).not.toHaveBeenCalled();
    });

    it('warns that changing the provider ends running chat sessions', async () => {
      const ctx = setup();
      await ctx.flush();
      expect(ctx.el.textContent).toContain(
        'Changing the provider ends running chat sessions.',
      );
    });
  });
});
