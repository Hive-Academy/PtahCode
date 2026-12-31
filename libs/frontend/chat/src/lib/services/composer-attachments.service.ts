import { DOCUMENT } from '@angular/common';
import { inject, Injectable, signal, type OnDestroy } from '@angular/core';
import { ClaudeRpcService, VSCodeService } from '@ptah-extension/core';
import {
  MAX_IMAGE_SIZE_BYTES,
  resolveImageMediaType,
} from '@ptah-extension/shared';
import type { InlineImageAttachment } from '@ptah-extension/shared';
import type { SendMessageOptions } from '@ptah-extension/chat-types';
import { FilePickerService, type ChatFile } from './file-picker.service';
import type { ComposerDraftImage } from './composer-draft.store';

export type ComposerImage = ComposerDraftImage;

/** The picker waits on a person in a native dialog, so it outlasts the default RPC timeout. */
const FILE_PICK_TIMEOUT_MS = 10 * 60_000;

/** A pending pick blocks a new one for this long; after it, a new pick replaces a host that may never answer. */
const PICK_RETRY_AFTER_MS = 30_000;

type PickKind = 'files' | 'images';

interface PendingPick {
  readonly controller: AbortController;
  readonly startedAt: number;
}

type UploadKind = 'image' | 'file';

/** `window.ptahUpload`: the remote bridge's RT-06 helper. The device token stays inside it. */
interface RemoteUploadBridge {
  upload(file: File, kind: UploadKind, signal?: AbortSignal): Promise<unknown>;
}

/** The validated part of an RT-06 reply that the composer keeps. */
interface UploadedRef {
  readonly uploadId: string;
  readonly size: number;
  readonly mediaType?: string;
}

/** The host's upload id space (`RemoteUploadStore` uses `randomUUID`), as its ref check expects it. */
const UPLOAD_ID = /^[0-9a-f-]{36}$/;
const FILE_REF_PREFIX = 'ptah-upload:';

function remoteUploadBridge(
  view: Window | null,
): RemoteUploadBridge | undefined {
  const bridge = (
    view as unknown as { ptahUpload?: { upload?: unknown } } | null
  )?.ptahUpload;
  return typeof bridge?.upload === 'function'
    ? (bridge as RemoteUploadBridge)
    : undefined;
}

/** The bridge reply (external input), or null when it cannot become a host ref. */
function uploadedRef(reply: unknown, kind: UploadKind): UploadedRef | null {
  if (!reply || typeof reply !== 'object') return null;
  const {
    uploadId,
    kind: replyKind,
    size,
    mediaType,
  } = reply as Record<string, unknown>;
  if (
    typeof uploadId !== 'string' ||
    !UPLOAD_ID.test(uploadId) ||
    replyKind !== kind
  )
    return null;
  if (typeof size !== 'number' || !Number.isSafeInteger(size) || size < 0)
    return null;
  return typeof mediaType === 'string'
    ? { uploadId, size, mediaType }
    : { uploadId, size };
}

/** What a send carries for a file: its upload ref (P2-D23) when uploaded, else its host path. */
export function fileForSend(file: ChatFile): string {
  return file.uploadId !== undefined
    ? FILE_REF_PREFIX + file.uploadId
    : file.path;
}

/**
 * What a send carries for an image: exactly `{ uploadId }` when uploaded, else
 * its bytes. The remote gateway replaces each ref with inline bytes before any
 * host handler runs (`remote-attachment-refs.ts`), so the shared
 * `InlineImageAttachment` type stays true for every handler; only the wire from
 * a remote renderer to the gateway carries the ref.
 */
export function imageForSend(image: ComposerImage): InlineImageAttachment {
  if (image.uploadId !== undefined) {
    return { uploadId: image.uploadId } as unknown as InlineImageAttachment;
  }
  return { data: image.data, mediaType: image.mediaType };
}

/** Ephemeral attachment state, provided by each owning composer. */
@Injectable()
export class ComposerAttachmentsService implements OnDestroy {
  private readonly rpc = inject(ClaudeRpcService);
  private readonly filePicker = inject(FilePickerService);
  private readonly vscode = inject(VSCodeService);
  private readonly document = inject(DOCUMENT);
  readonly files = signal<ChatFile[]>([]);
  readonly images = signal<ComposerImage[]>([]);
  readonly error = signal<string | null>(null);
  readonly pendingReads = signal(0);
  private errorTimeout: ReturnType<typeof setTimeout> | null = null;
  private readonly pendingPicks = new Map<PickKind, PendingPick>();
  /** Hidden `<input type="file">` per pick kind on a remote client, created once and removed on destroy. */
  private readonly fileInputs = new Map<PickKind, HTMLInputElement>();
  /** Bumped when the draft changes owner; an upload that finishes after it is not added. */
  private uploadGeneration = 0;
  /** In-flight uploads of the current draft; each one counts once in `pendingReads`. */
  private readonly pendingUploads = new Set<AbortController>();

