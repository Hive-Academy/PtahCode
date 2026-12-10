import { ChangeDetectionStrategy, Component, DestroyRef, ElementRef, computed, effect, inject, input, signal, untracked, viewChild } from '@angular/core';
import { DomSanitizer, type SafeResourceUrl } from '@angular/platform-browser';
import { ClaudeRpcService } from '@ptah-extension/core';
import {
  EditorLauncherService,
  GitConfirmDialogComponent,
  OpenInButtonComponent,
  type OpenInRequest,
} from '@ptah-extension/git-ui/open-in';
import { MarkdownBlockComponent } from '@ptah-extension/markdown';
import { PtahButtonDirective } from '@ptah-extension/ui';
import { decodeBase64, withHtmlPreviewCsp } from './display-file-decode';
import type { DisplayFileItem, DisplayFileKind } from './display-file-item';

/** The `file:viewBinary` result `kind` expected for each binary display kind. */
const BINARY_KIND_FOR: Readonly<
  Partial<Record<DisplayFileKind, 'image' | 'pdf' | 'video' | 'audio'>>
> = {
  'image-file': 'image',
  'pdf-file': 'pdf',
  'video-file': 'video',
  'audio-file': 'audio',
};

/**
 * The most text lines the viewer renders at once. Every line is its own DOM
 * node, so a huge file would stall the renderer; past this cap the viewer
 * shows one window of lines (the first ones, or the ones around the linked
 * line) and points to "Open in editor" for the rest.
 */
export const MAX_RENDERED_TEXT_LINES = 5_000;

/** The slice of a text file's lines that is rendered, with its position. */
interface TextWindow {
  /** Zero-based index of the first rendered line in the full file. */
  readonly start: number;
  readonly lines: readonly string[];
  readonly total: number;
}

/**
 * Pick the rendered window: every line when the file fits the cap, otherwise
 * the first {@link MAX_RENDERED_TEXT_LINES} lines, or a window centred on
 * `line` (1-based) when that line lies beyond the first window.
 */
function textWindow(lines: readonly string[], line?: number): TextWindow {
  const total = lines.length;
  if (total <= MAX_RENDERED_TEXT_LINES) return { start: 0, lines, total };
  let start = 0;
  if (line && line > MAX_RENDERED_TEXT_LINES) {
    const centred = line - 1 - Math.floor(MAX_RENDERED_TEXT_LINES / 2);
    start = Math.min(Math.max(centred, 0), total - MAX_RENDERED_TEXT_LINES);
  }
  return {
    start,
    lines: lines.slice(start, start + MAX_RENDERED_TEXT_LINES),
    total,
  };
}

const formatCount = (value: number): string => value.toLocaleString('en-US');

/** A `text-file` read, either the lines to show or why none are shown. */
type TextReadState =
  | { readonly status: 'ready'; readonly lines: readonly string[] }
  | {
      readonly status: 'blocked';
      readonly message: string;
      /** A transient read failure (`unreadable`), not a policy refusal: Retry is shown. */
      readonly retryable: boolean;
    };

/** What "Open in editor" needs for the current file; `null` hides the button. */
interface TextOpenInfo {
  readonly absolutePath: string;
  readonly workspaceRoot?: string;
  /** True only for a file outside every open workspace (issue #1524). */
  readonly needsConfirm: boolean;
}

