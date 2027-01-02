import {
  ChangeDetectionStrategy,
  Component,
  OnChanges,
  computed,
  input,
  output,
  signal,
} from '@angular/core';
import type { BotSummary, BotsListResult } from '@ptah-extension/shared';
import {
  PtahBadgeDirective,
  PtahButtonDirective,
  PtahStatusComponent,
} from '@ptah-extension/ui';
import {
  Bot,
  Code,
  LucideAngularModule,
  MessageSquare,
  Shield,
  Sparkles,
  Wrench,
} from 'lucide-angular';
import type { AvatarState } from './bot-avatar-cache';
import { avatarErrorMessage, botErrorMessage } from './bot-error-messages';

@Component({
  selector: 'ptah-bot-list-row',
  standalone: true,
  imports: [
    PtahBadgeDirective,
    PtahButtonDirective,
    PtahStatusComponent,
    LucideAngularModule,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @if (unreadable(); as item) {
      <div
        class="p-3"
        role="note"
        [attr.aria-label]="'Unreadable bot ' + item.id"
      >
        <p>Unreadable bot {{ item.id }}</p>
        @if (item.schemaVersion !== undefined) {
          <p>Format version {{ item.schemaVersion }}</p>
        }
        @for (
          diagnostic of item.diagnostics;
          track diagnostic.code + ':' + $index
        ) {
          <p>{{ diagnosticMessage(diagnostic.code) }}</p>
        }
      </div>
    } @else if (bot(); as item) {
      <div class="row-shell">
        <button
          type="button"
          class="bot-row"
          [attr.aria-label]="accessibleName()"
          [attr.title]="accessibleName()"
          [attr.aria-current]="selected() ? 'true' : null"
          (click)="selectedBot.emit(item.id)"
        >
          <span class="avatar" aria-hidden="true">
            @if (imageUrl(); as url) {
              <img
                [src]="url"
                alt=""
                width="32"
                height="32"
                (error)="imageFailed.set(true)"
              />
            } @else {
              <lucide-icon [img]="avatarIcon()" [size]="24" />
            }
          </span>
          <span class="name">{{ item.name }}</span>
          @if (item.description) {
            <span class="description">{{ item.description }}</span>
          }
          <span class="metadata">
            <ptah-status
              [status]="status() === 'enabled' ? 'online' : 'pending'"
              [label]="statusLabel()"
            />
            <span ptahBadge>{{
              item.scope.kind === 'user' ? 'User' : 'Workspace'
            }}</span>
            <span class="font-mono">{{ runtimeLabel() }}</span>
            <span>{{ lastEdit() }}</span>
          </span>
        </button>
        @if (canTalk()) {
          <button
            type="button"
            ptahButton
            variant="ghost"
            size="xs"
            class="talk-btn"
            data-testid="row-talk-to-bot"
            [attr.aria-label]="talkAccessibleName()"
            title="Talk to bot"
            (click)="talkToBot.emit(item.id)"
          >
            <lucide-icon [img]="talkIcon" [size]="14" aria-hidden="true" />
            <span class="talk-label">Talk to bot</span>
          </button>
        }
      </div>
      @if (avatarFailed()) {
        <p class="px-3 text-xs">{{ avatarError() }}</p>
        <button
          type="button"
          (click)="retryAvatar()"
          [attr.aria-label]="'Retry avatar for ' + item.name"
        >
          Retry avatar
        </button>
      }
    }
  `,
  styles: [
    `
      :host {
        display: block;
        container-type: inline-size;
      }
      .row-shell {
        display: flex;
        align-items: center;
        gap: 6px;
      }
      .bot-row {
        display: grid;
        grid-template-columns: 32px minmax(0, 1fr);
        gap: 4px 8px;
        flex: 1 1 auto;
        min-width: 0;
        text-align: left;
        padding: 10px 12px;
        border: 1px solid transparent;
        border-radius: var(--glass-radius-inner, 8px);
        background: transparent;
        position: relative;
      }
      .talk-btn {
        flex-shrink: 0;
      }
      /* Icon only in the narrow list: the text would cut the bot name. */
      .talk-label {
        display: none;
      }
      @container (min-width: 420px) {
        .talk-label {
          display: inline;
        }
      }
      .bot-row:hover {
        background: var(--surface-1);
      }
      .bot-row[aria-current='true'] {
        background: var(--surface-2);
        border-color: transparent;
      }
      .bot-row[aria-current='true']::before {
        content: '';
        position: absolute;
        left: -1px;
        top: 10px;
        bottom: 10px;
        width: 3px;
        border-radius: 3px;
        background: var(--ptah-btn-primary-bg);
      }
      .avatar {
        grid-row: 1 / 4;
        display: flex;
        align-items: center;
      }
      img {
        object-fit: cover;
        border-radius: 6px;
      }
      .name {
        font-weight: 600;
      }
      .name,
      .description {
        min-width: 0;
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
      }
      .description,
      .metadata {
        grid-column: 2;
        color: var(--bcm);
      }
      .metadata {
        display: flex;
        flex-wrap: wrap;
        gap: 4px 8px;
        align-items: center;
        font-size: 0.75rem;
      }
      @media (max-width: 639.98px),
        (max-height: 499.98px) and (max-width: 1023.98px) {
        .bot-row {
          min-height: 44px;
        }
        button:not(.bot-row) {
          min-height: 44px;
          min-width: 44px;
        }
      }
      button:focus-visible {
        outline: 2px solid var(--ptah-btn-primary-bg);
        outline-offset: 2px;
      }
    `,
  ],
})
export class BotListRowComponent implements OnChanges {
  public readonly bot = input<BotSummary | null>(null);
  public readonly unreadable = input<
    BotsListResult['unreadable'][number] | null
  >(null);
  public readonly avatar = input<AvatarState | null>(null);
  public readonly selected = input(false);
  public readonly executionAvailable = input(false);
  /** Parent supplies the same localized relative edit text used in the accessible name. */
  public readonly lastEdit = input('');
  public readonly selectedBot = output<string>();
  public readonly talkToBot = output<string>();
  public readonly avatarNeeded = output<string>();
  public readonly avatarRetry = output<string>();
  protected readonly talkIcon = MessageSquare;
  protected readonly canTalk = computed(
    () => this.executionAvailable() && this.status() === 'enabled',
  );
  protected diagnosticMessage(code: string): string {
    const message = botErrorMessage(code);
    return message === botErrorMessage()
      ? 'This bot could not be read.'
      : message;
  }
  protected readonly imageFailed = signal(false);
  private readonly requested = new Set<string>();
  private previousImage: string | null = null;
  protected readonly status = computed(() =>
    this.bot()?.archivedAt != null
      ? 'archived'
      : this.bot()?.enabled
        ? 'enabled'
        : 'disabled',
  );
  protected readonly statusLabel = computed(() => {
    const status = this.status();
    return status[0].toUpperCase() + status.slice(1);
  });
  public readonly runtimeLabel = computed(() => {
    const runtime = this.bot()?.runtime;
    if (!runtime || runtime.kind === 'default') return 'Default';
    if (runtime.kind === 'main')
      return `${runtime.providerId} ${runtime.model}`;
    const target =
      runtime.target.kind === 'system'
        ? `System lane: ${runtime.target.cli}`
        : `ptah-cli: ${runtime.target.ptahCliId}`;
    return `${target}${runtime.model ? ' ' + runtime.model : runtime.modelTier ? ' ' + runtime.modelTier : ''}`;
  });
  public readonly accessibleName = computed(() => {
    const bot = this.bot();
    return bot
      ? [
          bot.name,
          this.status(),
          `${bot.scope.kind} scope`,
          this.runtimeLabel(),
          this.lastEdit(),
        ]
          .filter((part) => part.trim().length > 0)
          .join(', ')
      : '';
  });
  public readonly talkAccessibleName = computed(() => {
    const bot = this.bot();
    return bot ? `Talk to bot - ${bot.name}` : '';
  });
  protected readonly avatarIcon = computed(() => {
    const avatar = this.bot()?.avatar;
    return avatar?.kind === 'icon'
      ? {
          bot: Bot,
          sparkles: Sparkles,
          wrench: Wrench,
          shield: Shield,
          code: Code,
        }[avatar.name]
      : Bot;
  });
  protected readonly imageUrl = computed(() => {
    const avatar = this.avatar();
    return this.bot()?.avatar?.kind === 'image' &&
      avatar?.status === 'ready' &&
      !this.imageFailed() &&
      /^data:image\/(png|jpeg|webp);base64,/.test(avatar.dataUrl)
      ? avatar.dataUrl
      : null;
  });
  protected readonly avatarFailed = computed(() => {
    const avatar = this.avatar();
    return (
      this.bot()?.avatar?.kind === 'image' &&
      (avatar?.status === 'error' ||
        this.imageFailed() ||
        (avatar?.status === 'ready' && !this.imageUrl()))
    );
  });
  protected readonly avatarError = computed(() => {
    const avatar = this.avatar();
    return avatar?.status === 'error'
      ? avatarErrorMessage(avatar.error.code, 'load')
      : 'The avatar image could not be displayed.';
  });
  public ngOnChanges(): void {
    const avatar = this.bot()?.avatar;
    const imageId =
      !this.unreadable() && avatar?.kind === 'image' ? avatar.imageId : null;
    if (imageId !== this.previousImage) {
      this.imageFailed.set(false);
      this.previousImage = imageId;
    }
    if (imageId && this.avatar() === null && !this.requested.has(imageId)) {
      this.requested.add(imageId);
      this.avatarNeeded.emit(imageId);
    }
  }
  public retryAvatar(): void {
    const avatar = this.bot()?.avatar;
    if (!this.unreadable() && avatar?.kind === 'image') {
      this.imageFailed.set(false);
      this.avatarRetry.emit(avatar.imageId);
    }
  }
}
