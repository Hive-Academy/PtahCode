import { provideZonelessChangeDetection } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import type {
  GithubCliInstallState,
  GithubReadiness,
  GithubSignInState,
} from '@ptah-extension/shared';
import { GithubSetupPanelComponent } from './github-setup-panel.component';

const ready = (
  git: GithubReadiness['git']['state'] = 'ready',
  cli: GithubReadiness['cli']['state'] = 'ready',
  account: GithubReadiness['account'] = { state: 'signed-out' },
): GithubReadiness => ({
  accountGeneration: 1,
  checkedAt: '2026-12-23T00:00:00Z',
  git: { state: git },
  cli: { state: cli, installSupported: true },
  account,
});

describe('GithubSetupPanelComponent', () => {
  beforeEach(() =>
    TestBed.configureTestingModule({
      imports: [GithubSetupPanelComponent],
      providers: [provideZonelessChangeDetection()],
    }),
  );
  const labels = (element: HTMLElement) =>
    Array.from(element.querySelectorAll('.actions button')).map((button) =>
      button.textContent?.trim(),
    );
  const live = (element: HTMLElement) =>
    Array.from(element.querySelectorAll('[role="status"], [role="alert"]')).map(
      (node) => node.textContent?.trim(),
    );
  function render(readiness: GithubReadiness | null = ready()) {
    const fixture = TestBed.createComponent(GithubSetupPanelComponent);
    fixture.componentRef.setInput('readiness', readiness);
    fixture.detectChanges();
    return { fixture, element: fixture.nativeElement as HTMLElement };
  }
  const states: GithubReadiness['git']['state'][] = [
    'ready',
    'missing',
    'too-old',
    'check-failed',
  ];
  const accounts: GithubReadiness['account'][] = [
    { state: 'signed-out' },
    { state: 'check-failed' },
    { state: 'not-checked' },
    { state: 'signed-in', login: 'sample-user', storage: 'system' },
  ];
  it.each(
    states.flatMap((git) =>
      states.flatMap((cli) =>
        accounts.map((account) => ({ git, cli, account })),
      ),
    ),
  )(
    'keeps Git independent for $git / $cli / $account.state',
    ({ git, cli, account }) => {
      const { element } = render(ready(git, cli, account));
      const gitMessage = {
        ready: null,
        missing: 'Git is not installed.',
        'too-old': 'Your Git is too old.',
        'check-failed': 'Ptah could not check Git.',
      }[git];
      if (gitMessage) {
        expect(element.textContent).toContain(gitMessage);
        expect(element.textContent).toContain(
          'Opening a folder works without it.',
        );
      }
      const cliMessage = {
        missing: 'GitHub CLI is not installed.',
        'too-old': 'Your GitHub CLI is too old.',
        'check-failed': 'This does not mean you are signed out.',
        ready:
          account.state === 'signed-in'
            ? 'Signed in as sample-user'
            : account.state === 'signed-out'
              ? 'Sign in to see your repositories.'
              : 'This does not mean you are signed out.',
      }[cli];
      expect(element.textContent).toContain(cliMessage);
      const again = 'Check again';
      const gitActions = {
        ready: [],
        missing: ['Get Git', again],
        'too-old': ['Update Git', again],
        'check-failed': [again],
      }[git];
      const cliActions = {
        missing: ['Install GitHub CLI'],
        'too-old': ['Update GitHub CLI', again],
        'check-failed': [again],
        ready:
          account.state === 'signed-in'
            ? []
            : account.state === 'signed-out'
              ? ['Sign in to GitHub']
              : [again],
      }[cli];
      expect(labels(element)).toEqual([...gitActions, ...cliActions]);
      // One change of the readiness gives one announcement.
      expect(live(element)).toHaveLength(1);
      expect(live(element)[0]).toContain(cliMessage);
      if (gitMessage) expect(live(element)[0]).toContain(gitMessage);
      const primary = Array.from(element.querySelectorAll('.btn-primary')).map(
        (button) => button.textContent?.trim(),
      );
      expect(primary).toEqual(
        cliActions.length
          ? [cliActions[0]]
          : gitActions.length > 1
            ? [gitActions[0]]
            : [],
      );
    },
  );
  it('shows initial checking and emits cancel without services', () => {
    const { fixture, element } = render(null);
    expect(element.textContent).toContain('Checking Git and GitHub CLI...');
    const action = jest.fn();
    fixture.componentInstance.action.subscribe(action);
    element.querySelector('button')?.click();
    expect(action).toHaveBeenCalledWith('cancel-check');
    expect(
      element
        .querySelector('[role="progressbar"]')
        ?.hasAttribute('aria-valuenow'),
    ).toBe(false);
  });
  it.each(['system', 'plain-text', 'unknown'] as const)(
    'puts %s storage consequences before Sign in',
    (storage) => {
      const { fixture, element } = render();
      fixture.componentRef.setInput('signInStorage', storage);
      fixture.detectChanges();
      const notice = element.querySelector('.storage');
      const button = Array.from(element.querySelectorAll('button')).find((b) =>
        b.textContent?.includes('Sign in to GitHub'),
      );
      expect(
        (notice?.compareDocumentPosition(button ?? element) ?? 0) &
          Node.DOCUMENT_POSITION_FOLLOWING,
      ).toBeTruthy();
      if (storage !== 'system')
        expect(notice?.textContent).toContain('plain text file');
    },
  );
  it.each<['system' | 'plain-text' | 'unknown', string]>([
    ['system', 'Saved in your system credential store'],
    ['plain-text', 'GitHub CLI saved your sign-in in a plain text file.'],
    ['unknown', "Couldn't verify where GitHub CLI saved your sign-in."],
  ])(
    'reports signed-in %s storage and sign-out where needed',
    (storage, text) => {
      const { element } = render(
        ready('ready', 'ready', {
          state: 'signed-in',
          login: 'sample-user',
          storage,
        }),
      );
      expect(element.textContent).toContain(text);
      expect(element.textContent?.includes('Sign out')).toBe(
        storage !== 'system',
      );
    },
  );
  it.each<[GithubCliInstallState['state'], string]>([
    ['running', 'Installing GitHub CLI...'],
    ['cancelling', 'Stopping GitHub CLI installation...'],
    ['stop-failed', 'Try to stop again'],
    ['succeeded', 'Sign in to see your repositories.'],
    ['cancelled', 'Sign in to see your repositories.'],
  ])('renders installation %s', (state, text) => {
    const { fixture, element } = render();
    fixture.componentRef.setInput('install', {
      installId: 'fixture',
      state,
      stage: 'download',
    } satisfies GithubCliInstallState);
    fixture.detectChanges();
    expect(element.textContent).toContain(text);
  });
  it.each<[NonNullable<GithubCliInstallState['error']>, string]>([
    ['download', 'The download failed.'],
    ['integrity', 'Nothing was installed.'],
    ['extract', 'could not be extracted'],
    ['policy-blocked', 'blocked by a system policy'],
    ['network', 'network interrupted'],
    ['not-found-after-install', 'installed but not found'],
    ['unsupported-platform', 'not available on this computer'],
  ])('reports install failure %s until GitHub CLI is ready', (error, text) => {
    const { fixture, element } = render(ready('ready', 'missing'));
    fixture.componentRef.setInput('install', {
      installId: 'fixture',
      state: 'failed',
      stage: 'verify',
      error,
    } satisfies GithubCliInstallState);
    fixture.detectChanges();
    expect(element.textContent).toContain(text);
    expect(element.textContent).toContain('Do it myself');
    expect(labels(element)).toEqual([
      error === 'unsupported-platform' ? 'Check again' : 'Retry',
    ]);
    fixture.componentRef.setInput('readiness', ready());
    fixture.detectChanges();
    expect(element.textContent).not.toContain(text);
    expect(labels(element)).toEqual(['Sign in to GitHub']);
  });
  it.each<[GithubSignInState['state'], string]>([
    ['starting', 'Starting GitHub sign-in...'],
    ['waiting', 'Waiting for your approval...'],
    ['verifying', 'Verifying GitHub sign-in...'],
    ['cancelling', 'Stopping GitHub sign-in...'],
    ['stop-failed', 'Try to stop again'],
    ['signed-in', 'Sign in to see your repositories.'],
    ['cancelled', 'Sign in to see your repositories.'],
    ['expired', 'The code expired. You are not signed in.'],
    ['denied', 'GitHub did not approve the sign-in. You are not signed in.'],
    ['network', 'Ptah could not confirm the sign-in.'],
    ['prompt-not-recognized', 'Ptah could not confirm the sign-in.'],
    ['failed', 'Ptah could not confirm the sign-in.'],
  ])(
    'renders sign-in %s and removes inactive device prompts',
    (state, text) => {
      const { fixture, element } = render();
      fixture.componentRef.setInput('prompt', {
        attemptId: 'attempt-fixture',
        userCode: 'TEST-CODE',
        verificationUrl: 'https://github.com/login/device',
      });
      fixture.componentRef.setInput('signIn', {
        attemptId: 'attempt-fixture',
        state,
      } satisfies GithubSignInState);
      fixture.detectChanges();
      expect(element.textContent).toContain(text);
      expect(element.textContent?.includes('TEST-CODE')).toBe(
        state === 'waiting',
      );
      expect(
        element.textContent?.includes('https://github.com/login/device'),
      ).toBe(state === 'waiting');
    },
  );
  it('shows browser fallback and rejects a stale attempt prompt', () => {
    const { fixture, element } = render();
    fixture.componentRef.setInput('prompt', {
      attemptId: 'attempt-fixture',
      userCode: 'TEST-CODE',
      verificationUrl: 'https://github.com/login/device',
    });
    fixture.componentRef.setInput('signIn', {
      attemptId: 'attempt-fixture',
      state: 'waiting',
    });
    fixture.componentRef.setInput('browserFailed', true);
    fixture.detectChanges();
    expect(element.textContent).toContain("Couldn't open your browser.");
    expect(element.textContent).toContain('Open GitHub again');
    expect(element.textContent).toContain('Do it myself');
    const action = jest.fn();
    fixture.componentInstance.action.subscribe(action);
    const open = Array.from(element.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('Open GitHub again'),
    );
    open?.click();
    expect(action).toHaveBeenCalledWith('open-github');
    fixture.componentRef.setInput('signIn', {
      attemptId: 'new-attempt',
      state: 'waiting',
    });
    fixture.detectChanges();
    expect(element.textContent).not.toContain('TEST-CODE');
    expect(element.textContent).not.toContain('Open GitHub again');
  });
  it('uses host-quoted manual commands, unique disclosure IDs and contextual actions', () => {
    const data = ready();
    const commands = {
      posix: "'/private copy/bin/gh' auth login --web",
      powershell: "& 'C:/private copy/gh.exe' auth login --web",
    };
    const { fixture, element } = render({
      ...data,
      cli: { ...data.cli, manualSignIn: commands },
    });
    fixture.componentRef.setInput('title', 'Clone from GitHub');
    fixture.componentRef.setInput('manualOpen', true);
    fixture.detectChanges();
    expect(
      Array.from(element.querySelectorAll('code')).map((c) => c.textContent),
    ).toEqual([commands.posix, commands.powershell]);
    const disclosure = element.querySelector('[aria-expanded]');
    expect(disclosure?.getAttribute('aria-expanded')).toBe('true');
    expect(
      element.querySelector('#' + disclosure?.getAttribute('aria-controls')),
    ).not.toBeNull();
    const other = render().fixture;
    other.componentRef.setInput('title', 'Create a repository');
    other.componentRef.setInput('manualOpen', true);
    other.detectChanges();
    const second: HTMLElement = other.nativeElement;
    const ids = [
      ...element.querySelectorAll('[id]'),
      ...second.querySelectorAll('[id]'),
    ].map((n) => n.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(
      element.querySelector('button')?.getAttribute('aria-label'),
    ).not.toBe(second.querySelector('button')?.getAttribute('aria-label'));
  });
  it('does not offer automatic install on an unsupported host or invent a manual executable', () => {
    const data = ready('ready', 'missing');
    const { fixture, element } = render({
      ...data,
      cli: { ...data.cli, installSupported: false },
    });
    fixture.componentRef.setInput('manualOpen', true);
    fixture.detectChanges();
    expect(element.querySelector('[data-action="install"]')).toBeNull();
    expect(element.querySelector('code')).toBeNull();
  });

  const ended: GithubSignInState['state'][] = [
    'expired',
    'denied',
    'network',
    'prompt-not-recognized',
    'failed',
  ];
  const facts: (GithubReadiness | null)[] = [
    null,
    ...states.flatMap((cli) =>
      accounts.map((account) => ready('ready', cli, account)),
    ),
  ];
  it.each(
    ended.flatMap((state) =>
      facts.map((fact) => ({
        state,
        fact,
        cli: fact?.cli.state ?? 'none',
        account: fact?.account.state ?? 'none',
      })),
    ),
  )(
    'puts proven facts before the ended sign-in $state: $cli / $account',
    ({ state, fact, cli, account }) => {
      const { fixture, element } = render(fact);
      fixture.componentRef.setInput('signIn', {
        attemptId: 'attempt-fixture',
        state,
      });
      fixture.detectChanges();
      const expected =
        cli === 'missing'
          ? ['Install GitHub CLI']
          : cli === 'too-old'
            ? ['Update GitHub CLI', 'Check again']
            : cli === 'ready' && account === 'signed-in'
              ? []
              : state === 'expired' || state === 'denied'
                ? ['Get a new code']
                : ['Check again', 'Sign in to GitHub'];
      expect(labels(element).sort()).toEqual([...expected].sort());
      if (cli === 'ready' && account === 'signed-in') {
        expect(element.textContent).toContain('Signed in as sample-user');
        expect(element.textContent).not.toContain('could not');
      }
      // A later check can prove "signed out", so this sentence would be false.
      if (account === 'signed-out' && cli === 'ready')
        expect(element.textContent).not.toContain('does not mean');
      if (labels(element).some((l) => l === 'Sign in to GitHub'))
        expect(element.querySelector('.storage')).not.toBeNull();
    },
  );
  it.each<[GithubReadiness['cli']['state'], string, string]>([
    ['missing', 'GitHub CLI is not installed.', 'Install GitHub CLI'],
    ['too-old', 'Your GitHub CLI is too old.', 'Update GitHub CLI'],
  ])(
    'makes no install promise on an unsupported host: %s',
    (state, text, link) => {
      const data = ready('ready', state);
      const { fixture, element } = render({
        ...data,
        cli: { ...data.cli, installSupported: false },
      });
      expect(live(element)).toEqual([
        `${text} Automatic installation is not available on this computer.`,
      ]);
      expect(labels(element)).toEqual(['Check again']);
      fixture.componentRef.setInput('manualOpen', true);
      fixture.detectChanges();
      expect(element.querySelector('.inset p')?.textContent).toContain(link);
    },
  );
  it.each([
    ['ptah', 'Ptah uses its own copy of GitHub CLI. Sign in with it:'],
    ['user', 'Sign in with your GitHub CLI:'],
  ] as const)(
    'does not ask to install a GitHub CLI that is there: %s',
    (origin, text) => {
      const data = ready();
      const { fixture, element } = render({
        ...data,
        cli: { ...data.cli, origin, manualSignIn: { posix: 'sample command' } },
      });
      fixture.componentRef.setInput('manualOpen', true);
      fixture.detectChanges();
      const manual = element.querySelector('.inset');
      expect(manual?.querySelector('p')?.textContent?.trim()).toBe(text);
      expect(manual?.textContent).not.toContain('Install');
    },
  );
  it('offers Do it myself for a failed browser and not for plain waiting', () => {
    const { fixture, element } = render();
    fixture.componentRef.setInput('signIn', {
      attemptId: 'attempt-fixture',
      state: 'waiting',
    });
    fixture.detectChanges();
    expect(element.textContent).not.toContain('Do it myself');
    expect(
      element
        .querySelector('[data-action="cancel-sign-in"]')
        ?.getAttribute('aria-label'),
    ).toBe('Cancel GitHub sign-in for GitHub setup');
    fixture.componentRef.setInput('browserFailed', true);
    fixture.detectChanges();
    expect(element.textContent).toContain('Do it myself');
  });
  it('announces a warning about the storage together with the account', () => {
    const { element } = render(
      ready('ready', 'ready', {
        state: 'signed-in',
        login: 'sample-user',
        storage: 'plain-text',
      }),
    );
    expect(live(element)).toEqual([
      'Signed in as sample-user GitHub CLI saved your sign-in in a plain text file.',
    ]);
    expect(element.querySelector('[role="alert"]')).not.toBeNull();
  });
  it('keeps a busy action focusable, does not emit it and shows a refusal', async () => {
    const { fixture, element } = render();
    fixture.componentRef.setInput('busy', true);
    fixture.componentRef.setInput('refusal', 'Synthetic refusal.');
    fixture.detectChanges();
    await fixture.whenStable();
    const action = jest.fn();
    fixture.componentInstance.action.subscribe(action);
    const signIn = element.querySelector<HTMLButtonElement>(
      '[data-action="sign-in"]',
    );
    signIn?.click();
    expect(action).not.toHaveBeenCalled();
    expect(signIn?.disabled).toBe(false);
    expect(signIn?.getAttribute('aria-disabled')).toBe('true');
    expect(live(element)).toContain('Synthetic refusal.');
    fixture.componentRef.setInput('busy', false);
    fixture.detectChanges();
    await fixture.whenStable();
    signIn?.click();
    expect(action).toHaveBeenCalledWith('sign-in');
  });
  it('focuses an action that appears with the same change, else the heading', async () => {
    const { fixture, element } = render(null);
    document.body.append(element);
    try {
      fixture.componentRef.setInput('readiness', ready());
      fixture.componentInstance.focusAction('sign-in');
      await fixture.whenStable();
      expect(document.activeElement?.textContent).toContain(
        'Sign in to GitHub',
      );
      fixture.componentInstance.focusHeading();
      await fixture.whenStable();
      expect(document.activeElement).toBe(element.querySelector('h2'));
    } finally {
      element.remove();
    }
  });
});
