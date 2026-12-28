import {
  Component,
  input,
  output,
  ChangeDetectionStrategy,
} from '@angular/core';
import { ChatFile } from '../../services';

import { PtahIconButtonDirective } from '@ptah-extension/ui';
/**
 * File Tag Component - Compact Chip for Selected Files
 * - Displays included file as a small removable chip
 * - Shows icon + truncated name + remove button
 * - Tooltip for full path and metadata
 * - No preview - keep it minimal
 */
@Component({
  selector: 'ptah-file-tag',
  standalone: true,
  imports: [PtahIconButtonDirective],

  template: `
    <div
      class="badge badge-lg gap-1 pr-1 bg-base-200 border-base-300 max-w-48 compact:!h-auto compact:!min-h-11"
      [class.border-warning]="file().isLarge"
      [attr.title]="getTooltipText()"
    >
      <!-- File Icon -->
      <span class="text-xs">{{ getFileIcon() }}</span>

      <!-- File Name (truncated) -->
      <span class="truncate text-xs">{{ file().name }}</span>

      <!-- Remove Button -->
      <button
        ptahIconButton size="xs" [label]="'Remove ' + file().name"
        (click)="removeFile.emit(); $event.stopPropagation()"
        type="button"
      >
        ✕
      </button>
    </div>
  `,
  styles: [],
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class FileTagComponent {
  readonly file = input.required<ChatFile>();
  readonly removeFile = output<void>();

  getFileIcon(): string {
    const fileType = this.file().type;
    if (fileType === 'image') return '🖼️';
    if (fileType === 'text') return '📄';
    return '📦';
  }

  private formatSize(size: number): string {
    if (size < 1024) return `${size}B`;
    if (size < 1024 * 1024) return `${(size / 1024).toFixed(1)}KB`;
    return `${(size / 1024 / 1024).toFixed(1)}MB`;
  }

  getTooltipText(): string {
    const file = this.file();
    const parts = [`${file.path}`];

    if (file.size > 0) {
      parts.push(`Size: ${this.formatSize(file.size)}`);
    }

    if (file.isLarge) {
      parts.push('⚠️ Large file');
    }

    return parts.join('\n');
  }
}
