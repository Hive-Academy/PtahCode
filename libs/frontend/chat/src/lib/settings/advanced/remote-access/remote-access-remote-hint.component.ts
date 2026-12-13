import { ChangeDetectionStrategy, Component } from '@angular/core';
import { PtahFormSectionComponent } from '@ptah-extension/ui';
import { REMOTE_HINT_TEXT } from './remote-access-view';

/**
 * X1: the static remote access placeholder for a remote (paired browser) client
 * (design 6.3, R-P1-31). No switch, counts, URL, status, device names, command or link.
 * It injects nothing, so it can never call an RPC or read a push.
 */
@Component({
  selector: 'ptah-remote-access-remote-hint',
  standalone: true,
  imports: [PtahFormSectionComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <ptah-form-section heading="Remote access" [level]="3" wide flushInGlass>
      <p class="text-base-content-muted" data-testid="remote-access-remote-hint">{{ text }}</p>
    </ptah-form-section>
  `,
})
export class RemoteAccessRemoteHintComponent {
  protected readonly text = REMOTE_HINT_TEXT;
}