/** Reads only the selected file; the component is destroyed when selection changes. */
@Component({
  selector: 'ptah-display-file-viewer',
  standalone: true,
  imports: [
    MarkdownBlockComponent,
    PtahButtonDirective,
    OpenInButtonComponent,
    GitConfirmDialogComponent,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'flex h-full min-h-0 w-full flex-1 flex-col overflow-auto' },
  template: `
    @if (loading()) { <p role="status" class="p-3 text-xs">Loading file…</p> }
    @else if (error()) {
      <div role="alert" class="flex items-center gap-2 rounded-box border border-error/30 p-3 text-xs">
        <span>{{ error() }}</span>
        <button type="button" ptahButton variant="ghost" size="xs" (click)="retry()">Retry</button>
      </div>
    } @else if (file().kind === 'markdown-file') {
      <ptah-markdown-block class="block min-h-0 flex-1 overflow-auto" [content]="markdown()" variant="auto" />
    } @else if (file().kind === 'image-file') {
      <div class="flex h-full min-h-0 w-full flex-1 items-center justify-center overflow-hidden">
        <img class="max-h-full max-w-full object-contain" [src]="objectUrl()" [alt]="file().title" />
      </div>
    } @else if (file().kind === 'video-file') {
      <div class="flex h-full min-h-0 w-full flex-1 items-center justify-center overflow-hidden">
        <video class="max-h-full max-w-full" [src]="objectUrl()" controls [attr.aria-label]="file().title" (error)="onMediaError()"></video>
      </div>
    } @else if (file().kind === 'audio-file') {
      <div class="flex w-full flex-1 items-center p-3">
        <audio class="w-full" [src]="objectUrl()" controls [attr.aria-label]="file().title" (error)="onMediaError()"></audio>
      </div>
    } @else if (file().kind === 'html-file' && htmlUrl()) {
      <iframe class="h-full min-h-0 w-full flex-1 border-0" sandbox [src]="htmlUrl()" [title]="file().title"></iframe>
    } @else if (pdfUrl()) {
      <iframe class="h-full min-h-0 w-full flex-1 border-0" [src]="pdfUrl()" [title]="file().title"></iframe>
    } @else if (file().kind === 'text-file') {
      <div class="flex min-h-0 w-full flex-1 flex-col">
        @if (textStateBlocked(); as blocked) {
          <div role="alert" class="flex items-center gap-2 rounded-box border border-error/30 p-3 text-xs">
            <span>{{ blocked }}</span>
            @if (textStateRetryable()) {
              <button type="button" ptahButton variant="ghost" size="xs" (click)="retry()">Retry</button>
            }
          </div>
        } @else {
          @if (file().line) {
            <p class="border-b border-base-300/50 px-3 py-1 text-[11px] text-base-content-muted">
              Line {{ file().line }}
            </p>
          }
          @if (truncationNotice(); as notice) {
            <p role="status" class="border-b border-base-300/50 px-3 py-1 text-[11px] text-base-content-muted" data-testid="text-file-truncated">
              {{ notice }}
            </p>
          }
          <div class="min-h-0 flex-1 overflow-auto p-3 font-mono text-xs leading-5" data-testid="text-file-body">
            @for (line of textView().lines; track $index) {
              <div
                class="whitespace-pre"
                [attr.data-line]="textView().start + $index + 1"
                [class.bg-warning/20]="textView().start + $index + 1 === file().line"
              >{{ line || ' ' }}</div>
            }
          </div>
        }
        @if (openInError(); as openError) {
          <div role="alert" class="flex items-center gap-2 border-t border-error/30 px-3 py-2 text-xs" data-testid="open-in-error">
            <span class="flex-1">{{ openError }}</span>
            <button type="button" ptahButton variant="ghost" size="xs" (click)="dismissOpenInError()">Dismiss</button>
          </div>
        }
        @if (openInAvailable()) {
          <div class="flex items-center justify-end gap-2 border-t border-base-300/50 p-2">
            <ptah-open-in-button
              mode="full"
              [targets]="editorTargets()"
              [path]="openInPath()"
              [line]="file().line"
              [root]="openInRoot()"
              (open)="onOpenInRequested($event)"
            />
          </div>
        }
      </div>
    }

    <!-- Mounted only while a request is pending: clearing the request (a new
         file, a closed viewer) unmounts the dialog, which closes it and
         returns focus, so no empty modal is left holding focus. -->
    @if (pendingExternal()) {
      <ptah-git-confirm-dialog
        [title]="externalDialogCopy().title"
        [description]="externalDialogCopy().description"
        confirmLabel="Open"
        tone="warning"
        (confirmed)="onExternalConfirmed()"
        (cancelled)="onExternalCancelled()"
      />
    }
  `,
})
export class DisplayFileViewerComponent {
  readonly file = input.required<DisplayFileItem>();
  protected readonly loading = signal(true);
  protected readonly error = signal<string | null>(null);
  protected readonly markdown = signal('');
  protected readonly objectUrl = signal<string | null>(null);
  protected readonly pdfUrl = signal<SafeResourceUrl | null>(null);
  protected readonly htmlUrl = signal<SafeResourceUrl | null>(null);
  protected readonly textState = signal<TextReadState | null>(null);
  protected readonly textOpenInfo = signal<TextOpenInfo | null>(null);
  protected readonly pendingExternal = signal<OpenInRequest | null>(null);
  /** A failed "Open in editor" launch, shown beside the open-in bar. */
  protected readonly openInError = signal<string | null>(null);
  private readonly rpc = inject(ClaudeRpcService);
  private readonly sanitizer = inject(DomSanitizer);
  private readonly destroyRef = inject(DestroyRef);
  private readonly elementRef = inject<ElementRef<HTMLElement>>(ElementRef);
  private readonly editorLauncher = inject(EditorLauncherService);
  private readonly dialog = viewChild(GitConfirmDialogComponent);
  private generation = 0;
  /** The control that asked for the external-open confirm; focus returns to it. */
  private externalInvoker: HTMLElement | null = null;

