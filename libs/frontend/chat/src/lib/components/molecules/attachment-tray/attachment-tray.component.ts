import {
  ChangeDetectionStrategy,
  Component,
  inject,
  input,
} from '@angular/core';
import { Image, LucideAngularModule, X } from 'lucide-angular';
import { FileTagComponent } from '../../file-suggestions/file-tag.component';
import { ComposerAttachmentsService } from '../../../services/composer-attachments.service';

import {
  PtahButtonDirective,
  PtahIconButtonDirective,
} from '@ptah-extension/ui';
@Component({
  selector: 'ptah-attachment-tray',
  standalone: true,
  imports: [
    LucideAngularModule,
    FileTagComponent,
    PtahButtonDirective,
    PtahIconButtonDirective,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @if (showError() && attachments.error()) {
      <div
        class="flex items-center gap-1.5 text-xs text-error px-2 pb-1.5"
        role="alert"
        aria-live="polite"
      >
        {{ attachments.error() }}
      </div>
    }
    @if (
      showChips() && (attachments.files().length || attachments.images().length)
    ) {
      <div
        class="ptah-fold-fade flex flex-wrap gap-2 px-3 pt-3 compact:flex-nowrap compact:overflow-x-auto compact:overflow-y-hidden compact:pb-1"
        (focusin)="scrollFocusedChipIntoView($event)"
      >
        @for (file of attachments.files(); track file.path) {
          <ptah-file-tag
            [file]="file"
            (removeFile)="attachments.remove(file.path)"
          />
        }
        @for (image of attachments.images(); track image.id) {
          <div
            class="relative group compact:flex compact:shrink-0 compact:items-center compact:gap-1"
            [attr.title]="image.name"
          >
            <div class="relative">
              @if (image.data) {
                <div
                  class="w-16 h-16 compact:w-12 compact:h-12 rounded-lg border border-base-300 bg-cover bg-center"
                  [style.background-image]="'url(' + image.dataUrl + ')'"
                  [attr.aria-label]="image.name"
                  role="img"
                ></div>
              } @else {
                <!-- No bytes here (a remote upload, or another device's queued image): no empty data: URL. -->
                <div
                  class="w-16 h-16 compact:w-12 compact:h-12 rounded-lg border border-base-300 bg-base-200 flex items-center justify-center text-base-content-muted"
                  [attr.aria-label]="image.name"
                  role="img"
                  data-testid="attachment-image-placeholder"
                >
                  <lucide-angular
                    [img]="ImageIcon"
                    class="w-6 h-6"
                    aria-hidden="true"
                  />
                </div>
              }
              @if (imagesBlocked()) {
                <!-- The target cannot take images: the chip stays, flagged in text (Req 1.6). -->
                <span
                  class="absolute top-1 left-1 whitespace-nowrap rounded bg-base-100 px-1 text-[9px] font-semibold text-state-need border border-current compact:px-0.5 compact:text-[8px]"
                  aria-hidden="true"
                  ><span class="compact:hidden">Can't send</span
                  ><span class="hidden compact:inline">Blocked</span></span
                >
                <span class="sr-only" data-testid="attachment-image-blocked"
                  >Can't send</span
                >
              }
              <div
                class="absolute bottom-0 left-0 right-0 bg-base-100/90 rounded-b-lg px-1 py-0.5"
              >
                <span
                  class="text-[9px] text-base-content truncate block"
                  dir="auto"
                  >{{ image.name }}</span
                >
              </div>
            </div>
            <span class="absolute -top-1.5 -right-1.5 compact:static"
              ><button
                ptahIconButton
                variant="danger"
                size="xs"
                [label]="'Remove ' + image.name"
                [class]="
                  (imagesBlocked()
                    ? 'opacity-100'
                    : 'opacity-0 group-hover:opacity-100 focus-visible:opacity-100') +
                  ' compact:!opacity-100 compact:scroll-m-1'
                "
                type="button"
                (click)="attachments.remove(image.id)"
              >
                <lucide-angular [img]="XIcon" class="w-3 h-3" /></button
            ></span>
          </div>
        }
      </div>
    }
    @if (showPickButtons()) {
      <div class="flex flex-wrap gap-2 px-2 pt-2">
        <button
          type="button"
          ptahButton
          variant="ghost"
          aria-label="Attach files"
          (click)="attachments.pickFiles()"
        >
          Attach files
        </button>
        <button
          type="button"
          ptahButton
          variant="ghost"
          aria-label="Attach images"
          (click)="attachments.pickImages()"
        >
          Attach images
        </button>
      </div>
      <div
        class="mx-2 mt-2 rounded-lg border border-dashed border-base-300 p-2 text-xs text-base-content-muted"
        role="group"
        aria-label="Drop image attachments here"
        (dragover)="$event.preventDefault()"
        (drop)="attachments.onDrop($event)"
      >
        Drop images here
      </div>
    }
  `,
})
export class AttachmentTrayComponent {
  readonly attachments = inject(ComposerAttachmentsService);
  readonly showPickButtons = input(true);
  readonly showError = input(true);
  readonly showChips = input(true);
  /** The target cannot take images: each image chip says "Can't send" and keeps its remove button visible. */
  readonly imagesBlocked = input(false);
  protected readonly XIcon = X;
  protected readonly ImageIcon = Image;

  /**
   * Keyboard focus can reach a button that a compact scrolling row has moved out of view.
   * Bring that button into view, with no smooth scroll, so its focus ring stays visible.
   */
  scrollFocusedChipIntoView(event: FocusEvent): void {
    const target = event.target;
    if (target instanceof HTMLButtonElement) {
      target.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    }
  }
}