  ngOnDestroy(): void {
    if (this.errorTimeout) clearTimeout(this.errorTimeout);
    this.abortPendingPicks();
    for (const input of this.fileInputs.values()) input.remove();
    this.fileInputs.clear();
  }

  /** The signal of a new pick, or null while a recent pick of this kind is pending. */
  private beginPick(kind: PickKind): AbortSignal | null {
    const pending = this.pendingPicks.get(kind);
    if (pending) {
      if (Date.now() - pending.startedAt < PICK_RETRY_AFTER_MS) return null;
      pending.controller.abort();
    }
    const controller = new AbortController();
    this.pendingPicks.set(kind, { controller, startedAt: Date.now() });
    return controller.signal;
  }

  private endPick(kind: PickKind, signal: AbortSignal): void {
    if (this.pendingPicks.get(kind)?.controller.signal === signal) {
      this.pendingPicks.delete(kind);
    }
  }

  /**
   * Drops every pending pick and upload, so a late reply cannot write to another
   * draft and an abandoned upload no longer holds back Send.
   */
  private abortPendingPicks(): void {
    for (const pending of this.pendingPicks.values())
      pending.controller.abort();
    this.pendingPicks.clear();
    this.uploadGeneration++;
    if (this.pendingUploads.size === 0) return;
    const aborted = this.pendingUploads.size;
    for (const controller of this.pendingUploads) controller.abort();
    this.pendingUploads.clear();
    this.pendingReads.update((count) => count - aborted);
  }

  showError(message: string): void {
    if (this.errorTimeout) clearTimeout(this.errorTimeout);
    this.error.set(message);
    this.errorTimeout = setTimeout(() => {
      this.error.set(null);
      this.errorTimeout = null;
    }, 4000);
  }

  onPaste(event: ClipboardEvent): void {
    const items = event.clipboardData?.items;
    if (!items) return;
    for (const item of Array.from(items)) {
      if (!item.type.startsWith('image/')) continue;
      event.preventDefault();
      const file = item.getAsFile();
      if (file) this.readImage(file, item.type, true);
    }
  }

  onDrop(event: DragEvent): void {
    const files = Array.from(event.dataTransfer?.files ?? []);
    if (files.length > 0) {
      event.preventDefault();
      event.stopPropagation();
    }
    for (const file of files) {
      // A remote client uploads every dropped file; the desktop inlines images only.
      if (this.vscode.isRemoteClient)
        this.upload(file, file.type.startsWith('image/') ? 'image' : 'file');
      else if (file.type.startsWith('image/'))
        this.readImage(file, file.type, false);
      else
        this.showError(
          'Unsupported image format — use PNG, JPEG, GIF, or WebP',
        );
    }
  }

  /**
   * A remote client's own file dialog: the host's native picker (`file:pick`)
   * would show the host machine's files. The input is created once per kind.
   */
  private pickRemote(kind: PickKind): void {
    let input = this.fileInputs.get(kind);
    if (!input) {
      input = this.document.createElement('input');
      input.type = 'file';
      input.multiple = true;
      if (kind === 'images') input.accept = 'image/*';
      input.style.display = 'none';
      input.tabIndex = -1;
      input.setAttribute('aria-hidden', 'true');
      const picker = input;
      picker.addEventListener('change', () => {
        const picked = Array.from(picker.files ?? []);
        // Cleared so picking the same file again fires `change`.
        picker.value = '';
        for (const file of picked)
          this.upload(file, kind === 'images' ? 'image' : 'file');
      });
      this.document.body.appendChild(input);
      this.fileInputs.set(kind, input);
    }
    input.click();
  }

