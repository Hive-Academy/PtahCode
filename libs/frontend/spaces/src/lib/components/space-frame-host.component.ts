import { DOCUMENT } from '@angular/common';
import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  ElementRef,
  computed,
  effect,
  inject,
  input,
  output,
  signal,
  untracked,
  viewChild,
} from '@angular/core';
import { ThemeService } from '@ptah-extension/core';
import {
  buildSpaceDocumentUrl,
  type SpaceBridgeErrorObject,
  type SpaceNavigateParams,
  type SpaceNavigateResult,
  type SpacePromptRequest,
} from '@ptah-extension/shared/mcp-apps-contracts';
import { PtahAlertComponent, PtahButtonDirective } from '@ptah-extension/ui';
import {
  SpaceBridge,
  SpaceBridgeRequestError,
  type SpaceTeardownReason,
} from '../bridge/space-bridge';
import {
  readSpaceStyleVariables,
  type SpaceHostContext,
} from '../bridge/space-host-context';
import {
  SPACE_HOST_PORT,
  type SpaceLaunch,
  type SpaceReport,
} from '../bridge/space-host-port';

const TEARDOWN_TEXT: Readonly<Record<SpaceTeardownReason, string>> = {
  reloaded: 'The app reloaded.',
  flood: 'The app sent too many messages.',
};

interface MountedSpace {
  readonly frame: HTMLIFrameElement;
  readonly bridge: SpaceBridge;
  readonly stopNotice?: () => void;
}

/**
 * Spaces (issue 2016): shows one launch of a Space in its own frame
 * (`implementation-plan.md` 3.3 and 3.4).
 *
 * Each new `launch` object gets a new frame and a new bridge. After a teardown
 * the frame stays away until the owner answers `retry` with a new launch.
 * Before the owner removes this component or changes the launch, it calls
 * `close()` so that the app can finish its work.
 */
@Component({
  selector: 'ptah-space-frame-host',
  standalone: true,
  imports: [PtahAlertComponent, PtahButtonDirective],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: {
    class: 'block h-full w-full',
    '(document:visibilitychange)': 'onDocumentVisibility()',
  },
  template: `
    @if (teardownText(); as text) {
      <ptah-alert tone="warning" live="assertive">
        <p>{{ text }}</p>
        <button
          alertAction
          type="button"
          ptahButton
          variant="ghost"
          size="sm"
          (click)="retry.emit()"
        >
          Retry
        </button>
      </ptah-alert>
    }
    <div #slot class="h-full w-full" [class.hidden]="teardownText()"></div>
  `,
})
export class SpaceFrameHostComponent {
  private readonly port = inject(SPACE_HOST_PORT);
  private readonly theme = inject(ThemeService);
  private readonly document = inject(DOCUMENT);

  readonly launch = input.required<SpaceLaunch>();
  /** BCP 47 tag for the app. */
  readonly locale = input.required<string>();
  /** False while the owner keeps the Space open but does not show it. */
  readonly visible = input(true);
  /** True while the Space chat dock is open. */
  readonly chatOpen = input(false);
  /** Receives validated prompt requests from the Space app. */
  readonly promptSink = input<
    ((request: SpacePromptRequest) => boolean) | undefined
  >(undefined);
  /** The user asks for a new launch after a teardown. */
  readonly retry = output<void>();
  public readonly reported = output<SpaceReport>();
  public readonly appError = output<SpaceBridgeErrorObject>();

  private readonly slot = viewChild.required<ElementRef<HTMLElement>>('slot');
  private readonly teardown = signal<SpaceTeardownReason | null>(null);
  private readonly documentVisible = signal(this.isDocumentVisible());
  private readonly shown = computed(
    () => this.visible() && this.documentVisible(),
  );
  private mounted: MountedSpace | null = null;

  protected readonly teardownText = computed(() => {
    const reason = this.teardown();
    return reason && TEARDOWN_TEXT[reason];
  });

  constructor() {
    effect(() => {
      const launch = this.launch();
      untracked(() => this.mount(launch));
    });
    // An effect of a component runs after the root effect of ThemeService that
    // puts the theme on the document, so the style values here are the new ones.
    effect(() => {
      this.theme.currentTheme();
      this.locale();
      this.chatOpen();
      untracked(() => this.mounted?.bridge.updateContext(this.readContext()));
    });
    effect(() => {
      const shown = this.shown();
      this.mounted?.bridge.setVisible(shown);
    });
    inject(DestroyRef).onDestroy(() => this.unmount());
  }

  /** Rejects with `SpaceBridgeRequestError`. */
  navigate(params: SpaceNavigateParams): Promise<SpaceNavigateResult> {
    return (
      this.mounted?.bridge.navigate(params) ??
      Promise.reject(new SpaceBridgeRequestError('closed'))
    );
  }

  /** Lets the app finish its work (at most 2 seconds), then removes the frame. */
  async close(): Promise<void> {
    const closing = this.mounted;
    if (!closing) return;
    await closing.bridge.requestTeardown();
    if (this.mounted === closing) this.unmount();
  }

  protected onDocumentVisibility(): void {
    this.documentVisible.set(this.isDocumentVisible());
  }

  private mount(launch: SpaceLaunch): void {
    this.unmount();
    this.teardown.set(null);

    // Not a template element: the browser fires an extra `load` for a frame
    // that enters the page before it has its `src`.
    const frame = this.document.createElement('iframe');
    frame.setAttribute('sandbox', 'allow-scripts allow-same-origin');
    frame.setAttribute('allow', '');
    frame.setAttribute('referrerpolicy', 'no-referrer');
    frame.setAttribute('loading', 'eager');
    frame.className = 'block h-full w-full border-0';
    frame.title = launch.title;
    frame.src = buildSpaceDocumentUrl(launch.host, launch.spaceKey);

    const mounted: MountedSpace = {
      frame,
      bridge: new SpaceBridge({
        frame,
        launch,
        port: this.port,
        context: this.readContext(),
        visible: this.shown(),
        onTeardown: (reason) => this.tearDown(mounted, reason),
        onReport: (report) => this.reported.emit(report),
        onPrompt: (request) => this.promptSink()?.(request) ?? false,
        onAppError: (error) => {
          this.document.defaultView?.setTimeout(() => {
            if (this.mounted === mounted) this.appError.emit(error);
          }, 0);
        },
      }),
      stopNotice: this.port.onTeardown?.(launch, () =>
        this.tearDown(mounted, 'reloaded'),
      ),
    };
    let loaded = false;
    frame.addEventListener('load', () => {
      if (loaded) this.tearDown(mounted, 'reloaded');
      loaded = true;
    });

    this.mounted = mounted;
    this.slot().nativeElement.append(frame);
  }

  private tearDown(source: MountedSpace, reason: SpaceTeardownReason): void {
    if (this.mounted !== source) return;
    this.unmount();
    this.teardown.set(reason);
  }

  private unmount(): void {
    const mounted = this.mounted;
    if (!mounted) return;
    this.mounted = null;
    mounted.stopNotice?.();
    mounted.bridge.dispose();
    mounted.frame.remove();
  }

  private readContext(): SpaceHostContext {
    return {
      theme: this.theme.isDarkMode() ? 'dark' : 'light',
      locale: this.locale(),
      chatOpen: this.chatOpen(),
      styleVariables: readSpaceStyleVariables(this.document),
    };
  }

  private isDocumentVisible(): boolean {
    return this.document.visibilityState !== 'hidden';
  }
}
