/**
 * `THOTH_ROUTES` specs (TASK_2026_524 Batch 4e + TASK_2026_2645_4836 Batch N).
 *
 * The real tree runs under a real Router, mounted the way the app mounts it:
 * `loadChildren` under `thoth`. The shell is the real component with its
 * template emptied, because what this tree decides is which URL settles and
 * which shell instance shows it.
 */

import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideLocationMocks } from '@angular/common/testing';
import { Router, provideRouter } from '@angular/router';
import { RouterTestingHarness } from '@angular/router/testing';
import {
  AppStateManager,
  VSCodeService,
  type ThothActiveTabId,
} from '@ptah-extension/core';
import { ThothStatusService } from '@ptah-extension/dashboard';

import { ThothShellComponent } from './components/thoth-shell.component';
import {
  KNOWLEDGE_TAB_VIEWS,
  MEMORY_TAB_VIEWS,
  THOTH_TAB_IDS,
  isThothTabId,
} from './thoth-destination';
import { ThothViewMemoryService } from './thoth-view-memory.service';
import { THOTH_ROUTES } from './thoth.routes';

describe('THOTH_ROUTES', () => {
  let remembered: ReturnType<typeof signal<ThothActiveTabId>>;
  let setThothActiveTab: jest.Mock<void, [ThothActiveTabId]>;
  let isRemoteClient: boolean;
  let harness: RouterTestingHarness;
  let router: Router;

  beforeEach(async () => {
    remembered = signal<ThothActiveTabId>('memory');
    setThothActiveTab = jest.fn((tab: ThothActiveTabId) => remembered.set(tab));
    isRemoteClient = false;

    TestBed.overrideComponent(ThothShellComponent, {
      set: { template: '', imports: [] },
    });
    TestBed.configureTestingModule({
      providers: [
        {
          provide: AppStateManager,
          useValue: {
            thothActiveTab: remembered.asReadonly(),
            setThothActiveTab,
          },
        },
        {
          provide: VSCodeService,
          useValue: {
            config: signal(null),
            get isRemoteClient() {
              return isRemoteClient;
            },
          },
        },
        {
          provide: ThothStatusService,
          useValue: {
            pillars: signal({}),
            refresh: jest.fn(async () => undefined),
            refreshIfNeeded: jest.fn(async () => undefined),
            refreshPaused: jest.fn(async () => undefined),
          },
        },
        provideLocationMocks(),
        provideRouter([{ path: 'thoth', loadChildren: () => THOTH_ROUTES }]),
      ],
    });
    harness = await RouterTestingHarness.create();
    router = TestBed.inject(Router);
  });

  it('T1: /thoth/skills activates the shell on the Skills tab', async () => {
    const shell = await harness.navigateByUrl(
      '/thoth/skills',
      ThothShellComponent,
    );

    expect(router.url).toBe('/thoth/skills');
    expect(shell.activeTab()).toBe('skills');
    expect(setThothActiveTab).toHaveBeenLastCalledWith('skills');
  });

  it.each(THOTH_TAB_IDS)(
    'T2: /thoth redirects to the remembered tab (%s)',
    async (tab) => {
      remembered.set(tab);

      await harness.navigateByUrl('/thoth');

      expect(router.url).toBe(`/thoth/${tab}`);
    },
  );

  it.each([
    '/thoth/bogus',
    '/thoth/Memory',
    '/thoth/skills/extra',
    '/thoth/memory/boards/extra',
  ])('T3: %s falls back to /thoth/memory', async (url) => {
    remembered.set('cron');

    await harness.navigateByUrl(url);

    expect(router.url).toBe('/thoth/memory');
    expect(setThothActiveTab).toHaveBeenLastCalledWith('memory');
  });

  it.each([
    ['/thoth/memory/bogus', '/thoth/memory/graph', 'memory'],
    ['/thoth/knowledge/bogus', '/thoth/knowledge/boards', 'knowledge'],
  ] as const)(
    'T3b: unknown view %s redirects to explicit default %s even when views are stored',
    async (url, expectedUrl, expectedTab) => {
      const viewMemory = TestBed.inject(ThothViewMemoryService);
      viewMemory.record(null, 'memory', 'list');
      viewMemory.record(null, 'knowledge', 'library');

      await harness.navigateByUrl(url);

      expect(router.url).toBe(expectedUrl);
      expect(setThothActiveTab).toHaveBeenLastCalledWith(expectedTab);
    },
  );

  it('T4: memory → skills reuses the shell instance', async () => {
    const onMemory = await harness.navigateByUrl(
      '/thoth/memory',
      ThothShellComponent,
    );
    const onSkills = await harness.navigateByUrl(
      '/thoth/skills',
      ThothShellComponent,
    );

    expect(onSkills).toBe(onMemory);
    expect(onSkills.activeTab()).toBe('skills');
  });

  it.each(MEMORY_TAB_VIEWS)(
    'T5: /thoth/memory/%s matches and settles on memory view',
    async (view) => {
      const shell = await harness.navigateByUrl(
        `/thoth/memory/${view}`,
        ThothShellComponent,
      );

      expect(router.url).toBe(`/thoth/memory/${view}`);
      expect(shell.activeTab()).toBe('memory');
      expect(shell['memoryView']()).toBe(view);
    },
  );

  it.each(KNOWLEDGE_TAB_VIEWS)(
    'T6: /thoth/knowledge/%s matches and settles on knowledge view',
    async (view) => {
      const shell = await harness.navigateByUrl(
        `/thoth/knowledge/${view}`,
        ThothShellComponent,
      );

      expect(router.url).toBe(`/thoth/knowledge/${view}`);
      expect(shell.activeTab()).toBe('knowledge');
      expect(shell['knowledgeView']()).toBe(view);
    },
  );

  it('T7: legacy /thoth/memory/boards and /thoth/memory/library redirect to knowledge routes', async () => {
    await harness.navigateByUrl('/thoth/memory/boards');
    expect(router.url).toBe('/thoth/knowledge/boards');

    await harness.navigateByUrl('/thoth/memory/library');
    expect(router.url).toBe('/thoth/knowledge/library');
  });

  it('T8: legacy /thoth/memory/library redirects to /thoth/knowledge/boards on a remote client', async () => {
    isRemoteClient = true;
    await harness.navigateByUrl('/thoth/memory/library');
    expect(router.url).toBe('/thoth/knowledge/boards');
  });

  it('T9: restores legacy remembered Memory views through explicit mapping and gives explicit Graph precedence', async () => {
    const viewMemory = TestBed.inject(ThothViewMemoryService);
    remembered.set('memory');

    viewMemory.record(null, 'memory', 'boards');
    await harness.navigateByUrl('/thoth');
    expect(router.url).toBe('/thoth/knowledge/boards');

    remembered.set('memory');
    viewMemory.record(null, 'memory', 'library');
    await harness.navigateByUrl('/thoth');
    expect(router.url).toBe('/thoth/knowledge/library');

    isRemoteClient = true;
    remembered.set('memory');
    viewMemory.record(null, 'memory', 'library');
    await harness.navigateByUrl('/thoth');
    expect(router.url).toBe('/thoth/knowledge/boards');

    isRemoteClient = false;
    viewMemory.record(null, 'memory', 'boards');
    await harness.navigateByUrl('/thoth/memory/graph');
    expect(router.url).toBe('/thoth/memory/graph');
  });

  it('T10: a bare /thoth/memory link follows a legacy remembered view and otherwise shows Memory', async () => {
    const viewMemory = TestBed.inject(ThothViewMemoryService);

    await harness.navigateByUrl('/thoth/memory');
    expect(router.url).toBe('/thoth/memory');

    await harness.navigateByUrl('/thoth/skills');
    viewMemory.record(null, 'memory', 'library');
    await harness.navigateByUrl('/thoth/memory');
    expect(router.url).toBe('/thoth/knowledge/library');

    // The settled Knowledge view removed the legacy value; store it again.
    await harness.navigateByUrl('/thoth/skills');
    viewMemory.record(null, 'memory', 'library');
    isRemoteClient = true;
    await harness.navigateByUrl('/thoth/memory');
    expect(router.url).toBe('/thoth/knowledge/boards');
  });
});

describe('isThothTabId', () => {
  it.each(THOTH_TAB_IDS)('accepts %s', (tab) => {
    expect(isThothTabId(tab)).toBe(true);
  });

  it.each([undefined, null, '', 'Memory', 'bogus', 'memory/'])(
    'rejects %p',
    (value) => {
      expect(isThothTabId(value)).toBe(false);
    },
  );
});
