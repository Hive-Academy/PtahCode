import {
  ChangeDetectionStrategy,
  Component,
  computed,
  inject,
  input,
  output,
  signal,
} from '@angular/core';
import type {
  BrowserPolicyRejectedEntryView,
  BrowserProfileRightsView,
  BrowserProfileWindowState,
} from '@ptah-extension/shared';
import {
  PtahButtonDirective,
  PtahInlineConfirmComponent,
  PtahSettingRowComponent,
  PtahStatusComponent,
  PtahToggleDirective,
  type PtahStatus,
} from '@ptah-extension/ui';
import { BrowserProfileMessageComponent } from './browser-profile-message.component';
import {
  rightsOf,
  withoutProfile,
  type SiteList,
} from './browser-profiles-policy';
import { BrowserProfilesStore } from './browser-profiles.store';
import { BrowserSiteListComponent } from './browser-site-list.component';

interface WindowView {
  readonly status: PtahStatus;
  readonly label: string;
  readonly detail: string | null;
}

const WINDOWS: Readonly<Record<BrowserProfileWindowState, WindowView>> = {
  closed: { status: 'queued', label: 'Not open', detail: null },
  'sign-in-window': {
    status: 'needs-review',
    label: 'Sign-in window is open',
    detail: 'Agents cannot use this profile until you close that window.',
  },
  'agent-session': {
    status: 'running',
    label: 'In use by an agent',
    detail: null,
  },
  'in-use': {
    status: 'warning',
    label: 'Open in another Chrome',
    detail:
      'Close that Chrome before you sign in or let an agent use this profile.',
  },
};

const SITE_LISTS: readonly {
  key: SiteList;
  heading: string;
  description: string;
}[] = [
  {
    key: 'readOrigins',
    heading: 'Read',
    description: 'Agents can open these sites and see what is on the page.',
  },
  {
    key: 'actOrigins',
    heading: 'Click and type',
    description: 'Agents can also click and type as you on these sites.',
  },
  {
    key: 'evaluateOrigins',
    heading: 'Run scripts',
    description: 'Agents can also run their own code in pages of these sites.',
  },
];

