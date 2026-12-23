import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { ActivatedRoute, convertToParamMap, Router } from '@angular/router';
import { BehaviorSubject } from 'rxjs';
import {
  ComposerAttachmentsService,
  FilePickerService,
} from '@ptah-extension/chat';
import type { Blueprint, NewProjectIntake } from '@ptah-extension/shared';
import { getBlueprint } from '@ptah-extension/shared/schemas';
import {
  HarnessChatLaunchCancelledError,
  HarnessChatLauncherService,
  type HarnessChatLaunchOptions,
  type LauncherAttachmentSnapshot,
} from '../launcher/harness-chat-launcher.service';
import { OnboardingWorkspaceStore } from '../shell/onboarding-workspace.store';
import { BlueprintDraftStore } from './blueprint-draft.store';
import { BlueprintFlowPage } from './blueprint-flow.page';

describe('BlueprintFlowPage', () => {
  let launchNewProject: jest.Mock<
    Promise<{ tabId: string }>,
    [NewProjectIntake, LauncherAttachmentSnapshot, HarnessChatLaunchOptions?]
  >;
  let navigate: jest.Mock;

  function setup(id = 'paid-community', folderEmpty = true) {
    launchNewProject = jest.fn().mockResolvedValue({ tabId: 'tab-1' });
    navigate = jest.fn().mockResolvedValue(true);
    TestBed.configureTestingModule({
      providers: [
        {
          provide: HarnessChatLauncherService,
          useValue: {
            workspaceRoot: signal('/ws'),
            checkFolderEmpty: jest.fn().mockResolvedValue(folderEmpty),
            launchNewProject,
          },
        },
        { provide: Router, useValue: { navigate } },
        {
          provide: ActivatedRoute,
          useValue: {
            paramMap: new BehaviorSubject(convertToParamMap({ id })),
            snapshot: { paramMap: convertToParamMap({ id }) },
          },
        },
        ComposerAttachmentsService,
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
    const fixture = TestBed.createComponent(BlueprintFlowPage);
    fixture.detectChanges();
    const el = fixture.nativeElement as HTMLElement;
    const flush = async () => {
      await fixture.whenStable();
      fixture.detectChanges();
    };
    const click = async (selector: string) => {
      (el.querySelector(selector) as HTMLElement).click();
      await flush();
    };
    return { fixture, el, flush, click };
  }

  afterEach(() => TestBed.resetTestingModule());

  it('moves from the preview to the gaps step and focuses each heading', async () => {
    const { el, flush, click } = setup();
    await flush();
    expect(
      el.querySelector('[data-testid="blueprint-preview"]'),
    ).not.toBeNull();
    await click('[data-testid="use-blueprint"]');
    expect(el.querySelector('[data-testid="blueprint-gaps"]')).not.toBeNull();
    expect(document.activeElement?.tagName).toBe('H1');
    expect(document.activeElement?.textContent).toContain('Fill in the gaps');
  });

  it('starts the project with the blueprint reference, the user inputs and no explicit workspace root', async () => {
    const { el, flush, click } = setup();
    await flush();
    await click('[data-testid="feature-courses"]');
    await click('[data-testid="use-blueprint"]');
    const name = el.querySelector(
      '[data-testid="gap-name"]',
    ) as HTMLInputElement;
    name.value = 'Pebble Club';
    name.dispatchEvent(new Event('input'));
    await flush();
    await click('[data-testid="create-project"]');

    expect(launchNewProject).toHaveBeenCalledTimes(1);
    const [intake, , options] = launchNewProject.mock.calls[0];
    expect(intake.blueprint).toMatchObject({
      id: 'paid-community',
      status: 'draft',
    });
    expect(intake.blueprintInput?.name).toBe('Pebble Club');
    expect(intake.blueprintInput?.groups).toEqual([
      'Members',
      'Creators',
      'Platform staff',
    ]);
    expect(intake.blueprintInput?.featureChoices?.['courses']).toBe(true);
    expect(launchNewProject.mock.calls[0]).toHaveLength(3);
    for (const argument of launchNewProject.mock.calls[0]) {
      expect(argument).not.toHaveProperty('workspaceRoot');
    }
    expect(options?.signal).toBeDefined();
  });

  describe('starting', () => {
    const submit = (el: HTMLElement) =>
      (el.querySelector('form') as HTMLFormElement).dispatchEvent(
        new Event('submit'),
      );
    const toGaps = async (ctx: ReturnType<typeof setup>) => {
      await ctx.flush();
      await ctx.click('[data-testid="use-blueprint"]');
      const name = ctx.el.querySelector(
        '[data-testid="gap-name"]',
      ) as HTMLInputElement;
      name.value = 'Pebble Club';
      name.dispatchEvent(new Event('input'));
      await ctx.flush();
    };
    const stored = () =>
      TestBed.inject(BlueprintDraftStore).draftFor(
        getBlueprint('paid-community') as Blueprint,
      )();

    it('starts once when Create is submitted twice before the first finishes', async () => {
      let finish: (value: { tabId: string }) => void = () => undefined;
      const ctx = setup();
      launchNewProject.mockReturnValue(
        new Promise((resolve) => (finish = resolve)),
      );
      await toGaps(ctx);
      submit(ctx.el);
      await ctx.flush();
      submit(ctx.el);
      await ctx.flush();
      expect(launchNewProject).toHaveBeenCalledTimes(1);
      expect(
        (
          ctx.el.querySelector(
            '[data-testid="create-project"]',
          ) as HTMLButtonElement
        ).disabled,
      ).toBe(true);
      const form = ctx.el.querySelector('form') as HTMLFormElement;
      expect(form.getAttribute('aria-busy')).toBe('true');
      for (const control of Array.from(form.querySelectorAll('input, button'))) {
        expect(control.matches(':disabled, [readonly]')).toBe(true);
      }
      finish({ tabId: 'tab-1' });
      await ctx.flush();
      expect(launchNewProject).toHaveBeenCalledTimes(1);
    });

    it('shows the launch error on the gaps step, keeps every entry and lets the user try again', async () => {
      const ctx = setup();
      launchNewProject.mockRejectedValueOnce(
        new Error('Could not write the project file.'),
      );
      await toGaps(ctx);
      submit(ctx.el);
      await ctx.flush();
      expect(
        ctx.el.querySelector('[data-testid="gaps-error"]')?.textContent,
      ).toContain('Could not write the project file.');
      expect(
        ctx.el.querySelector('[data-testid="blueprint-gaps"]'),
      ).not.toBeNull();
      expect(
        (
          ctx.el.querySelector(
            '[data-testid="create-project"]',
          ) as HTMLButtonElement
        ).disabled,
      ).toBe(false);
      expect(ctx.el.querySelector('form')?.getAttribute('aria-busy')).toBe('false');
      expect(ctx.el.querySelector<HTMLInputElement>('[data-testid="gap-name"]')?.readOnly).toBe(false);
      expect(stored().name).toBe('Pebble Club');
      submit(ctx.el);
      await ctx.flush();
      expect(launchNewProject).toHaveBeenCalledTimes(2);
      expect(ctx.el.querySelector('[data-testid="gaps-error"]')).toBeNull();
    });

    it('uses a plain sentence when the failure has no message', async () => {
      const ctx = setup();
      launchNewProject.mockRejectedValueOnce('nope');
      await toGaps(ctx);
      submit(ctx.el);
      await ctx.flush();
      expect(
        ctx.el.querySelector('[data-testid="gaps-error"]')?.textContent,
      ).toContain('Could not start New Project. Try again.');
    });

    it('shows nothing for a cancelled launch and frees the button', async () => {
      const ctx = setup();
      launchNewProject.mockRejectedValueOnce(
        new HarnessChatLaunchCancelledError(),
      );
      await toGaps(ctx);
      submit(ctx.el);
      await ctx.flush();
      expect(ctx.el.querySelector('[data-testid="gaps-error"]')).toBeNull();
      expect(
        (
          ctx.el.querySelector(
            '[data-testid="create-project"]',
          ) as HTMLButtonElement
        ).disabled,
      ).toBe(false);
      expect(stored().name).toBe('Pebble Club');
    });

    it('clears the draft after a project started', async () => {
      const ctx = setup();
      await toGaps(ctx);
      expect(stored().name).toBe('Pebble Club');
      submit(ctx.el);
      await ctx.flush();
      expect(launchNewProject).toHaveBeenCalledTimes(1);
      expect(stored().name).toBe('');
    });

    it('clears the start text after a project started', async () => {
      const ctx = setup();
      TestBed.inject(BlueprintDraftStore).startText.set('A club for pebbles');
      await toGaps(ctx);
      submit(ctx.el);
      await ctx.flush();
      expect(launchNewProject).toHaveBeenCalledTimes(1);
      expect(TestBed.inject(BlueprintDraftStore).startText()).toBe('');
    });

    it('keeps the start text when the launch failed or was cancelled', async () => {
      const ctx = setup();
      TestBed.inject(BlueprintDraftStore).startText.set('A club for pebbles');
      launchNewProject.mockRejectedValueOnce(new Error('Could not start.'));
      await toGaps(ctx);
      submit(ctx.el);
      await ctx.flush();
      expect(TestBed.inject(BlueprintDraftStore).startText()).toBe(
        'A club for pebbles',
      );
      launchNewProject.mockRejectedValueOnce(
        new HarnessChatLaunchCancelledError(),
      );
      submit(ctx.el);
      await ctx.flush();
      expect(launchNewProject).toHaveBeenCalledTimes(2);
      expect(TestBed.inject(BlueprintDraftStore).startText()).toBe(
        'A club for pebbles',
      );
    });

    it('does not start in a folder that is not empty until the user confirms it', async () => {
      const ctx = setup('paid-community', false);
      await toGaps(ctx);
      submit(ctx.el);
      await ctx.flush();
      expect(launchNewProject).not.toHaveBeenCalled();
      const confirm = Array.from(ctx.el.querySelectorAll('button')).find((b) =>
        b.textContent?.includes('Continue in this folder'),
      ) as HTMLButtonElement;
      confirm.click();
      await ctx.flush();
      submit(ctx.el);
      await ctx.flush();
      expect(launchNewProject).toHaveBeenCalledTimes(1);
    });
  });

  it('does not start without a project name', async () => {
    const { el, flush, click } = setup();
    await flush();
    await click('[data-testid="use-blueprint"]');
    await click('[data-testid="create-project"]');
    expect(launchNewProject).not.toHaveBeenCalled();
    expect(el.textContent).toContain('Enter a project name to continue.');
  });

  it('keeps entered values on Back and on Escape', async () => {
    const { el, fixture, flush, click } = setup();
    await flush();
    await click('[data-testid="use-blueprint"]');
    const name = el.querySelector(
      '[data-testid="gap-name"]',
    ) as HTMLInputElement;
    name.value = 'Pebble Club';
    name.dispatchEvent(new Event('input'));
    await flush();
    await click('[data-testid="gaps-back"]');
    expect(
      el.querySelector('[data-testid="blueprint-preview"]'),
    ).not.toBeNull();
    await click('[data-testid="use-blueprint"]');
    expect(
      (el.querySelector('[data-testid="gap-name"]') as HTMLInputElement).value,
    ).toBe('Pebble Club');

    el.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }),
    );
    await flush();
    expect(
      el.querySelector('[data-testid="blueprint-preview"]'),
    ).not.toBeNull();
    el.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }),
    );
    expect(navigate).toHaveBeenCalledWith([
      '/onboarding/new-project/blueprints',
    ]);
    // Leaving the page keeps the draft in the store.
    fixture.destroy();
    const store = TestBed.inject(BlueprintDraftStore);
    const draft = store.draftFor(
      (await import('@ptah-extension/shared/schemas')).getBlueprint(
        'paid-community',
      ) as never,
    );
    expect(draft().name).toBe('Pebble Club');
  });

  it('shows a not-found screen for an unknown blueprint', async () => {
    const { el, flush } = setup('no-such-blueprint');
    await flush();
    expect(
      el.querySelector('[data-testid="blueprint-missing"]'),
    ).not.toBeNull();
  });

  it('uses no question card in any blueprint file', () => {
    const dir = __dirname;
    const files = readdirSync(dir).filter(
      (name) => name.startsWith('blueprint-') && !name.endsWith('.spec.ts'),
    );
    expect(files.length).toBeGreaterThanOrEqual(6);
    for (const file of files) {
      expect(readFileSync(join(dir, file), 'utf8')).not.toContain(
        'AskUserQuestion',
      );
    }
  });
});
