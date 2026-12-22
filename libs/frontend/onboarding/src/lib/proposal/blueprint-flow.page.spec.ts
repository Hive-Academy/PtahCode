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
import type { NewProjectIntake } from '@ptah-extension/shared';
import {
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

  function setup(id = 'paid-community') {
    launchNewProject = jest.fn().mockResolvedValue({ tabId: 'tab-1' });
    navigate = jest.fn().mockResolvedValue(true);
    TestBed.configureTestingModule({
      providers: [
        {
          provide: HarnessChatLauncherService,
          useValue: {
            workspaceRoot: signal('/ws'),
            checkFolderEmpty: jest.fn().mockResolvedValue(true),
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

  it('starts the project with the blueprint reference, the user inputs and the workspace folder', async () => {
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
    expect(options?.signal).toBeDefined();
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