/** One profile: its window, its actions, and what agents may do in it. */
@Component({
  selector: 'ptah-browser-profile-card',
  standalone: true,
  imports: [
    BrowserProfileMessageComponent,
    BrowserSiteListComponent,
    PtahButtonDirective,
    PtahInlineConfirmComponent,
    PtahSettingRowComponent,
    PtahStatusComponent,
    PtahToggleDirective,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: {
    class:
      'flex min-w-0 flex-col gap-[var(--ptah-gap-group)] rounded-[var(--ptah-card-radius)] border border-surface-border p-[var(--ptah-surface-pad)] text-sm',
    role: 'group',
    '[attr.aria-label]': "'Profile ' + profileId()",
    '[attr.data-testid]': "'browser-profile-' + profileId()",
  },
  template: `
    <div class="flex flex-wrap items-center gap-[var(--ptah-gap-controls)]">
      <h3 class="font-mono font-semibold [overflow-wrap:anywhere]">
        {{ profileId() }}
      </h3>
      @if (saved()) {
        <ptah-status
          [status]="window().status"
          [label]="window().label"
          data-testid="browser-profile-window"
        />
      } @else {
        <ptah-status status="warning" label="Not saved" />
      }
      @if (saved() && windowState() !== 'closed') {
        <button
          type="button"
          ptahButton
          variant="ghost"
          size="xs"
          (click)="store.refresh()"
        >
          Check again
        </button>
      }
    </div>
    @if (!saved()) {
      <p class="text-base-content-muted" data-testid="browser-profile-unsaved">
        Save this page before you sign in to this profile.
      </p>
    } @else {
      @if (window().detail; as detail) {
        <p class="text-base-content-muted">{{ detail }}</p>
      }
    }

    @if (confirmingErase()) {
      <ptah-inline-confirm
        [message]="'Erase all data of ' + profileId() + '?'"
        detail="You lose its sign-ins, cookies, history, saved passwords and extensions. You cannot undo this."
        confirmLabel="Erase data"
        tone="danger"
        buttonSize="sm"
        confirmTestId="browser-profile-erase-confirm"
        (confirm)="erase()"
        (cancelled)="confirmingErase.set(false)"
      />
    } @else {
      <div class="flex flex-wrap gap-[var(--ptah-gap-controls)]">
        @if (saved()) {
          <button
            type="button"
            ptahButton
            variant="secondary"
            [busy]="store.busy() === 'sign-in:' + profileId()"
            [disabled]="otherBusy('sign-in')"
            [attr.aria-label]="'Sign in to profile ' + profileId()"
            (click)="store.signIn(profileId())"
          >
            Sign in to profile
          </button>
          <button
            type="button"
            ptahButton
            variant="ghost"
            [busy]="store.busy() === 'erase:' + profileId()"
            [disabled]="otherBusy('erase')"
            [attr.aria-label]="'Erase data of profile ' + profileId()"
            (click)="confirmingErase.set(true)"
          >
            Erase data
          </button>
        }
        <button
          type="button"
          ptahButton
          variant="ghost"
          [attr.aria-label]="'Remove profile ' + profileId()"
          (click)="remove()"
        >
          Remove
        </button>
      </div>
    }
    <ptah-browser-profile-message [place]="place()" />

    <div
      class="grid gap-[var(--ptah-gap-section)] [@container(min-width:1100px)]:grid-cols-3"
    >
      @for (list of lists; track list.key) {
        <ptah-browser-site-list
          [profileId]="profileId()"
          [heading]="list.heading"
          [description]="list.description"
          [sites]="rights()[list.key]"
          [rejected]="rejectedFor(list.key)"
          (sitesChange)="setSites(list.key, $event)"
          [attr.data-testid]="'browser-sites-' + list.key"
        />
      }
    </div>
    <ptah-setting-row
      label="Allow downloads"
      hint="Agents can save files from the listed sites to this computer."
      [controlId]="'browser-downloads-' + profileId()"
      controlAlign="end"
      edgePadding="trim"
      [compactSplit]="true"
    >
      <input
        type="checkbox"
        ptahToggle
        [id]="'browser-downloads-' + profileId()"
        [checked]="rights().allowDownloads"
        (change)="setDownloads($event)"
      />
    </ptah-setting-row>
  `,
})
export class BrowserProfileCardComponent {
  protected readonly store = inject(BrowserProfilesStore);
  readonly profileId = input.required<string>();
  /** The card is removed with its focus, so the page moves the focus. */
  readonly removed = output<void>();

  protected readonly lists = SITE_LISTS;
  protected readonly confirmingErase = signal(false);
  protected readonly place = computed(
    () => `profile:${this.profileId()}` as const,
  );
  /** The host knows only profiles in the settings file. */
  protected readonly saved = computed(
    () =>
      this.store.state()?.policy.profiles.includes(this.profileId()) ?? false,
  );
  protected readonly windowState = computed<BrowserProfileWindowState>(
    () => this.store.state()?.windows[this.profileId()] ?? 'closed',
  );
  protected readonly window = computed(() => WINDOWS[this.windowState()]);
  protected readonly rights = computed<BrowserProfileRightsView>(() => {
    const draft = this.store.draft();
    return draft
      ? rightsOf(draft, this.profileId())
      : {
          readOrigins: [],
          actOrigins: [],
          evaluateOrigins: [],
          allowDownloads: false,
        };
  });

  protected otherBusy(action: 'sign-in' | 'erase'): boolean {
    const busy = this.store.busy();
    return busy !== null && busy !== `${action}:${this.profileId()}`;
  }

  protected rejectedFor(
    list: SiteList,
  ): readonly BrowserPolicyRejectedEntryView[] {
    const key = `browser.profile.${this.profileId()}.${list}`;
    return (this.store.state()?.rejectedEntries ?? []).filter(
      (entry) => entry.key === key,
    );
  }

  protected setSites(list: SiteList, sites: readonly string[]): void {
    this.setRights({ [list]: sites });
  }

  private setRights(change: Partial<BrowserProfileRightsView>): void {
    const id = this.profileId();
    this.store.edit((draft) => ({
      ...draft,
      profile: {
        ...draft.profile,
        [id]: { ...rightsOf(draft, id), ...change },
      },
    }));
  }

  protected setDownloads(event: Event): void {
    this.setRights({
      allowDownloads: (event.target as HTMLInputElement).checked,
    });
  }

  protected erase(): void {
    this.confirmingErase.set(false);
    void this.store.erase(this.profileId());
  }

  protected remove(): void {
    const id = this.profileId();
    this.store.edit((draft) => withoutProfile(draft, id));
    this.removed.emit();
  }
}