  /** Upload one file of a remote client (RT-06) and keep its `uploadId`; the file's bytes stay off the draft. */
  private upload(file: File, kind: UploadKind): void {
    if (kind === 'image' && file.size > MAX_IMAGE_SIZE_BYTES) {
      this.showError('Image too large — 5MB max');
      return;
    }
    const bridge = remoteUploadBridge(this.document.defaultView);
    if (!bridge) {
      this.showError(
        `Could not upload ${file.name}. Reload the page and try again.`,
      );
      return;
    }
    const generation = this.uploadGeneration;
    const controller = new AbortController();
    this.pendingUploads.add(controller);
    this.pendingReads.update((count) => count + 1);
    let sent: Promise<unknown>;
    try {
      sent = bridge.upload(file, kind, controller.signal);
    } catch (cause: unknown) {
      sent = Promise.reject(cause);
    }
    void sent
      .then((reply) => {
        if (generation !== this.uploadGeneration) return;
        const ref = uploadedRef(reply, kind);
        if (!ref) {
          this.showError(`Could not upload ${file.name}. Try again.`);
          return;
        }
        if (kind === 'image') this.addUploadedImage(file, ref);
        else this.addUploadedFile(file, ref);
      })
      .catch((cause: unknown) => {
        // degradation-audit: reported — the bridge's fixed message (at most an HTTP status) is shown beside the composer.
        // A draft change aborted this upload or left it behind: nothing failed for the current draft.
        if (generation !== this.uploadGeneration) return;
        console.warn(
          '[ComposerAttachments] Upload failed',
          cause instanceof Error ? cause.message : typeof cause,
        );
        const reason =
          cause instanceof Error && cause.message ? ` ${cause.message}.` : '';
        this.showError(`Could not upload ${file.name}.${reason}`);
      })
      .finally(() => {
        // An upload aborted by a draft change was already uncounted there.
        if (this.pendingUploads.delete(controller))
          this.pendingReads.update((count) => count - 1);
      });
  }

