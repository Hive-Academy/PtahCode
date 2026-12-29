import {
  ChangeDetectionStrategy,
  Component,
  ElementRef,
  OnDestroy,
  OnInit,
  computed,
  inject,
  signal,
  viewChild,
} from '@angular/core';
import {
  PtahAlertComponent,
  PtahButtonDirective,
  PtahDisclosureComponent,
  PtahFieldComponent,
  PtahFormActionsComponent,
  PtahFormSectionComponent,
  PtahInputDirective,
  PtahSettingRowComponent,
  PtahSkeletonComponent,
  PtahStatusComponent,
  PtahToggleDirective,
} from '@ptah-extension/ui';
import { BrowserProfileCardComponent } from './browser-profile-card.component';
import { BrowserProfileMessageComponent } from './browser-profile-message.component';
import {
  SESSION_KINDS,
  profileIdError,
  retentionError,
  withProfile,
} from './browser-profiles-policy';
import { BrowserProfilesStore } from './browser-profiles.store';
import { BrowserRightsDialogComponent } from './browser-rights-dialog.component';
import { BrowserSessionRightsComponent } from './browser-session-rights.component';

/** The lists of a listed profile show their own rejected entries. */
const SITE_LIST_KEY =
  /^browser\.profile\.([^.]+)\.(?:read|act|evaluate)Origins$/;

/**
 * Settings > Advanced > Browser profiles (TASK_2026_2543_3096): what agents may do in a real,
 * signed-in Chrome profile. This page is the only place where these rights can grow.
 * `SettingsComponent` shows it only in the desktop window, never in VS Code or a remote client.
 */
@Component({
  selector: 'ptah-browser-profiles-page',
  standalone: true,
  imports: [
    BrowserProfileCardComponent,
    BrowserProfileMessageComponent,
    BrowserRightsDialogComponent,
    BrowserSessionRightsComponent,
    PtahAlertComponent,
    PtahButtonDirective,
    PtahDisclosureComponent,
    PtahFieldComponent,
    PtahFormActionsComponent,
    PtahFormSectionComponent,
    PtahInputDirective,
    PtahSettingRowComponent,
    PtahSkeletonComponent,
    PtahStatusComponent,
    PtahToggleDirective,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: {
    class: 'block',
    // The user closes the sign-in window in Chrome and comes back: read the window states again.
    '(window:focus)': 'store.refresh()',
  },
  templateUrl: './browser-profiles-page.component.html',
})
export class BrowserProfilesPageComponent implements OnInit, OnDestroy {
  protected readonly store = inject(BrowserProfilesStore);
  protected readonly kinds = SESSION_KINDS;
  protected readonly moreOpen = signal(false);
  protected readonly newProfileId = signal('');
  protected readonly idError = signal<string | null>(null);
  protected readonly retentionError = computed(() => {
    const draft = this.store.draft();
    return draft ? retentionError(draft.auditRetentionDays) : null;
  });
  protected readonly otherRejected = computed(() => {
    const listed = this.store.draft()?.profiles ?? [];
    return (this.store.state()?.rejectedEntries ?? []).filter((entry) => {
      const id = SITE_LIST_KEY.exec(entry.key)?.[1];
      return id === undefined || !listed.includes(id);
    });
  });

  private readonly accessSection =
    viewChild<PtahFormSectionComponent>('access');
  private readonly profilesSection =
    viewChild<PtahFormSectionComponent>('profiles');
  private readonly mainSwitch =
    viewChild<ElementRef<HTMLInputElement>>('mainSwitch');
  private readonly newId = viewChild<ElementRef<HTMLInputElement>>('newId');

  ngOnInit(): void {
    void this.store.refresh();
  }

  ngOnDestroy(): void {
    this.store.cancelSave();
  }

  protected setEnabled(enabled: boolean): void {
    this.store.edit((draft) => ({ ...draft, enabled }));
  }

  protected setRetention(auditRetentionDays: number): void {
    this.store.edit((draft) => ({ ...draft, auditRetentionDays }));
  }

  protected setChromePath(value: string): void {
    this.store.edit((draft) => ({ ...draft, chromePath: value.trim() }));
  }

  protected onIdInput(value: string): void {
    this.newProfileId.set(value);
    this.idError.set(null);
  }

  protected addProfile(): void {
    const id = this.newProfileId().trim();
    const error = profileIdError(id, this.store.draft()?.profiles ?? []);
    this.idError.set(error);
    if (error === null) {
      this.store.edit((draft) => withProfile(draft, id));
      this.newProfileId.set('');
    }
    this.newId()?.nativeElement.focus();
  }

  // The control that was used disappears after each of these actions, so the focus moves.
  protected focusProfiles(): void {
    this.profilesSection()?.focusHeading();
  }

  protected async allowPending(): Promise<void> {
    if (await this.store.confirmPending()) this.accessSection()?.focusHeading();
  }

  protected async discardPending(): Promise<void> {
    if (await this.store.discardPending()) this.accessSection()?.focusHeading();
  }

  protected async revoke(): Promise<void> {
    if (await this.store.revoke()) this.mainSwitch()?.nativeElement.focus();
  }
}
