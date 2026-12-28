import {
  ChangeDetectionStrategy,
  Component,
  provideZonelessChangeDetection,
  signal,
} from '@angular/core';
import { TestBed } from '@angular/core/testing';
import type { GithubOperationSnapshot } from '@ptah-extension/shared';
import { GitAccessPanelComponent } from './git-access-panel.component';
import { OperationPanelComponent } from './operation-panel.component';

const operationFixture: GithubOperationSnapshot = {
  operationId: 'operation-fixture',
  kind: 'clone',
  state: 'running',
  stage: 'resolve',
  repository: { owner: 'sample', name: 'app' },
  childPath: '/projects/app',
  opened: false,
  access: 'not-checked',
};

@Component({
  standalone: true,
  imports: [OperationPanelComponent, GitAccessPanelComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <ptah-operation-panel [operation]="operation()">
      <ptah-git-access-panel
        [state]="operation().access"
        repository="sample/app"
        [path]="operation().childPath"
      />
    </ptah-operation-panel>
  `,
})
class NestedHostComponent {
  public readonly operation = signal(operationFixture);
}

describe('OperationPanelComponent', () => {
  beforeEach(() =>
    TestBed.configureTestingModule({
      imports: [OperationPanelComponent, NestedHostComponent],
      providers: [provideZonelessChangeDetection()],
    }),
  );
  const remote = { url: 'https://github.com/sample/app', createdByPtah: true };
  const labels = (element: HTMLElement) =>
    Array.from(element.querySelectorAll('.actions button')).map((button) =>
      button.textContent?.trim(),
    );
  const live = (element: HTMLElement) =>
    Array.from(element.querySelectorAll('[role="status"], [role="alert"]')).map(
      (node) => node.textContent?.trim(),
    );
  function render(
    patch: Partial<GithubOperationSnapshot> = {},
    inputs: Record<string, unknown> = {},
  ) {
    const fixture = TestBed.createComponent(OperationPanelComponent);
    const operation = { ...operationFixture, ...patch };
    fixture.componentRef.setInput('operation', operation);
    for (const [name, value] of Object.entries(inputs))
      fixture.componentRef.setInput(name, value);
    fixture.detectChanges();
    return { fixture, element: fixture.nativeElement as HTMLElement };
  }
  it.each<[Partial<GithubOperationSnapshot>, string, string[]]>([
    [{ stage: 'resolve' }, 'Check repository', ['Cancel']],
    [{ kind: 'create', stage: 'create' }, 'Create on GitHub', ['Cancel']],
    [{ stage: 'clone' }, 'Clone', ['Cancel']],
    [{ state: 'cancelling' }, 'Stopping...', []],
    [
      { state: 'stop-failed', retainedPath: '/projects/kept' },
      'Work may still be running in /projects/kept.',
      ['Try to stop again'],
    ],
    [
      { state: 'cancelled' },
      'Nothing was written to /projects/app.',
      ['Clone again'],
    ],
    [
      { state: 'cancelled', retainedPath: '/projects/kept' },
      'Some files are still in',
      ['Choose another place', 'Show folder'],
    ],
    [
      { state: 'failed', failure: { code: 'target-exists' } },
      'Ptah did not change /projects/app.',
      ['Choose another place', 'Open that folder'],
    ],
    [
      { state: 'failed', failure: { code: 'no-access' } },
      "Can't access sample/app.",
      ['Change repository', 'Sign in again'],
    ],
    [
      { state: 'failed', failure: { code: 'disk-full' } },
      'Not enough disk space. Nothing is left in',
      ['Choose another place'],
    ],
    [
      {
        state: 'failed',
        failure: { code: 'disk-full' },
        retainedPath: '/projects/kept',
      },
      'Some files are still in',
      ['Choose another place'],
    ],
    [
      { state: 'succeeded' },
      'Copied, not open',
      ['Open it', 'Leave it for now'],
    ],
    [{ state: 'succeeded', opened: true }, 'app is open', []],
    [
      { state: 'succeeded', opened: true, empty: true },
      'Empty repository. Git worktrees need a first commit.',
      [],
    ],
    [
      { state: 'unconfirmed' },
      'may exist on GitHub.',
      ['Check GitHub', 'Leave it for now'],
    ],
    [
      { state: 'unconfirmed', createCheck: 'unknown' },
      'may exist on GitHub.',
      ['Check GitHub', 'Leave it for now'],
    ],
    [
      { state: 'unconfirmed', createCheck: 'namesake' },
      "exists, but Ptah can't tell if it made it.",
      ['View on GitHub', 'Clone it instead', 'Leave it for now'],
    ],
    [
      { state: 'unconfirmed', createCheck: 'retry-allowed', retryId: 'grant' },
      'You can create it again.',
      ['Back to the form'],
    ],
    [
      { state: 'unconfirmed', createCheck: 'retry-allowed' },
      'may exist on GitHub.',
      ['Check GitHub', 'Leave it for now'],
    ],
    [
      { state: 'unconfirmed', createCheck: 'created', remote },
      'The copy did not start. Ptah will not create it again.',
      ['Clone again', 'View on GitHub', 'Leave it for now'],
    ],
    [
      { state: 'failed', failure: { code: 'clone-failed' }, remote },
      'On GitHub, not on this computer',
      ['Clone again', 'View on GitHub', 'Leave it for now'],
    ],
    [
      { state: 'failed', failure: { code: 'network' } },
      'sample/app was not copied. Ptah could not reach GitHub.',
      ['Clone again', 'Change repository'],
    ],
    [
      { state: 'failed', failure: { code: 'path-too-long' } },
      'The path is too long.',
      ['Choose another place'],
    ],
    [
      { state: 'failed', failure: { code: 'clone-failed' } },
      'Check the repository and choose another place',
      ['Change repository', 'Choose another place'],
    ],
  ])('renders work result %j', (patch, text, actions) => {
    const { element } = render(patch);
    expect(element.textContent).toContain(text);
    expect(element.textContent).toContain('sample/app');
    expect(element.textContent).toContain('/projects/app');
    expect(labels(element)).toEqual(actions);
    expect(element.textContent).not.toContain('Continue');
    if (patch.retainedPath)
      expect(element.textContent).toContain(patch.retainedPath);
  });
  it('offers Open again after failed activation, retains old folder and never repeats a copy', () => {
    const { fixture, element } = render({ state: 'succeeded' });
    fixture.componentRef.setInput('openFailed', true);
    fixture.componentRef.setInput('currentFolder', 'old-folder');
    fixture.detectChanges();
    expect(element.textContent).toContain('old-folder is still open.');
    expect(element.textContent).toContain('Open again');
    const action = jest.fn();
    fixture.componentInstance.action.subscribe(action);
    element.querySelector('button')?.click();
    expect(action).toHaveBeenCalledWith('open');
    expect(element.textContent).not.toContain('Clone again');
  });
  it('shows Open progress without a second action and indeterminate progress only', () => {
    const { fixture, element } = render({ state: 'succeeded' });
    fixture.componentRef.setInput('opening', true);
    fixture.detectChanges();
    expect(element.textContent).toContain('Opening /projects/app...');
    expect(
      element
        .querySelector('[role="progressbar"]')
        ?.hasAttribute('aria-valuenow'),
    ).toBe(false);
    expect(element.querySelector('button')).toBeNull();
    expect(element.querySelector('.stages')?.textContent).toContain(
      'Open, in progress',
    );
  });
  it.each<[Partial<GithubOperationSnapshot>, string[]]>([
    [
      { kind: 'create', stage: 'create' },
      ['Create on GitHub, in progress', 'Clone, waiting', 'Open, waiting'],
    ],
    [
      { stage: 'clone' },
      ['Check repository, done', 'Clone, in progress', 'Open, waiting'],
    ],
  ])(
    'names the running work and shows the approved stages %j',
    (patch, stages) => {
      const { element } = render(patch);
      const verb = patch.kind === 'create' ? 'Creating' : 'Cloning';
      expect(element.querySelector('h2')?.textContent?.trim()).toBe(
        `${verb} sample/app`,
      );
      expect(
        Array.from(element.querySelectorAll('.stages li')).map((item) =>
          item.textContent?.trim(),
        ),
      ).toEqual(stages);
      expect(live(element)).toEqual([
        stages.find((s) => s.includes('progress'))?.split(',')[0],
      ]);
      expect(element.querySelector('button')?.getAttribute('aria-label')).toBe(
        `Cancel ${verb.toLowerCase()} app`,
      );
    },
  );
  it('names the path of work that did not stop, only when files can be there', () => {
    expect(
      render({ state: 'stop-failed', stage: 'clone' }).element.textContent,
    ).toContain('Work may still be running in /projects/app.');
    expect(render({ state: 'stop-failed' }).element.textContent).toContain(
      'Work may still be running.',
    );
  });
  it.each<[Partial<GithubOperationSnapshot>, string, string[]]>([
    [{ state: 'cancelled' }, 'The copy was cancelled.', ['Clone again']],
    [
      { state: 'cancelled', retainedPath: '/projects/kept' },
      'Some files are still in /projects/kept.',
      ['Clone again', 'Show folder'],
    ],
    [
      { state: 'failed', failure: { code: 'disk-full' } },
      'Not enough disk space.',
      ['Clone again'],
    ],
    [
      {
        state: 'failed',
        failure: { code: 'target-exists', childPath: '/projects/app' },
      },
      'Ptah did not change /projects/app.',
      [],
    ],
    [
      {
        state: 'failed',
        kind: 'clone-created',
        failure: { code: 'no-access' },
      },
      "Can't access sample/app.",
      ['Sign in again', 'Clone again'],
    ],
  ])('keeps the proven remote for %j', (patch, reason, extra) => {
    const { element } = render({ kind: 'create', remote, ...patch });
    expect(element.textContent).toContain('sample/app was created.');
    expect(element.textContent).toContain(reason);
    expect(element.textContent).toContain('Ptah will not create it again.');
    expect(element.textContent).not.toContain('Nothing was written');
    expect(labels(element).sort()).toEqual(
      [...extra, 'View on GitHub', 'Leave it for now'].sort(),
    );
  });
  it('needs a folder for a clone after creation and names the visibility only when known', () => {
    const patch = {
      kind: 'create',
      state: 'failed',
      failure: { code: 'target-exists' },
      remote,
    } as const;
    const { fixture, element } = render(patch);
    const save = () => element.querySelector('.save-in');
    expect(save()?.textContent).toContain('Choose folder');
    expect(labels(element)).not.toContain('Clone again');
    const action = jest.fn();
    fixture.componentInstance.action.subscribe(action);
    save()?.querySelector('button')?.click();
    expect(action).toHaveBeenCalledWith('choose-place');
    fixture.componentRef.setInput('savePath', '/other/app');
    fixture.componentRef.setInput('visibility', 'private');
    fixture.detectChanges();
    expect(save()?.querySelector('code')?.title).toBe('/other/app');
    expect(labels(element)[0]).toBe('Clone again');
    expect(element.textContent).toContain('sample/app was created (private).');
  });
  it.each(['clone', 'create', 'clone-created'] as const)(
    'shows the new name and path of a changed target for %s',
    (kind) => {
      const { element } = render({
        kind,
        state: 'failed',
        ...(kind === 'clone-created' ? { remote } : {}),
        failure: {
          code: 'target-changed',
          repository: { owner: 'Sample', name: 'App' },
          childPath: '/projects/App',
        },
      });
      expect(element.textContent).toContain(
        'The target changed to Sample/App in /projects/App. Nothing was copied.',
      );
      expect(element.textContent).not.toContain('already exists');
      expect(labels(element)[0]).toBe('Review the new target');
      expect(labels(element)).not.toContain('Open that folder');
      expect(labels(element)).not.toContain('Clone again');
      expect(element.textContent?.includes('was created.')).toBe(
        kind === 'clone-created',
      );
      expect(
        element.textContent?.includes('Ptah will not create it again.'),
      ).toBe(kind === 'clone-created');
    },
  );
  it.each<[Partial<GithubOperationSnapshot>, string]>([
    [{ state: 'cancelled' }, 'Nothing was written to /projects/app.'],
    [
      { state: 'failed', failure: { code: 'name-taken' } },
      'You already have a repository with this name.',
    ],
    [
      { state: 'failed', failure: { code: 'owner-denied' } },
      "You can't create repositories in this organization.",
    ],
    [
      { state: 'failed', failure: { code: 'visibility-forbidden' } },
      'This organization does not allow public repositories.',
    ],
    [
      { state: 'failed', failure: { code: 'create-rejected' } },
      'Ptah did not create sample/app on GitHub.',
    ],
    [
      { state: 'failed', failure: { code: 'network' } },
      'Ptah could not reach GitHub.',
    ],
  ])(
    'never claims or offers a copy when creation ended before GitHub %j',
    (patch, text) => {
      const { element } = render({ kind: 'create', ...patch });
      expect(element.textContent).toContain(text);
      expect(element.textContent).not.toContain('Clone');
      expect(element.textContent).not.toContain('copy failed');
      expect(labels(element)).toEqual(['Back to the form']);
    },
  );
  it('separates the copy from the folder that was already there', () => {
    const { fixture, element } = render({
      state: 'failed',
      failure: { code: 'target-exists', childPath: '/projects/App' },
    });
    expect(element.textContent).toContain('Ptah did not change /projects/App.');
    const action = jest.fn();
    fixture.componentInstance.action.subscribe(action);
    element
      .querySelector<HTMLButtonElement>('[data-action="open-existing"]')
      ?.click();
    expect(action.mock.calls).toEqual([['open-existing']]);
  });
  it.each<[Partial<GithubOperationSnapshot>, string, string[]]>([
    [
      { state: 'running' },
      'Cloning sample/app. It will not open by itself.',
      ['Cancel'],
    ],
    [
      { state: 'succeeded' },
      'sample/app is copied to /projects/app. It is not open.',
      ['Open it', 'Dismiss'],
    ],
    [
      { state: 'cancelled', retainedPath: '/projects/kept' },
      'sample/app was not fully copied to /projects/app. Some files are still in /projects/kept.',
      ['Review', 'Dismiss'],
    ],
    [
      { state: 'failed' },
      'sample/app was not copied to /projects/app.',
      ['Review', 'Dismiss'],
    ],
    [
      { kind: 'create', state: 'failed' },
      'Ptah did not create sample/app.',
      ['Review', 'Dismiss'],
    ],
    [
      { kind: 'create', state: 'failed', remote },
      'sample/app is on GitHub, not copied to /projects/app.',
      ['Review', 'Dismiss'],
    ],
    [
      { kind: 'create', state: 'unconfirmed' },
      'sample/app may exist on GitHub. Ptah could not confirm it. Chosen folder: /projects/app.',
      ['Review', 'Dismiss'],
    ],
  ])(
    'states only the proven result when deferred %j',
    (patch, text, actions) => {
      const { element } = render(patch, { deferred: true });
      expect(live(element)).toEqual([text]);
      expect(labels(element)).toEqual(actions);
    },
  );
  it.each(['verified', 'read-only', 'empty', 'declined'] as const)(
    'does not call an opened repository "not open" when deferred: %s',
    (access) => {
      const { element } = render(
        { state: 'succeeded', opened: true, access },
        { deferred: true },
      );
      expect(live(element)).toEqual([
        'sample/app was copied to /projects/app and opened.',
      ]);
      expect(labels(element)).toEqual(['Review', 'Dismiss']);
    },
  );
  it('blocks only the actions that a busy host refuses and keeps them focusable', async () => {
    const { fixture, element } = render(
      { state: 'failed', failure: { code: 'clone-failed' }, remote },
      { busy: true },
    );
    await fixture.whenStable();
    const action = jest.fn();
    fixture.componentInstance.action.subscribe(action);
    const clone = element.querySelector<HTMLButtonElement>(
      '[data-action="clone-again"]',
    );
    expect(clone?.disabled).toBe(false);
    expect(clone?.getAttribute('aria-disabled')).toBe('true');
    clone?.click();
    element
      .querySelector<HTMLButtonElement>('[data-action="view-github"]')
      ?.click();
    expect(action.mock.calls).toEqual([['view-github']]);
  });
  it('announces a refused request without a repeat of the result', () => {
    const { element } = render(
      { state: 'succeeded' },
      { refusal: 'Synthetic refusal.' },
    );
    expect(live(element)).toEqual([
      'The files are in /projects/app.',
      'Synthetic refusal.',
    ]);
  });
  it('moves the focus to the heading, a named action or the first action', async () => {
    const { fixture, element } = render({ state: 'succeeded' });
    document.body.append(element);
    try {
      fixture.componentInstance.focusAction('leave');
      await fixture.whenStable();
      expect(document.activeElement?.textContent).toContain('Leave it for now');
      fixture.componentInstance.focusAction('cancel');
      await fixture.whenStable();
      expect(document.activeElement?.textContent).toContain('Open it');
      fixture.componentInstance.focusHeading();
      await fixture.whenStable();
      expect(document.activeElement).toBe(element.querySelector('h2'));
    } finally {
      element.remove();
    }
  });
  it.each<[Partial<GithubOperationSnapshot>, string]>([
    [{ access: 'checking' }, 'Checking Git access...'],
    [
      { access: 'empty', empty: true },
      'Empty repository. Git worktrees need a first commit.',
    ],
  ])(
    'gives one announcement with the Git access panel inside %j',
    (patch, text) => {
      const fixture = TestBed.createComponent(NestedHostComponent);
      fixture.componentInstance.operation.set({
        ...operationFixture,
        state: 'succeeded',
        opened: true,
        ...patch,
      });
      fixture.detectChanges();
      const element: HTMLElement = fixture.nativeElement;
      expect(live(element)).toEqual([text]);
      expect(element.textContent?.split(text)).toHaveLength(2);
      // Without an opened repository there is no Git access result to show.
      fixture.componentInstance.operation.set({
        ...operationFixture,
        state: 'succeeded',
      });
      fixture.detectChanges();
      expect(live(element)).toEqual(['The files are in /projects/app.']);
    },
  );
  it('retains long paths and gives two instances unique heading IDs and action names', () => {
    const longPath = '/projects/' + 'segment/'.repeat(100);
    const a = render({ childPath: longPath }).element;
    const b = render({
      repository: { owner: 'sample', name: 'other' },
    }).element;
    expect(a.querySelector('code')?.title).toBe(longPath);
    expect(a.querySelector('h2')?.id).not.toBe(b.querySelector('h2')?.id);
    expect(a.querySelector('button')?.getAttribute('aria-label')).not.toBe(
      b.querySelector('button')?.getAttribute('aria-label'),
    );
  });
  it.each([
    'not-checked',
    'checking',
    'needs-setup',
    'inconclusive',
    'foreign-helper',
  ] as const)(
    'does not dismiss deferred unresolved Git access: %s',
    (access) => {
      const { fixture, element } = render({
        state: 'succeeded',
        opened: true,
        access,
      });
      fixture.componentRef.setInput('deferred', true);
      fixture.detectChanges();
      expect(live(element)).toEqual([
        'sample/app in /projects/app: Git access is not settled.',
      ]);
      expect(element.textContent).toContain('Review');
      expect(element.textContent).not.toContain('Dismiss');
    },
  );
});
