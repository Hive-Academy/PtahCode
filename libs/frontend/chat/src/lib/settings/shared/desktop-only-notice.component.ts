import { ChangeDetectionStrategy, Component, input } from '@angular/core';
import { LucideAngularModule, Monitor } from 'lucide-angular';

/** The default reason: the values around the notice stay readable, only the write is refused. */
export const DESKTOP_ONLY_TEXT = 'Change this in the desktop app.';

/**
 * One short, visible reason why the controls next to it are off on a paired phone or browser.
 *
 * It only renders text: the section decides when to show it, with `VSCodeService.isAvailableRemotely(method)`.
 * Give the host an `id` and point `aria-describedby` of a disabled control at it.
 */
@Component({
  selector: 'ptah-desktop-only-notice',
  standalone: true,
  imports: [LucideAngularModule],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: {
    class:
      'flex min-w-0 items-start gap-ptah-inline text-xs text-base-content-muted',
    'data-desktop-only-notice': '',
  },
  template: `
    <lucide-angular
      [img]="MonitorIcon"
      class="size-[var(--ptah-icon-sm)] shrink-0"
      aria-hidden="true"
    />
    <span class="min-w-0 break-words">{{ text() }}</span>
  `,
})
export class DesktopOnlyNoticeComponent {
  readonly text = input(DESKTOP_ONLY_TEXT);

  protected readonly MonitorIcon = Monitor;
}