  protected readonly editorTargets = this.editorLauncher.targets;

  protected readonly textView = computed(() => {
    const state = this.textState();
    return textWindow(state?.status === 'ready' ? state.lines : [], this.file().line);
  });

  protected readonly truncationNotice = computed(() => {
    const { start, lines, total } = this.textView();
    if (lines.length === total) return null;
    const suffix = 'Open in editor to see the full file.';
    if (start === 0) {
      return `Showing the first ${formatCount(lines.length)} of ${formatCount(total)} lines. ${suffix}`;
    }
    return `Showing lines ${formatCount(start + 1)}–${formatCount(start + lines.length)} of ${formatCount(total)}. ${suffix}`;
  });

  protected readonly textStateBlocked = computed(() => {
    const state = this.textState();
    return state?.status === 'blocked' ? state.message : null;
  });

  protected readonly textStateRetryable = computed(() => {
    const state = this.textState();
    return state?.status === 'blocked' && state.retryable;
  });

  protected readonly openInAvailable = computed(() => this.textOpenInfo() !== null);
  protected readonly openInPath = computed(() => this.textOpenInfo()?.absolutePath);
  protected readonly openInRoot = computed(() => this.textOpenInfo()?.workspaceRoot ?? '');

  protected readonly externalDialogCopy = computed(() => {
    const pending = this.pendingExternal();
    if (!pending) return { title: '', description: '' };
    const targetName =
      this.editorTargets().find((target) => target.id === pending.target)
        ?.displayName ?? pending.target;
    return {
      title: 'Open outside the workspace?',
      description: `Open ${pending.path ?? 'this file'} in ${targetName}?`,
    };
  });

  constructor() {
    this.editorLauncher.detect();
    effect((onCleanup) => {
      const file = this.file();
      const generation = ++this.generation;
      this.releaseUrl();
      void this.read(file, generation);
      onCleanup(() => { ++this.generation; this.releaseUrl(); });
    });
    // Scrolls to and highlights the requested line once its text has
    // rendered; a file with no `line` or no `text-file` kind does nothing.
    effect(() => {
      const lines = this.textView().lines;
      const line = this.file().line;
      if (lines.length === 0 || !line) return;
      const host = this.elementRef.nativeElement;
      untracked(() => {
        queueMicrotask(() => {
          host
            .querySelector<HTMLElement>(`[data-line="${line}"]`)
            ?.scrollIntoView({ block: 'center' });
        });
      });
    });
    // The confirm dialog mounts once a request is pending; ask its question as
    // soon as it exists. Unmounting it (request cleared) closes it.
    effect(() => {
      const dialog = this.dialog();
      if (!dialog) return;
      untracked(() => dialog.open(this.externalInvoker ?? this.elementRef.nativeElement));
    });
    this.destroyRef.onDestroy(() => { ++this.generation; this.releaseUrl(); });
  }

  protected retry(): void { void this.read(this.file(), ++this.generation); }

  /** A `<video>`/`<audio>` that cannot decode its blob shows the Retry state. */
  protected onMediaError(): void {
    if (this.loading() || !this.objectUrl()) return;
    this.error.set('This media could not be played. It may be corrupt or in an unsupported format.');
  }

  protected dismissOpenInError(): void { this.openInError.set(null); }

  protected onOpenInRequested(request: OpenInRequest): void {
    this.openInError.set(null);
    if (this.textOpenInfo()?.needsConfirm) {
      this.externalInvoker =
        document.activeElement instanceof HTMLElement ? document.activeElement : null;
      this.pendingExternal.set(request);
      return;
    }
    void this.launchExternal(request);
  }

  protected onExternalConfirmed(): void {
    const pending = this.pendingExternal();
    this.pendingExternal.set(null);
    if (pending) void this.launchExternal(pending);
  }

