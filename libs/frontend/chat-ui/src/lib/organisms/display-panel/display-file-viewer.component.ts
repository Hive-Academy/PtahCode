import { ChangeDetectionStrategy, Component, DestroyRef, effect, inject, input, signal, untracked } from '@angular/core';
import { DomSanitizer, type SafeResourceUrl } from '@angular/platform-browser';
import { ClaudeRpcService } from '@ptah-extension/core';
import { MarkdownBlockComponent } from '@ptah-extension/markdown';
import { PtahButtonDirective } from '@ptah-extension/ui';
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

/** Reads only the selected file; the component is destroyed when selection changes. */
@Component({
  selector: 'ptah-display-file-viewer',
  standalone: true,
  imports: [MarkdownBlockComponent, PtahButtonDirective],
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
    } @else if (file().kind === 'unsupported-file') {
      <p role="status" class="p-3 text-xs">This file type cannot be previewed here.</p>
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
  private readonly rpc = inject(ClaudeRpcService);
  private readonly sanitizer = inject(DomSanitizer);
  private readonly destroyRef = inject(DestroyRef);
  private generation = 0;

  constructor() {
    effect((onCleanup) => {
      const file = this.file();
      const generation = ++this.generation;
      this.releaseUrl();
      void this.read(file, generation);
      onCleanup(() => { ++this.generation; this.releaseUrl(); });
    });
    this.destroyRef.onDestroy(() => { ++this.generation; this.releaseUrl(); });
  }

  protected retry(): void { void this.read(this.file(), ++this.generation); }

  private async read(file: DisplayFileItem, generation: number): Promise<void> {
    this.releaseUrl();
    if (file.kind === 'unsupported-file') {
      this.loading.set(false);
      return;
    }
    this.loading.set(true);
    this.error.set(null);
    const params = { path: file.path, ...(file.workspaceRoot ? { workspaceRoot: file.workspaceRoot } : {}), documentPath: file.documentPath };
    try {
      if (file.kind === 'markdown-file' || file.kind === 'html-file') {
        const reply = await this.rpc.call('file:viewContent', params);
        if (generation !== this.generation) return;
        if (!reply.success || !reply.data?.success) throw new Error('Could not read this file.');
        if (file.kind === 'html-file') {
          const url = URL.createObjectURL(new Blob([reply.data.content], { type: 'text/html' }));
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
        const bytes = Uint8Array.from(atob(reply.data.dataBase64), (char) => char.charCodeAt(0));
        const url = URL.createObjectURL(new Blob([bytes], { type: reply.data.mime }));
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
  }
}
