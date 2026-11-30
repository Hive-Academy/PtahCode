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

/** A `text-file` read, either the lines to show or why none are shown. */
type TextReadState =
  | { readonly status: 'ready'; readonly lines: readonly string[] }
  | { readonly status: 'blocked'; readonly message: string };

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
        <video class="max-h-full max-w-full" [src]="objectUrl()" controls [attr.aria-label]="file().title"></video>
      </div>
    } @else if (file().kind === 'audio-file') {
      <div class="flex w-full flex-1 items-center p-3">
        <audio class="w-full" [src]="objectUrl()" controls [attr.aria-label]="file().title"></audio>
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
          </div>
        } @else {
          @if (file().line) {
            <p class="border-b border-base-300/50 px-3 py-1 text-[11px] text-base-content-muted">
              Line {{ file().line }}
            </p>
          }
          <div class="min-h-0 flex-1 overflow-auto p-3 font-mono text-xs leading-5" data-testid="text-file-body">
            @for (line of textLines(); track $index) {
              <div
                class="whitespace-pre"
                [attr.data-line]="$index + 1"
                [class.bg-warning/20]="$index + 1 === file().line"
              >{{ line || ' ' }}</div>
            }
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

    <ptah-git-confirm-dialog
      [title]="externalDialogCopy().title"
      [description]="externalDialogCopy().description"
      confirmLabel="Open"
      tone="warning"
      (confirmed)="onExternalConfirmed()"
      (cancelled)="onExternalCancelled()"
    />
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
  private readonly rpc = inject(ClaudeRpcService);
  private readonly sanitizer = inject(DomSanitizer);
  private readonly destroyRef = inject(DestroyRef);
  private readonly elementRef = inject<ElementRef<HTMLElement>>(ElementRef);
  private readonly editorLauncher = inject(EditorLauncherService);
  private readonly dialog = viewChild(GitConfirmDialogComponent);
  private generation = 0;

  protected readonly editorTargets = this.editorLauncher.targets;

  protected readonly textLines = computed(() => {
    const state = this.textState();
    return state?.status === 'ready' ? state.lines : [];
  });

  protected readonly textStateBlocked = computed(() => {
    const state = this.textState();
    return state?.status === 'blocked' ? state.message : null;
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
      const lines = this.textLines();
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
    this.destroyRef.onDestroy(() => { ++this.generation; this.releaseUrl(); });
  }

  protected retry(): void { void this.read(this.file(), ++this.generation); }

  protected onOpenInRequested(request: OpenInRequest): void {
    if (this.textOpenInfo()?.needsConfirm) {
      this.pendingExternal.set(request);
      const invoker =
        document.activeElement instanceof HTMLElement
          ? document.activeElement
          : this.elementRef.nativeElement;
      this.dialog()?.open(invoker);
      return;
    }
    void this.editorLauncher.openLinkedFile(request);
  }

  protected onExternalConfirmed(): void {
    const pending = this.pendingExternal();
    this.pendingExternal.set(null);
    if (pending) void this.editorLauncher.openLinkedFile(pending);
  }

  protected onExternalCancelled(): void {
    this.pendingExternal.set(null);
  }

  private async read(file: DisplayFileItem, generation: number): Promise<void> {
    this.releaseUrl();
    this.loading.set(true);
    this.error.set(null);
    const params = { path: file.path, ...(file.workspaceRoot ? { workspaceRoot: file.workspaceRoot } : {}), documentPath: file.documentPath };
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
          this.textOpenInfo.set({
            absolutePath: data.absolutePath,
            workspaceRoot: data.workspaceRoot,
            needsConfirm: false,
          });
        } else {
          this.textState.set({
            status: 'blocked',
            message: data?.error ?? 'This file type cannot be previewed here.',
          });
          this.textOpenInfo.set(
            data?.externalOpenAllowed && data.absolutePath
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
    this.pendingExternal.set(null);
  }
}