  /** Open in the external editor; a failed launch is shown in the viewer. */
  private async launchExternal(request: OpenInRequest): Promise<void> {
    const generation = this.generation;
    const opened = await this.editorLauncher.openLinkedFile(request);
    // A result for a file that is no longer shown is dropped.
    if (opened || generation !== this.generation) return;
    this.openInError.set(
      this.editorLauncher.launchStatus()?.message ?? 'The file could not be opened in the editor.',
    );
  }

  protected onExternalCancelled(): void {
    this.pendingExternal.set(null);
  }

  private async read(file: DisplayFileItem, generation: number): Promise<void> {
    this.releaseUrl();
    this.loading.set(true);
    this.error.set(null);
    const params = {
      path: file.path,
      ...(file.workspaceRoot ? { workspaceRoot: file.workspaceRoot } : {}),
      documentPath: file.documentPath,
      ...(file.requireRegisteredTaskRoot && { requireRegisteredTaskRoot: true as const }),
    };
    try {
      if (file.kind === 'text-file') {
        const reply = await this.rpc.call('file:viewContent', params);
        if (generation !== this.generation) return;
        if (!reply.success) throw new Error('Could not read this file.');
        const data = reply.data;
        if (data?.success) {
          this.textState.set({
            status: 'ready',
            lines: data.content.split(/\r\n|\r|\n/),
          });
          if (!file.requireRegisteredTaskRoot) {
            this.textOpenInfo.set({
              absolutePath: data.absolutePath,
              workspaceRoot: data.workspaceRoot,
              needsConfirm: false,
            });
          }
        } else {
          this.textState.set({
            status: 'blocked',
            message: data?.error ?? 'This file type cannot be previewed here.',
            retryable: data?.reason === 'unreadable',
          });
          this.textOpenInfo.set(
            !file.requireRegisteredTaskRoot && data?.externalOpenAllowed && data.absolutePath
              ? {
                  absolutePath: data.absolutePath,
                  needsConfirm: data.reason === 'outside-roots',
                }
              : null,
          );
        }
      } else if (file.kind === 'markdown-file' || file.kind === 'html-file') {
        const reply = await this.rpc.call('file:viewContent', params);
        if (generation !== this.generation) return;
        if (!reply.success || !reply.data?.success) throw new Error('Could not read this file.');
        if (file.kind === 'html-file') {
          const url = URL.createObjectURL(new Blob([withHtmlPreviewCsp(reply.data.content)], { type: 'text/html' }));
          this.objectUrl.set(url);
          this.htmlUrl.set(this.sanitizer.bypassSecurityTrustResourceUrl(url));
        } else {
          this.markdown.set(reply.data.content);
        }
      } else {
        const reply = await this.rpc.call('file:viewBinary', params);
        if (generation !== this.generation) return;
        if (!reply.success || !reply.data?.success) throw new Error('Could not read this file.');
        if (reply.data.kind !== BINARY_KIND_FOR[file.kind]) throw new Error('The file type changed.');
        const url = URL.createObjectURL(
          new Blob([decodeBase64(reply.data.dataBase64)], { type: reply.data.mime }),
        );
        this.objectUrl.set(url);
        if (file.kind === 'pdf-file') this.pdfUrl.set(this.sanitizer.bypassSecurityTrustResourceUrl(url));
      }
    } catch {
      // degradation-audit: reported - shown to the user through error with a
      // Retry action; a superseded read (newer generation) drops it.
      if (generation !== this.generation) return;
      this.error.set('This file could not be previewed. It may be missing, too large, or changed.');
    } finally {
      if (generation === this.generation) this.loading.set(false);
    }
  }

  private releaseUrl(): void {
    const url = untracked(() => this.objectUrl());
    if (url) URL.revokeObjectURL(url);
    this.objectUrl.set(null);
    this.pdfUrl.set(null);
    this.htmlUrl.set(null);
    this.textState.set(null);
    this.textOpenInfo.set(null);
    // A pending external-open request is scoped to the file being read when
    // it was raised; a superseded or closed read must not leave a confirm
    // dialog pointing at a file that is no longer selected.
    // Clearing it also unmounts the confirm dialog, closing it.
    this.pendingExternal.set(null);
    this.externalInvoker = null;
    this.openInError.set(null);
  }
}
