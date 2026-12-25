import {
  ChangeDetectionStrategy,
  Component,
  computed,
  inject,
  input,
} from '@angular/core';
import type {
  BrowserClickTypeApprovalView,
  BrowserEvaluateApprovalView,
  BrowserMaxCapabilityView,
  BrowserSessionKindView,
} from '@ptah-extension/shared';
import {
  PtahFieldComponent,
  PtahRichSelectComponent,
  type PtahSelectOption,
} from '@ptah-extension/ui';
import type { KindAccess, KindApproval } from './browser-profiles-policy';
import { BrowserProfilesStore } from './browser-profiles.store';

const KIND_TEXT: Readonly<
  Record<BrowserSessionKindView, { heading: string; description: string }>
> = {
  main: {
    heading: 'Main chat',
    description: 'A chat that you opened, and its subagents.',
  },
  child: {
    heading: 'Child session',
    description: 'A chat that another session started.',
  },
  unattended: {
    heading: 'Unattended work',
    description: 'CLI agents, scheduled jobs and other work without a chat.',
  },
};
const CAPABILITIES: readonly PtahSelectOption<BrowserMaxCapabilityView>[] = [
  { value: 'read', label: 'Read' },
  { value: 'act', label: 'Read, click and type' },
  { value: 'act-evaluate', label: 'Read, click, type and run scripts' },
];
const CLICK_TYPE: readonly PtahSelectOption<BrowserClickTypeApprovalView>[] = [
  { value: 'always', label: 'Ask every time' },
  { value: 'first-per-origin', label: 'Ask once for each site' },
  { value: 'never', label: 'Allow without asking' },
];
const EVALUATE: readonly PtahSelectOption<BrowserEvaluateApprovalView>[] = [
  { value: 'always', label: 'Ask every time' },
  { value: 'never', label: 'Allow without asking' },
];

/** The browser, the highest right and the approvals of one session kind. */
@Component({
  selector: 'ptah-browser-session-rights',
  standalone: true,
  imports: [PtahFieldComponent, PtahRichSelectComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: {
    class:
      'flex min-w-0 flex-col gap-[var(--ptah-gap-field)] border-b border-surface-border pb-[var(--ptah-gap-group)] last:border-b-0 last:pb-0',
    role: 'group',
    '[attr.aria-label]': 'text().heading',
    '[attr.data-testid]': "'browser-session-' + kind()",
  },
  template: `
    <div class="flex flex-col gap-[var(--ptah-gap-label)] text-sm">
      <h3 class="font-semibold">{{ text().heading }}</h3>
      <p class="text-base-content-muted">{{ text().description }}</p>
      @if (kind() === 'unattended') {
        <p data-testid="browser-unattended-note">
          Nobody can answer an approval here, so Ptah refuses an action that
          needs one.
        </p>
      }
    </div>
    @if (access(); as access) {
      <div
        class="grid items-start gap-[var(--ptah-gap-field)] [@container(min-width:900px)]:grid-cols-2"
      >
        <ptah-field label="Browser">
          <ptah-select
            [options]="profiles()"
            [value]="access.profile"
            (valueChange)="setAccess({ profile: $event ?? '' })"
            data-testid="browser-kind-profile"
          />
        </ptah-field>
        <ptah-field label="Highest right">
          <ptah-select
            [options]="capabilities"
            [value]="access.maxCapability"
            (valueChange)="$event && setAccess({ maxCapability: $event })"
            data-testid="browser-kind-capability"
          />
        </ptah-field>
        @if (approval(); as approval) {
          <ptah-field label="Approval for click and type">
            <ptah-select
              [options]="clickTypeOptions"
              [value]="approval.clickType"
              (valueChange)="$event && setApproval({ clickType: $event })"
              data-testid="browser-kind-click-type"
            />
          </ptah-field>
          <ptah-field label="Approval for scripts">
            <ptah-select
              [options]="evaluateOptions"
              [value]="approval.evaluate"
              (valueChange)="$event && setApproval({ evaluate: $event })"
              data-testid="browser-kind-evaluate"
            />
          </ptah-field>
        }
      </div>
    }
  `,
})
export class BrowserSessionRightsComponent {
  private readonly store = inject(BrowserProfilesStore);
  readonly kind = input.required<BrowserSessionKindView>();

  protected readonly capabilities = CAPABILITIES;
  protected readonly clickTypeOptions = CLICK_TYPE;
  protected readonly evaluateOptions = EVALUATE;
  protected readonly text = computed(() => KIND_TEXT[this.kind()]);
  protected readonly access = computed(
    () => this.store.draft()?.access[this.kind()],
  );
  protected readonly approval = computed(
    () => this.store.draft()?.approval[this.kind()],
  );
  protected readonly profiles = computed<readonly PtahSelectOption<string>[]>(
    () => [
      {
        value: '',
        label: 'Temporary browser',
        description: 'Without your sign-ins',
      },
      ...(this.store.draft()?.profiles ?? []).map((id) => ({
        value: id,
        label: id,
        description: 'Real browser profile',
      })),
    ],
  );

  protected setAccess(change: Partial<KindAccess>): void {
    const kind = this.kind();
    this.store.edit((draft) => ({
      ...draft,
      access: { ...draft.access, [kind]: { ...draft.access[kind], ...change } },
    }));
  }

  protected setApproval(change: Partial<KindApproval>): void {
    const kind = this.kind();
    this.store.edit((draft) => ({
      ...draft,
      approval: {
        ...draft.approval,
        [kind]: { ...draft.approval[kind], ...change },
      },
    }));
  }
}