  private addUploadedImage(file: File, ref: UploadedRef): void {
    const mediaType = ref.mediaType ?? file.type;
    this.images.update((images) => [
      ...images,
      {
        id: `img_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
        data: '',
        mediaType,
        dataUrl: '',
        name: file.name || `image.${mediaType.split('/')[1] ?? 'png'}`,
        uploadId: ref.uploadId,
      },
    ]);
  }

  private addUploadedFile(file: File, ref: UploadedRef): void {
    const name = file.name || 'file';
    const isText = this.filePicker.isFileSupported(name);
    this.files.update((files) => [
      ...files,
      {
        path: FILE_REF_PREFIX + ref.uploadId,
        name,
        size: ref.size,
        type: isText ? 'text' : 'binary',
        isLarge: ref.size > 1024 * 1024,
        tokenEstimate: isText ? Math.ceil(ref.size / 4) : 0,
        uploadId: ref.uploadId,
      },
    ]);
  }

  private readImage(file: File, declaredType: string, pasted: boolean): void {
    if (file.size > MAX_IMAGE_SIZE_BYTES) {
      this.showError('Image too large — 5MB max');
      return;
    }
    const reader = new FileReader();
    this.pendingReads.update((count) => count + 1);
    reader.onload = () => {
      try {
        const dataUrl = reader.result as string;
        const base64 = dataUrl.split(',')[1] ?? '';
        if (pasted && Math.floor(base64.length * 0.75) > MAX_IMAGE_SIZE_BYTES) {
          this.showError('Image too large — 5MB max');
          return;
        }
        const mediaType = resolveImageMediaType(declaredType, base64);
        if (!mediaType) {
          this.showError(
            'Unsupported image format — use PNG, JPEG, GIF, or WebP',
          );
          return;
        }
        this.images.update((images) => [
          ...images,
          {
            id: `img_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
            data: base64,
            mediaType,
            dataUrl,
            name: pasted
              ? `pasted-image.${mediaType.split('/')[1]}`
              : file.name,
          },
        ]);
      } finally {
        this.pendingReads.update((count) => count - 1);
      }
    };
    reader.onerror = () => {
      console.warn('[ComposerAttachments] Failed to read image file'); // degradation-audit: reported — shown beside the composer.
      this.showError('Could not read image. Try again.');
      this.pendingReads.update((count) => count - 1);
    };
    try {
      reader.readAsDataURL(file);
    } catch (cause: unknown) {
      // degradation-audit: reported — synchronous read failures are shown beside the composer.
      console.warn('[ComposerAttachments] Failed to read image file', cause);
      this.showError('Could not read image. Try again.');
      this.pendingReads.update((count) => count - 1);
    }
  }

  async pickFiles(): Promise<void> {
    if (this.vscode.isRemoteClient) {
      this.pickRemote('files');
      return;
    }
    const signal = this.beginPick('files');
    if (!signal) return;
    try {
      const result = await this.rpc.call(
        'file:pick',
        { multiple: true },
        {
          timeout: FILE_PICK_TIMEOUT_MS,
          signal,
        },
      );
      if (signal.aborted) return;
      if (!result.success) {
        this.showError('Could not attach files. Try again.');
        return;
      }
      if (!result.data?.files?.length) return;
      for (const file of result.data.files) {
        if (this.files().some((existing) => existing.path === file.path))
          continue;
        const name =
          file.path.replace(/\\/g, '/').split('/').pop() || file.path;
        const isText = this.filePicker.isFileSupported(file.path);
        this.files.update((files) => [
          ...files,
          {
            path: file.path,
            name,
            size: file.size,
            type: isText ? 'text' : 'binary',
            isLarge: file.size > 1024 * 1024,
            tokenEstimate: isText ? Math.ceil(file.size / 4) : 0,
          },
        ]);
      }
    } catch (cause: unknown) {
      // degradation-audit: reported — picker failures are visible beside the composer.
      console.error('[ComposerAttachments] Failed to pick files:', cause);
      this.showError('Could not attach files. Try again.');
    } finally {
      this.endPick('files', signal);
    }
  }

  async pickImages(): Promise<void> {
    if (this.vscode.isRemoteClient) {
      this.pickRemote('images');
      return;
    }
    const signal = this.beginPick('images');
    if (!signal) return;
    try {
      const result = await this.rpc.call(
        'file:pick-images',
        { multiple: true },
        {
          timeout: FILE_PICK_TIMEOUT_MS,
          signal,
        },
      );
      if (signal.aborted) return;
      if (!result.success) {
        this.showError('Could not attach images. Try again.');
        return;
      }
      if (result.data?.error) {
        this.showError(result.data.error);
        return;
      }
      if (!result.data?.images?.length) return;
      for (const image of result.data.images) {
        const mediaType = resolveImageMediaType(image.mediaType, image.data);
        const decodedBytes =
          Math.floor(image.data.length * 0.75) -
          (image.data.endsWith('==') ? 2 : image.data.endsWith('=') ? 1 : 0);
        if (!mediaType || decodedBytes > MAX_IMAGE_SIZE_BYTES) {
          this.showError(
            'Unsupported or oversized image — use PNG, JPEG, GIF, or WebP up to 5MB',
          );
          continue;
        }
        this.images.update((images) => [
          ...images,
          {
            id: `img_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
            data: image.data,
            mediaType,
            dataUrl: `data:${mediaType};base64,${image.data}`,
            name: image.name,
          },
        ]);
      }
    } catch (cause: unknown) {
      // degradation-audit: reported — picker failures are visible beside the composer.
      console.error('[ComposerAttachments] Failed to pick images:', cause);
      this.showError('Could not attach images. Try again.');
    } finally {
      this.endPick('images', signal);
    }
  }

  addFile(file: ChatFile): void {
    if (!this.files().some((existing) => existing.path === file.path))
      this.files.update((files) => [...files, file]);
  }

  remove(id: string): void {
    this.files.update((files) => files.filter((file) => file.path !== id));
    this.images.update((images) => images.filter((image) => image.id !== id));
  }

  removeSent(
    files: readonly ChatFile[],
    images: readonly ComposerImage[],
  ): void {
    const sentFiles = new Set(files);
    const sentImages = new Set(images);
    this.files.update((current) =>
      current.filter((file) => !sentFiles.has(file)),
    );
    this.images.update((current) =>
      current.filter((image) => !sentImages.has(image)),
    );
  }

  /** Puts sent attachments back in front of the current ones, skipping any already present. */
  restoreSent(
    files: readonly ChatFile[],
    images: readonly ComposerImage[],
  ): void {
    this.files.update((current) => {
      const present = new Set(current.map((file) => file.path));
      return [...files.filter((file) => !present.has(file.path)), ...current];
    });
    this.images.update((current) => {
      const present = new Set(current.map((image) => image.id));
      return [...images.filter((image) => !present.has(image.id)), ...current];
    });
  }

  snapshotForSend(): {
    options: Pick<SendMessageOptions, 'files' | 'images'>;
    attachments: { files: ChatFile[]; images: ComposerImage[] };
    removeSent: () => void;
    restoreSent: () => void;
  } {
    const files = this.files();
    const images = this.images();
    return {
      options: this.toSendOptions(),
      attachments: { files, images },
      removeSent: () => this.removeSent(files, images),
      restoreSent: () => this.restoreSent(files, images),
    };
  }

  clear(): void {
    this.files.set([]);
    this.images.set([]);
    this.error.set(null);
    if (this.errorTimeout) clearTimeout(this.errorTimeout);
    this.errorTimeout = null;
  }

  restore(files: ChatFile[], images: ComposerImage[]): void {
    this.abortPendingPicks();
    this.files.set(files);
    this.images.set(images);
  }

  toSendOptions(): Pick<SendMessageOptions, 'files' | 'images'> {
    const files = this.files().map(fileForSend);
    const images = this.images().map(imageForSend);
    return {
      files: files.length ? files : undefined,
      images: images.length ? images : undefined,
    };
  }
}
