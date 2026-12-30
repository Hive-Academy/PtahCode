import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import {
  LAYOUT_BREAKPOINT_QUERIES,
  VSCodeService,
  WallClockService,
} from '@ptah-extension/core';
import { MESSAGE_TYPES, type PermissionRequest } from '@ptah-extension/shared';
import postcss, { type AtRule, type Rule } from 'postcss';
import { PermissionRequestCardComponent } from './permission-request-card.component';

describe(PermissionRequestCardComponent.name, () => {
  let fixture: ComponentFixture<PermissionRequestCardComponent>;
  let clock: WallClockService;
  let releases: Array<() => void>;
  let acquire: jest.SpyInstance;
  let clockIntervals: Array<ReturnType<typeof setInterval>>;
  let clearIntervalSpy: jest.SpyInstance;
  const postMessage = jest.fn();
  const vscode = {
    postMessage,
    isRemoteClient: false,
    capable: false,
    get alwaysAllowAvailable() {
      return !this.isRemoteClient || this.capable;
    },
  };

  const request = (
    timeoutAt: number,
    id = 'permission-1',
  ): PermissionRequest => ({
    id,
    toolName: 'Read',
    toolInput: { file_path: 'example.ts' },
    timestamp: 1_000,
    description: 'Read example.ts',
    timeoutAt,
  });

  const render = (value: PermissionRequest): jest.Mock => {
    fixture = TestBed.createComponent(PermissionRequestCardComponent);
    const responded = jest.fn();
    fixture.componentInstance.responded.subscribe(responded);
    fixture.componentRef.setInput('request', value);
    fixture.detectChanges();
    TestBed.tick();
    return responded;
  };

  const renderWithLane = (
    laneLabel: string,
    value: PermissionRequest,
  ): void => {
    fixture = TestBed.createComponent(PermissionRequestCardComponent);
    fixture.componentRef.setInput('request', value);
    fixture.componentRef.setInput('laneLabel', laneLabel);
    fixture.detectChanges();
    TestBed.tick();
  };

  beforeEach(async () => {
    jest
      .useFakeTimers({
        doNotFake: [
          'setTimeout',
          'clearTimeout',
          'requestAnimationFrame',
          'cancelAnimationFrame',
        ],
      })
      .setSystemTime(1_000);
    postMessage.mockClear();
    vscode.isRemoteClient = false;
    vscode.capable = false;
    await TestBed.configureTestingModule({
      imports: [PermissionRequestCardComponent],
      providers: [{ provide: VSCodeService, useValue: vscode }],
    }).compileComponents();
    clock = TestBed.inject(WallClockService);
    releases = [];
    clockIntervals = [];
    const setIntervalSpy = jest.spyOn(globalThis, 'setInterval');
    clearIntervalSpy = jest.spyOn(globalThis, 'clearInterval');
    const realAcquire = clock.acquire.bind(clock);
    acquire = jest.spyOn(clock, 'acquire').mockImplementation((cadence) => {
      const priorIntervals = setIntervalSpy.mock.results.length;
      const release = jest.fn(realAcquire(cadence));
      const createdIntervals =
        setIntervalSpy.mock.results.slice(priorIntervals);
      expect(createdIntervals).toHaveLength(1);
      clockIntervals.push(createdIntervals[0].value);
      releases.push(release);
      return release;
    });
  });

  it('renders the complete command in compact while retaining the desktop preview', () => {
    const command = 'printf "%s" ' + 'a'.repeat(96) + '\nprintf "end"';
    render({
      ...request(0),
      toolName: 'Bash',
      toolInput: { command },
      sessionId:
        '11111111-1111-4111-8111-111111111111' as PermissionRequest['sessionId'],
    });
    const root = fixture.nativeElement as HTMLElement;
    const fullCommand = root.querySelector(
      '[data-testid="permission-compact-command"]',
    );
    expect(fullCommand?.textContent).toBe(command);
    for (const utility of [
      'hidden',
      'compact:block',
      'whitespace-pre-wrap',
      '[overflow-wrap:anywhere]',
      'text-sm',
    ]) {
      expect(fullCommand?.classList.contains(utility)).toBe(true);
    }
    expect(fullCommand?.closest('.truncate')).toBeNull();
    expect(fullCommand?.getAttribute('tabindex')).toBe('0');

    const preview = root.querySelector('[title].font-mono.flex-1');
    expect(preview?.textContent?.trim()).toBe(command.slice(0, 40) + '...');
    expect(preview?.classList.contains('compact:hidden')).toBe(true);

    const allow = root.querySelector(
      'button[aria-label="Allow this request once"]',
    );
    expect(allow?.parentElement?.classList.contains('flex-wrap')).toBe(true);
    const compactActions =
      allow?.parentElement?.querySelectorAll(':scope > button');
    expect(compactActions).toHaveLength(3);
    for (const button of compactActions ?? []) {
      expect(button.classList.contains('compact:!min-h-11')).toBe(true);
      expect(button.classList.contains('compact:!min-w-11')).toBe(true);
    }
  });

  it('renders the full legacy path in compact while retaining the desktop preview', () => {
    const path = '/workspace/project/src/permissions/example.ts';
    render({ ...request(61_000), toolInput: { file_path: path } });

    const root = fixture.nativeElement as HTMLElement;
    const description = root.querySelector(
      '[data-testid="permission-compact-description"]',
    );
    expect(description?.textContent).toBe(path);
    expect(description?.classList.contains('hidden')).toBe(true);
    expect(description?.classList.contains('compact:block')).toBe(true);

    const preview = root.querySelector('[title].font-mono.flex-1');
    expect(preview?.textContent?.trim()).toBe('.../permissions/example.ts');
    expect(preview?.getAttribute('title')).toBe('.../permissions/example.ts');
    expect(preview?.classList.contains('compact:hidden')).toBe(true);
    expect(
      preview?.nextElementSibling?.classList.contains('compact:ml-auto'),
    ).toBe(true);
  });

  it('keeps an untruncated legacy description in the header', () => {
    render(request(0));
    const root = fixture.nativeElement as HTMLElement;
    const preview = root.querySelector('[title].font-mono.flex-1');
    expect(preview?.textContent?.trim()).toBe('example.ts');
    expect(preview?.classList.contains('compact:hidden')).toBe(false);
    expect(
      root.querySelector('[data-testid="permission-compact-description"]'),
    ).toBeNull();
  });

  it('sets the projected deny input touch size in the compact media query', () => {
    const source = readFileSync(
      join(__dirname, 'permission-request-card.component.ts'),
      'utf8',
    );
    const styles = source.match(/styles:\s*`([^`]*)`/)?.[1] ?? '';
    const compact = postcss
      .parse(styles)
      .nodes.find(
        (node): node is AtRule =>
          node.type === 'atrule' &&
          node.name === 'media' &&
          node.params === LAYOUT_BREAKPOINT_QUERIES.compact,
      );
    const input = compact?.nodes?.find(
      (node): node is Rule =>
        node.type === 'rule' &&
        node.selector ===
          "::ng-deep [content] > div > input[aria-label='Message to Claude']",
    );
    expect(input?.nodes).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ prop: 'min-width', value: '0' }),
        expect.objectContaining({
          prop: 'min-height',
          value: '44px',
          important: true,
        }),
        expect.objectContaining({
          prop: 'font-size',
          value: '16px',
          important: true,
        }),
      ]),
    );
  });

  afterEach(() => {
    fixture?.destroy();
    TestBed.resetTestingModule();
    jest.restoreAllMocks();
    jest.useRealTimers();
  });

  it('hides Always on a remote client even for an eligible session', () => {
    vscode.isRemoteClient = true;
    render({
      ...request(0),
      sessionId:
        '11111111-1111-4111-8111-111111111111' as PermissionRequest['sessionId'],
      canAlwaysAllow: true,
    });
    const root = fixture.nativeElement as HTMLElement;
    expect(
      root.querySelector(
        '[aria-label="Always allow this tool in this session"]',
      ),
    ).toBeNull();
    expect(
      root.querySelector('[aria-label="Allow this request once"]'),
    ).not.toBeNull();
  });

  it('shows Always allow in session on a device with the complete host capability', () => {
    vscode.isRemoteClient = true;
    vscode.capable = true;
    render({
      ...request(0),
      sessionId:
        '11111111-1111-4111-8111-111111111111' as PermissionRequest['sessionId'],
      canAlwaysAllow: true,
    });
    expect(
      fixture.nativeElement.querySelector(
        '[aria-label="Always allow this tool in this session"]',
      ),
    ).not.toBeNull();
  });

  it('offers Always only when a session owns the request', () => {
    render({ ...request(0), canAlwaysAllow: false });
    expect(
      fixture.nativeElement.querySelector(
        '[aria-label="Always allow this tool in this session"]',
      ),
    ).toBeNull();
    fixture.destroy();

    render({
      ...request(0),
      sessionId:
        '11111111-1111-4111-8111-111111111111' as PermissionRequest['sessionId'],
      canAlwaysAllow: true,
    });
    expect(
      fixture.nativeElement.querySelector(
        '[aria-label="Always allow this tool in this session"]',
      ),
    ).not.toBeNull();
    fixture.destroy();

    render({
      ...request(0),
      sessionId:
        '11111111-1111-4111-8111-111111111111' as PermissionRequest['sessionId'],
      canAlwaysAllow: false,
    });
    expect(
      fixture.nativeElement.querySelector(
        '[aria-label="Always allow this tool in this session"]',
      ),
    ).toBeNull();
  });

  it('requests expiry exactly once at the deadline and releases the shared clock', () => {
    const responded = render(request(3_000));
    expect(acquire).toHaveBeenCalledTimes(1);
    expect(clockIntervals).toHaveLength(1);

    jest.advanceTimersByTime(2_000);
    TestBed.tick();
    fixture.detectChanges();

    expect(responded).not.toHaveBeenCalled();
    expect(postMessage).toHaveBeenCalledTimes(1);
    expect(postMessage).toHaveBeenCalledWith({
      type: MESSAGE_TYPES.SDK_PERMISSION_CLOSE,
      payload: { id: 'permission-1', kind: 'expired' },
    });
    expect(releases[0]).toHaveBeenCalledTimes(1);
    expect(clearIntervalSpy).toHaveBeenCalledWith(clockIntervals[0]);
    jest.advanceTimersByTime(5_000);
    TestBed.tick();
    expect(responded).not.toHaveBeenCalled();
    expect(postMessage).toHaveBeenCalledTimes(1);
  });

  it('requests expiry once when mounted after the deadline with a stale clock value', () => {
    jest.setSystemTime(5_000);
    const responded = render(request(3_000));

    expect(acquire).toHaveBeenCalledTimes(1);
    expect(responded).not.toHaveBeenCalled();
    expect(postMessage).toHaveBeenCalledTimes(1);
    expect(postMessage).toHaveBeenCalledWith({
      type: MESSAGE_TYPES.SDK_PERMISSION_CLOSE,
      payload: { id: 'permission-1', kind: 'expired' },
    });
    expect(releases[0]).toHaveBeenCalledTimes(1);
    expect(clearIntervalSpy).toHaveBeenCalledWith(clockIntervals[0]);
    TestBed.tick();
    expect(responded).not.toHaveBeenCalled();
    expect(postMessage).toHaveBeenCalledTimes(1);
  });

  it('does not acquire or auto-deny for an unlimited request', () => {
    const responded = render(request(0));

    expect(acquire).not.toHaveBeenCalled();
    expect(responded).not.toHaveBeenCalled();
    expect(clockIntervals).toHaveLength(0);
    expect(postMessage).not.toHaveBeenCalled();
    expect(fixture.nativeElement.textContent).toContain('No timeout');
  });

  it('renders no lane badge when no lane label is given (main chat)', () => {
    render(request(0));

    expect(
      fixture.nativeElement.querySelector('[data-testid="lane-label"]'),
    ).toBeNull();
    expect(fixture.nativeElement.textContent).not.toContain('Lane:');
  });

  it('renders the lane label as an outline accent badge right after the title', () => {
    renderWithLane('  Codex lane  ', request(0));

    const badge: HTMLElement | null = fixture.nativeElement.querySelector(
      '[data-testid="lane-label"]',
    );
    expect(badge).not.toBeNull();
    expect(badge?.hasAttribute('data-ptah-badge')).toBe(true);
    expect(badge?.getAttribute('data-tone')).toBe('accent');
    expect(badge?.getAttribute('data-appearance')).toBe('outline');
    expect(badge?.getAttribute('title')).toBe('Lane: Codex lane');
    expect(badge?.textContent?.replace(/\s+/g, ' ').trim()).toBe(
      'Lane: Codex lane',
    );
    expect(badge?.previousElementSibling?.textContent?.trim()).toBe(
      'Permission',
    );
  });

  it('treats a blank lane label as absent', () => {
    renderWithLane('   ', request(0));

    expect(
      fixture.nativeElement.querySelector('[data-testid="lane-label"]'),
    ).toBeNull();
  });

  it('renders no child badge when the request carries no childLabel (attended session)', () => {
    render(request(0));

    expect(
      fixture.nativeElement.querySelector('[data-testid="child-label"]'),
    ).toBeNull();
  });

  it('renders the childLabel from the request as an outline accent badge', () => {
    render({ ...request(0), childLabel: 'fix (branch)' });

    const badge: HTMLElement | null = fixture.nativeElement.querySelector(
      '[data-testid="child-label"]',
    );
    expect(badge).not.toBeNull();
    expect(badge?.getAttribute('data-tone')).toBe('accent');
    expect(badge?.getAttribute('data-appearance')).toBe('outline');
    expect(badge?.getAttribute('title')).toBe(
      'From child session: fix (branch)',
    );
    expect(badge?.textContent?.replace(/\s+/g, ' ').trim()).toBe(
      'From child session: fix (branch)',
    );
  });

  it('treats a blank childLabel as absent', () => {
    render({ ...request(0), childLabel: '   ' });

    expect(
      fixture.nativeElement.querySelector('[data-testid="child-label"]'),
    ).toBeNull();
  });

  const piRows = (toolName: string, toolInput: Record<string, unknown>) => {
    render({
      id: 'pi-card',
      toolName,
      description: 'Pi tool',
      toolInput: { ...toolInput, chatMode: 'ask' },
      timestamp: 1_000,
      timeoutAt: 0,
    });
    const root = fixture.nativeElement as HTMLElement;
    return Array.from(root.querySelectorAll('dl dt'), (label) => [
      label.textContent?.trim(),
      label.nextElementSibling?.textContent,
    ]);
  };
  const lane = {
    action: 'spawn',
    target: 'codex',
    folder: '/workspace/repo',
    instruction: 'Review changes',
    effectiveMode: 'plan',
    proposedMode: 'plan',
    network: true,
    separateLaneSpending: true,
  };

  it('shows the resolved values of a child start once and in risk order', () => {
    const rows = piRows('session', {
      action: 'start',
      target: 'ptah-pi',
      folder: '/workspace/worktrees/fix-1',
      instruction: 'Investigate failing spec',
      effectiveMode: 'auto-edit',
      network: false,
      separateLaneSpending: true,
      model: 'sonnet',
      options: { model: 'sonnet', effort: 'high' },
    });
    expect(rows).toEqual([
      ['Effective mode', 'auto-edit'],
      ['Model', 'sonnet'],
      ['Folder', '/workspace/worktrees/fix-1'],
      ['Network', 'no'],
      ['Target', 'ptah-pi'],
      ['Separate spending', 'yes'],
      ['Effort', 'high'],
      ['Chat mode', 'ask'],
      ['Action', 'start'],
      ['Instruction', 'Investigate failing spec'],
    ]);
  });

  it('shows the rights note of a Pi file card above its diff', () => {
    const labels = piRows('write', {
      target: '/workspace/repo/.git/config',
      diff: { before: '', after: 'line\n'.repeat(200) },
      rights: 'Git can start programs from this file.',
    }).map(([label]) => label);
    expect(labels[0]).toBe('Rights');
    expect(labels).toContain('Diff');
  });

  it('shows the model, effort, role and files of a lane from its options', () => {
    const rows = piRows('lane', {
      ...lane,
      options: {
        model: 'model-x',
        effort: 'max',
        role: 'reviewer',
        files: ['a.ts', 'b.ts'],
      },
    });
    expect(rows).toEqual(
      expect.arrayContaining([
        ['Model', 'model-x'],
        ['Effort', 'max'],
        ['Role', 'reviewer'],
        ['Files', JSON.stringify(['a.ts', 'b.ts'], null, 2)],
      ]),
    );
    expect(rows).not.toContainEqual(['Model', 'agent default']);
  });

  it('shows the default model of a lane only when the host sends it', () => {
    expect(
      piRows('lane', { ...lane, model: 'agent default', options: {} }),
    ).toContainEqual(['Model', 'agent default']);
    expect(
      piRows('lane', { ...lane, options: {} }).map(([label]) => label),
    ).not.toContain('Model');
  });

  it('invents no model for another input with a chat mode and a spawn action', () => {
    const rows = piRows('mcp__other__spawn', { action: 'spawn', target: 'x' });
    expect(rows.map(([label]) => label)).not.toContain('Model');
  });

  it('keeps the header of another input with a target and a revision', () => {
    render({
      id: 'collision',
      toolName: 'mcp__docs__update',
      description: 'Update docs: page',
      toolInput: {
        chatMode: 'ask',
        target: '/workspace/a/b/c.ts',
        revision: '1',
      },
      timestamp: 1_000,
      timeoutAt: 0,
    });
    const root = fixture.nativeElement as HTMLElement;
    expect(root.textContent).toContain('Update docs: page');
    expect(root.textContent).not.toContain('.../b/c.ts');
  });

  it('hides only the options model that repeats the top-level model', () => {
    const rows = piRows('session', {
      action: 'start',
      model: 'model-z',
      options: { model: 'model-z' },
      configuredAgent: { model: 'model-z' },
    });
    expect(rows.filter(([, text]) => text === 'model-z')).toEqual([
      ['Model', 'model-z'],
      ['Agent model', 'model-z'],
    ]);
    const override = piRows('session', {
      action: 'start',
      model: 'model-z',
      options: { model: 'model-q' },
    });
    expect(override).toEqual(
      expect.arrayContaining([
        ['Model', 'model-z'],
        ['Model', 'model-q'],
      ]),
    );
  });

  it('shows the configured agent of a lane', () => {
    const rows = piRows('lane', {
      ...lane,
      target: 'ptah-cli',
      targetId: 'pc-1',
      configuredAgent: {
        name: 'Reviewer',
        providerId: 'provider-a',
        model: 'model-y',
        credentialSource: 'instance',
      },
    });
    expect(rows).toEqual(
      expect.arrayContaining([
        ['Agent name', 'Reviewer'],
        ['Agent provider', 'provider-a'],
        ['Agent model', 'model-y'],
        ['Agent key', 'instance'],
      ]),
    );
    expect(rows).not.toContainEqual(['Model', 'agent default']);
  });

  it('shows the arguments of a Ptah tool', () => {
    const rows = piRows('ordinary', {
      tool: 'ptah_git_worktree_remove',
      arguments: { path: '/workspace/worktrees/old', force: true },
    });
    expect(rows).toEqual(
      expect.arrayContaining([
        ['Tool', 'ptah_git_worktree_remove'],
        [
          'arguments',
          JSON.stringify(
            { path: '/workspace/worktrees/old', force: true },
            null,
            2,
          ),
        ],
      ]),
    );
  });

  it('shows the full shell command of Pi with its folder and time limit', () => {
    const command = `${'echo ok && '.repeat(20)}rm -rf build`;
    const rows = piRows('shell', {
      command,
      cwd: '/workspace/repo',
      timeout: 120,
    });
    expect(rows[0]).toEqual(['Command', command]);
    expect(rows).toEqual(
      expect.arrayContaining([
        ['Folder', '/workspace/repo'],
        ['Timeout', '120'],
      ]),
    );
  });

  it('shows the Pi write target and diff with a one-time approval', () => {
    render({
      ...request(0),
      sessionId:
        '11111111-1111-4111-8111-111111111111' as PermissionRequest['sessionId'],
      toolName: 'file',
      description: 'Write',
      toolInput: {
        target: '/repo/a.ts',
        diff: { before: '', after: 'hello' },
        chatMode: 'ask',
      },
      canAlwaysAllow: false,
    });
    const root = fixture.nativeElement as HTMLElement;
    const inputs = root.querySelector('dl');
    expect(inputs?.textContent).toContain('/repo/a.ts');
    expect(inputs?.textContent).toContain('hello');
    expect(
      root.querySelector('[aria-label="Allow this request once"]'),
    ).not.toBeNull();
    expect(
      root.querySelector(
        '[aria-label="Always allow this tool in this session"]',
      ),
    ).toBeNull();
  });

  it('says that a written file is new', () => {
    expect(
      piRows('file', { target: '/workspace/new.ts', revision: null }),
    ).toContainEqual(['Revision', 'none']);
  });

  it('shows a separate Host row and full wrapped 2,000-character URL in a scrollable container', () => {
    const longUrl = `https://docs.example.org/path?q=${'a'.repeat(2000)}`;
    expect(longUrl.length).toBeGreaterThan(2000);
    render({
      id: 'pi-fetch',
      toolName: 'ordinary',
      description: 'WebFetch',
      toolInput: {
        url: longUrl,
        chatMode: 'ask',
      },
      timestamp: 1_000,
      timeoutAt: 0,
    });

    const root = fixture.nativeElement as HTMLElement;
    const labels = Array.from(root.querySelectorAll('dl dt'), (el) =>
      el.textContent?.trim(),
    );
    expect(labels).toEqual(['Host', 'URL', 'Chat mode']);
    expect(
      root.querySelector('[data-testid="permission-input-value-host"]')
        ?.textContent,
    ).toBe('docs.example.org');
    const urlValue = root.querySelector(
      '[data-testid="permission-input-value-url"]',
    );
    expect(urlValue?.textContent).toBe(longUrl);
    expect(urlValue?.className).toContain('[overflow-wrap:anywhere]');

    const scrollBox = root.querySelector(
      '[data-testid="permission-input-scroll"]',
    );
    expect(scrollBox?.className).toContain('overflow-y-auto');
    expect(scrollBox?.getAttribute('tabindex')).toBe('0');
    const allowBtn = root.querySelector(
      '[aria-label="Allow this request once"]',
    );
    expect(allowBtn).not.toBeNull();
    expect(scrollBox?.contains(allowBtn)).toBe(false);
  });

  it('shows the operation name and shortened path in the header and reuses ptah-diff-display for Pi file edit cards', () => {
    render({
      id: 'pi-file-edit',
      toolName: 'file',
      description: 'edit',
      toolInput: {
        target: '/workspace/repo/src/app/widget.ts',
        revision: '1:2:3',
        foldersToCreate: ['/workspace/repo/src/app', '/workspace/repo/src'],
        diff: {
          before: 'old line 1\nold line 2',
          after: 'new line 1\nnew line 2',
        },
        chatMode: 'ask',
      },
      timestamp: 1_000,
      timeoutAt: 0,
    });

    const root = fixture.nativeElement as HTMLElement;
    expect(root.textContent).toContain('edit · .../app/widget.ts');
    expect(
      root.querySelector('[data-testid="permission-input-value-target"]')
        ?.textContent,
    ).toBe('/workspace/repo/src/app/widget.ts');
    expect(
      root.querySelector(
        '[data-testid="permission-input-value-foldersToCreate"]',
      )?.textContent,
    ).toBe(
      JSON.stringify(
        ['/workspace/repo/src/app', '/workspace/repo/src'],
        null,
        2,
      ),
    );
    const diffEl = root.querySelector(
      '[data-testid="permission-input-value-diff"] ptah-diff-display',
    );
    expect(diffEl).not.toBeNull();
    expect(
      diffEl?.querySelector('[data-testid="diff-counts"] .sr-only')
        ?.textContent,
    ).toBe('2 lines removed, 2 lines added');
    expect(
      Array.from(diffEl?.querySelectorAll('.diff-code') ?? []).map(
        (el) => el.textContent,
      ),
    ).toEqual(['old line 1', 'old line 2', 'new line 1', 'new line 2']);
    expect(diffEl?.textContent).not.toContain('"before"');
    expect(diffEl?.textContent).not.toContain('\\n');
  });

  it('shows the write operation in the header and added lines in ptah-diff-display for new files', () => {
    render({
      id: 'pi-file-write',
      toolName: 'file',
      description: 'write',
      toolInput: {
        target: '/workspace/repo/src/greeting.ts',
        diff: { before: '', after: 'export const x = 1;\nexport const y = 2;' },
        chatMode: 'ask',
      },
      timestamp: 1_000,
      timeoutAt: 0,
    });

    const root = fixture.nativeElement as HTMLElement;
    expect(root.textContent).toContain('write · .../src/greeting.ts');
    const diffEl = root.querySelector(
      '[data-testid="permission-input-value-diff"] ptah-diff-display',
    );
    expect(diffEl).not.toBeNull();
    expect(
      diffEl?.querySelector('[data-testid="diff-counts"] .sr-only')
        ?.textContent,
    ).toBe('0 lines removed, 2 lines added');
    expect(
      Array.from(diffEl?.querySelectorAll('.diff-code') ?? []).map(
        (el) => el.textContent,
      ),
    ).toEqual(['export const x = 1;', 'export const y = 2;']);
  });

  it('shows arrays and nested objects in full as JSON and binds text safely', () => {
    const payload = '<img src=x onerror=alert(1)>';
    render({
      id: 'nested-card',
      toolName: 'ordinary',
      description: 'CustomTool',
      toolInput: {
        chatMode: 'ask',
        note: payload,
        tags: ['alpha', 42, true],
        nestedObject: { shown: { also: { deep: { hidden: 1 } } } },
        nestedArray: [{ item: 1 }],
      },
      timestamp: 1_000,
      timeoutAt: 0,
    });

    const root = fixture.nativeElement as HTMLElement;
    const noteValue = root.querySelector(
      '[data-testid="permission-input-value-note"]',
    );
    expect(noteValue?.children).toHaveLength(0);
    expect(noteValue?.textContent).toBe(payload);
    expect(
      root.querySelector('[data-testid="permission-input-value-tags"]')
        ?.textContent,
    ).toBe(JSON.stringify(['alpha', 42, true], null, 2));
    expect(
      root.querySelector('[data-testid="permission-input-value-nestedObject"]')
        ?.textContent,
    ).toBe(
      JSON.stringify({ shown: { also: { deep: { hidden: 1 } } } }, null, 2),
    );
    expect(
      root.querySelector('[data-testid="permission-input-value-nestedArray"]')
        ?.textContent,
    ).toBe(JSON.stringify([{ item: 1 }], null, 2));
  });

  it('keeps a nested null model and a literal dotted key', () => {
    const rows = piRows('ordinary', {
      model: 'none',
      options: { model: null },
      'options.model': 'none',
    });
    expect(rows.filter(([, text]) => text === 'none')).toHaveLength(3);
    const keys = Array.from(
      fixture.nativeElement.querySelectorAll(
        '[data-testid^="permission-input-value-"]',
      ),
      (el: Element) => el.getAttribute('data-testid'),
    );
    expect(new Set(keys).size).toBe(keys.length);
  });

  it('labels a host taken from the URL apart from a host field', () => {
    const rows = piRows('ordinary', {
      host: 'proxy.example',
      url: 'https://docs.example/',
    });
    expect(rows).toEqual(
      expect.arrayContaining([
        ['Host', 'proxy.example'],
        ['URL host', 'docs.example'],
      ]),
    );
    const keys = Array.from(
      fixture.nativeElement.querySelectorAll(
        '[data-testid^="permission-input-value-"]',
      ),
      (el: Element) => el.getAttribute('data-testid'),
    );
    expect(new Set(keys).size).toBe(keys.length);
  });

  it('keeps the carriage return of a CRLF line end in a Pi shell command', () => {
    piRows('shell', { command: 'echo safe\r\nrm -rf build' });
    const value = fixture.nativeElement.querySelector(
      '[data-testid="permission-input-value-command"]',
    );
    const marker = value?.querySelector('[data-hidden-character]');
    expect(marker?.textContent).toBe('U+000D');
    expect(value?.textContent).toContain('U+000D\nrm -rf build');
  });

  it('keeps CRLF and hidden characters visible in ptah-diff-display for Pi diffs without innerHTML', () => {
    const htmlPayload = '<img src=x onerror=alert(1)>\u200B';
    piRows('file', {
      target: '/workspace/a.txt',
      diff: { before: 'a\r\nb', after: `${htmlPayload}\nc` },
    });
    const diffEl = fixture.nativeElement.querySelector(
      '[data-testid="permission-input-value-diff"] ptah-diff-display',
    );
    const removed = diffEl?.querySelectorAll(
      '[data-kind="removed"] .diff-code',
    );
    const added = diffEl?.querySelectorAll('[data-kind="added"] .diff-code');
    expect(
      removed?.[0]?.querySelector('[data-hidden-character]')?.textContent,
    ).toBe('U+000D');
    expect(removed?.[0]?.textContent).toBe('aU+000D');
    expect(removed?.[1]?.textContent).toBe('b');
    expect(
      added?.[0]?.querySelector('[data-hidden-character]')?.textContent,
    ).toBe('U+200B');
    expect(added?.[0]?.querySelector('img')).toBeNull();
    expect(added?.[0]?.textContent).toBe('<img src=x onerror=alert(1)>U+200B');
    expect(added?.[1]?.textContent).toBe('c');
    expect(
      fixture.nativeElement.querySelector(
        '[data-testid="permission-input-hidden-hint"]',
      ),
    ).not.toBeNull();
  });

  it('keeps non-Pi shortened headers unchanged without a show-full toggle or full-text title', () => {
    const longCommand =
      'echo "very safe prefix" && rm -rf /tmp/some-hidden-tail-argument-to-check';
    render({
      id: 'claude-bash',
      toolName: 'Bash',
      description: 'Run command',
      toolInput: { command: longCommand },
      timestamp: 1_000,
      timeoutAt: 0,
    });
    const root = fixture.nativeElement as HTMLElement;
    const headerSpan = root.querySelector('span[title]') as HTMLElement;
    expect(headerSpan.getAttribute('title')).toBe(
      'echo "very safe prefix" && rm -rf /tmp/s...',
    );
    expect(
      root.querySelector('[data-testid="toggle-full-header-text"]'),
    ).toBeNull();
    expect(
      root.querySelector('[data-testid="permission-full-text-details"]'),
    ).toBeNull();
  });

  it('shows full untruncated target and command in Pi card title and input region without a show-full toggle', () => {
    const longTarget = '/workspace/a/b/c/d/very-long-target-file.ts';
    render({
      id: 'pi-file-title',
      toolName: 'file',
      description: 'edit',
      toolInput: { target: longTarget, chatMode: 'ask' },
      timestamp: 1_000,
      timeoutAt: 0,
    });
    const root = fixture.nativeElement as HTMLElement;
    const headerSpan = root.querySelector('span[title]') as HTMLElement;
    expect(headerSpan.getAttribute('title')).toBe(`edit: ${longTarget}`);
    expect(
      root.querySelector('[data-testid="toggle-full-header-text"]'),
    ).toBeNull();
    expect(
      root.querySelector('[data-testid="permission-input-value-target"]')
        ?.textContent,
    ).toBe(longTarget);
  });

  it('uses a single scroll region for Pi diffs with a scroll hint when overflowing', () => {
    const inputScrollSpy = jest
      .spyOn(HTMLElement.prototype, 'scrollHeight', 'get')
      .mockImplementation(function (this: HTMLElement) {
        return this.getAttribute('data-testid') === 'permission-input-scroll'
          ? 400
          : 100;
      });
    const inputClientSpy = jest
      .spyOn(HTMLElement.prototype, 'clientHeight', 'get')
      .mockImplementation(function (this: HTMLElement) {
        return this.getAttribute('data-testid') === 'permission-input-scroll'
          ? 200
          : 100;
      });
    try {
      render({
        id: 'pi-diff-single-scroll',
        toolName: 'file',
        description: 'edit',
        toolInput: {
          target: '/workspace/repo/src/app.ts',
          diff: { before: 'old\n'.repeat(40), after: 'new\n'.repeat(40) },
          chatMode: 'ask',
        },
        timestamp: 1_000,
        timeoutAt: 0,
      });
      const root = fixture.nativeElement as HTMLElement;
      const inputScroll = root.querySelector(
        '[data-testid="permission-input-scroll"]',
      ) as HTMLElement | null;
      const diffContainer = root.querySelector(
        'ptah-diff-display .diff-container',
      ) as HTMLElement | null;
      expect(inputScroll?.classList).toContain('max-h-96');
      expect(inputScroll?.classList).not.toContain('max-h-64');
      expect(inputScroll?.classList).toContain('overflow-y-auto');
      expect(diffContainer).not.toBeNull();
      expect(diffContainer?.classList).not.toContain('max-h-64');
      expect(diffContainer?.classList).not.toContain('overflow-y-auto');
      expect(diffContainer?.getAttribute('tabindex')).toBeNull();
      expect(
        root.querySelector('[data-testid="permission-input-scroll-hint"]')
          ?.textContent,
      ).toContain('Scroll to read all tool inputs.');
      expect(root.querySelector('[data-testid="diff-scroll-hint"]')).toBeNull();
    } finally {
      inputScrollSpy.mockRestore();
      inputClientSpy.mockRestore();
    }
  });

  it('announces only the header of a Pi card and labels the input region', () => {
    piRows('shell', { command: 'ls' });
    const root = fixture.nativeElement as HTMLElement;
    const card = root.firstElementChild as HTMLElement;
    expect(card.getAttribute('role')).toBe('group');
    expect(card.getAttribute('aria-label')).toBe('Permission request');
    const alerts = root.querySelectorAll('[role="alert"]');
    expect(alerts).toHaveLength(1);
    expect(
      alerts[0].querySelector('[data-testid="permission-input-details"]'),
    ).toBeNull();
    expect(
      root.querySelector('[aria-label="Proposed tool inputs"]'),
    ).not.toBeNull();
  });

  it('keeps Claude cards matching known shapes unchanged without rendering a details list', () => {
    render({
      id: 'claude-edit',
      toolName: 'Edit',
      description: 'Edit file',
      toolInput: {
        file_path: '/workspace/repo/src/example.ts',
        old_string: 'const a = 1;',
        new_string: 'const a = 2;',
      },
      timestamp: 1_000,
      timeoutAt: 0,
    });

    const root = fixture.nativeElement as HTMLElement;
    expect(root.textContent).toContain('.../src/example.ts');
    expect(
      root.querySelector('[data-testid="permission-input-details"]'),
    ).toBeNull();
    expect(root.querySelector('dl')).toBeNull();
  });

  it('does not add input details to a card of another provider with an unknown shape', () => {
    render({
      id: 'mcp-card',
      toolName: 'mcp__docs__search',
      description: 'Search the docs',
      toolInput: { query: 'signals', target: '/workspace/a.ts', revision: '1' },
      timestamp: 1_000,
      timeoutAt: 0,
    });

    const root = fixture.nativeElement as HTMLElement;
    expect(
      root.querySelector('[data-testid="permission-input-details"]'),
    ).toBeNull();
    expect(root.textContent).not.toContain('a.ts');
  });

  it('wraps the header target at narrow widths instead of truncating the filename and avoids duplicate Diff labels', () => {
    render({
      id: 'pi-narrow-long-edit',
      toolName: 'file',
      description: 'edit',
      toolInput: {
        target:
          '/tmp/demo-workspace/packages/very-long/with-many-segments/configuration-values.service.implementation.ts',
        diff: {
          before: 'const a = 1;\n',
          after: 'const a = 2;\n',
        },
        chatMode: 'ask',
      },
      timestamp: 1_000,
      timeoutAt: 0,
    });

    const root = fixture.nativeElement as HTMLElement;
    const card = root.firstElementChild as HTMLElement;
    expect(card.className).toContain('[container-type:inline-size]');
    const headerDesc = root.querySelector('span[title]') as HTMLElement;
    expect(headerDesc.className).not.toContain('truncate');
    expect(headerDesc.className).toContain('[overflow-wrap:anywhere]');
    expect(headerDesc.className).toContain(
      '[@container(max-width:480px)]:basis-full',
    );
    expect(headerDesc.textContent?.trim()).toContain(
      'configuration-values.service.implementation.ts',
    );

    const diffDt = root.querySelector(
      '[data-testid="permission-input-row-diff"] dt',
    );
    expect(diffDt?.classList).toContain('sr-only');
    const diffLabel = root.querySelector(
      '[data-testid="permission-input-value-diff"] [data-testid="diff-label"]',
    );
    expect(diffLabel?.textContent?.trim()).toBe('Diff');
  });

  it('keeps max-h-64 on non-diff Pi input cards while giving diff cards max-h-96', () => {
    render({
      id: 'pi-non-diff',
      toolName: 'shell',
      description: 'Run command',
      toolInput: {
        command: 'echo ok && '.repeat(30),
        chatMode: 'ask',
      },
      timestamp: 1_000,
      timeoutAt: 0,
    });

    const nonDiffScroll = (fixture.nativeElement as HTMLElement).querySelector(
      '[data-testid="permission-input-scroll"]',
    );
    expect(nonDiffScroll?.classList).toContain('max-h-64');
    expect(nonDiffScroll?.classList).not.toContain('max-h-96');
  });
});
