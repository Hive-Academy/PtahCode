import {
  Component,
  inject,
  signal,
  computed,
  effect,
  untracked,
  afterNextRender,
  Injector,
  ChangeDetectionStrategy,
  ChangeDetectorRef,
  DestroyRef,
  viewChild,
  ElementRef,
  OnInit,
  OnDestroy,
} from '@angular/core';
import { DOCUMENT } from '@angular/common';
import {
  LucideAngularModule,
  ArrowUp,
  Ellipsis,
  GitBranch,
  Square,
  ImageIcon,
  Folder as FolderIcon,
  AudioLines,
  Mic,
  MicOff,
  Pause,
  Play,
  RefreshCw,
} from 'lucide-angular';
import type { BotTabBinding, TabState } from '@ptah-extension/chat-types';
import type { EffortLevel } from '@ptah-extension/shared';
import { ChatStore } from '../../../services/chat.store';
import {
  BOT_ROLLOVER_COMMAND,
  SESSION_FOLDER_UNAVAILABLE_CODE,
  SessionFolderUnavailableStore,
} from '../../../services/message-sender.service';
import { isTabBusyGenerating } from '../../../services/chat-store/tab-busy';
import { ComposerRestoreService } from '../../../services/composer-restore.service';
import {
  CommandCenterSendLockService,
  SessionMcpStatusRegistry,
  TabManagerService,
  BotTabStateStore,
  delegateFirstProviderSupported,
  knownDelegateFirstProviderFor,
  validCommandCenterOrigin,
} from '@ptah-extension/chat-state';
import {
  SESSION_CONTEXT,
  SESSION_START_GUARD,
  SESSION_STOP_HANDLER,
  SESSION_VISIBLE,
} from '../../../tokens/session-context.token';
import { ComposerCompactStore } from '../../../services/composer-compact.store';
import { PeerSessionSendState } from '../peer-session-send/peer-session-send-state';
import { ComposerActivityDirective } from '../../../directives/composer-activity.directive';
import { ComposerTypeToExpandDirective } from './composer-type-to-expand.directive';
import {
  ComposerDraftStore,
  type ComposerDraft,
  draftLeftAfterSend,
} from '../../../services/composer-draft.store';
import {
  AuthStateService,
  AutopilotStateService,
  CommandDiscoveryFacade,
  AppStateManager,
  LayoutBreakpointService,
  PhoneWidthService,
  PtahCliStateService,
  SURFACE_ACTIVE,
  VSCodeService,
} from '@ptah-extension/core';
import {
  type ChatVoiceComposer,
  ChatVoiceRegistry,
} from '../../../services/chat-voice/chat-voice-registry.service';
import { DelegateFirstHintService } from '../../../services/chat-voice/delegate-first-hint.service';
import {
  SessionGitStatsStore,
  sessionBranch,
  sessionWorkingRoot,
} from '../../../services/session-git-stats/session-git-stats.store';
import { ModelSelectorComponent } from './model-selector.component';
import {
  AutopilotPopoverComponent,
  ComposerCompactBarComponent,
  COMPOSER_CARD_BORDER_CLASS,
  COMPOSER_CARD_CLASS,
} from '@ptah-extension/chat-ui';
import {
  OUTPUT_ACTIVE_STATES,
  resolveDockKeydown,
  VoiceOrbComponent,
  type ClipSlotId,
  type DraftSource,
  type VoiceMicMode,
} from '@ptah-extension/live-voice';
import {
  PtahIconButtonDirective,
  PtahToggleDirective,
} from '@ptah-extension/ui';
import type { ChatFile } from '../../../services/file-picker.service';
import { UnifiedSuggestionsDropdownComponent } from '../../file-suggestions/unified-suggestions-dropdown.component';
import { AttachmentTrayComponent } from '../attachment-tray/attachment-tray.component';
import {
  ComposerAttachmentsService,
  type ComposerImage,
} from '../../../services/composer-attachments.service';
import {
  ComposerInputController,
  type ComposerCommandSource,
  type ComposerFileMode,
} from '../../../services/composer-input.controller';
import { AtTriggerDirective } from '../../../directives/at-trigger.directive';
import { SlashTriggerDirective } from '../../../directives/slash-trigger.directive';
import { EffortSelectorComponent } from './effort-selector.component';
import { McpStatusChipComponent } from '../mcp-status-chip.component';
import { McpServerStatusService } from '../mcp-server-status.service';
import { PeerSessionSendComponent } from '../peer-session-send';
import {
  BOT_MANAGED_SETTING_REASON,
  botApprovalLabel,
  botDisplayName,
  botUnavailableText,
} from '../bot-tab-banner/bot-tab-labels';
import { ComposerAttachMenuComponent } from '../composer-controls/composer-attach-menu.component';
import {
  chatVoiceOrb,
  type ChatVoiceStageAction,
  ChatVoiceStageComponent,
} from './chat-voice-stage.component';

/** Main chat lists the workspace command catalogue behind `/`. */
const DISCOVERY_COMMANDS: ComposerCommandSource = { state: 'discovery' };

/** The host accepts one command in a bot conversation and refuses the rest. */
const BOT_COMMANDS: ComposerCommandSource = {
  state: 'ready',
  groups: [
    {
      label: 'Bot',
      commands: [
        {
          name: 'rollover',
          description: 'Start a new session with a summary of this one',
          scope: 'builtin',
          icon: RefreshCw,
        },
      ],
    },
  ],
};

/** Per-instance suffix for the textarea id (several composers can mount). */
let nextComposerId = 0;

/** Last path segment of a working root (`/a/b/` and `C:\a\b` -> `b`). */
function folderName(root: string): string {
  const parts = root.split(/[\\/]+/).filter((part) => part.length > 0);
  return parts[parts.length - 1] ?? root;
}

/** Counter behind the per-instance ids of the phone tray groups. */
let nextTrayId = 0;

/**
 * ChatInputComponent - Enhanced message input with bottom bar controls
 *
 * Complexity Level: 2 (Input with model selector and autopilot toggle)
 * Patterns: Signal-based state, Composition
 *
 * Layout ("card + status line", design-spec §6):
 * - One `<form aria-label="Message composer">` card holds the workspace /
 *   branch hint strip, attachments, a borderless textarea and a toolbar
 *   (`+` attach menu, approval chip | model + effort, stop, round send).
 *   With live voice on, a voice stage sits above the textarea. The card's 1px border carries the plan-mode / autopilot tint.
 * - A quiet status line under the card holds MCP, peer send and the auth
 *   method label.
 *
 * Features:
 * - Shift+Enter for newlines, Enter to send
 * - Clear input after send
 * - Disable during streaming
 * - Auto-resize textarea via CSS `field-sizing: content` (no JS height writes)
 *
 * MIGRATION NOTE:
 * - Removed CdkOverlayOrigin - now using native ElementRef for overlay positioning
 * - UnifiedSuggestionsDropdownComponent uses Floating UI instead of CDK Overlay
 * - Overlay origin now passed as { elementRef } object instead of CdkOverlayOrigin
 *
 * SOLID Principles:
 * - Single Responsibility: Message input and bottom bar controls
 * - Dependency Inversion: Injects ChatStore abstraction
 */
@Component({
  selector: 'ptah-chat-input',
  imports: [
    LucideAngularModule,
    ModelSelectorComponent,
    AutopilotPopoverComponent,
    UnifiedSuggestionsDropdownComponent,
    AttachmentTrayComponent,
    AtTriggerDirective,
    SlashTriggerDirective,
    EffortSelectorComponent,
    McpStatusChipComponent,
    PeerSessionSendComponent,
    ComposerActivityDirective,
    ComposerCompactBarComponent,
    ComposerTypeToExpandDirective,
    ComposerAttachMenuComponent,
    PtahIconButtonDirective,
    PtahToggleDirective,
    ChatVoiceStageComponent,
    VoiceOrbComponent,
  ],
  providers: [
    ComposerCompactStore,
    ComposerAttachmentsService,
    ComposerInputController,
    // One owner for the peer dialog draft: the peer-send control is rendered
    // in the status line, the card strip, the phone options tray or the folded
    // bar, and each move
    // creates a new control that reads this same state.
    PeerSessionSendState,
  ],
  template: `
    <div
      class="ptah-composer relative flex flex-col px-3 pt-2 pb-2 compact:pb-[calc(0.5rem+env(safe-area-inset-bottom,0px))] bg-surface-0"
      data-testid="chat-composer"
      [ptahComposerTypeToExpand]="isCompact()"
      (typeToExpand)="expandComposer()"
      (pasteToExpand)="pasteIntoCompact($event)"
      (dragover)="handleDragOver($event)"
      (dragleave)="composerInput.handleDragLeave($event)"
      (drop)="composerInput.handleDrop($event)"
    >
      <!-- Image attachment validation error (auto-clears after 4s) -->
      @if (commandCenterHeld()) {
        <div role="status" class="text-xs text-base-content-muted px-2 pb-1.5">
          Command Center voice owns this session. Regular chat sends are held.
          <button type="button" class="link" (click)="openCommandCenter()">
            Open Command Center
          </button>
        </div>
      }
      @if (draftNotKept()) {
        <div
          role="status"
          data-testid="chat-draft-not-kept"
          class="text-xs text-base-content-muted px-2 pb-1.5"
        >
          This text will not be kept after a reload.
        </div>
      }
      @if (sessionFolderUnavailable(); as folderIssue) {
        <div
          role="alert"
          data-testid="chat-folder-unavailable-notice"
          class="flex items-center justify-between gap-2 text-xs text-error px-2 pb-1.5"
        >
          <span>{{ folderIssue }}</span>
          <button
            type="button"
            class="link shrink-0"
            data-testid="chat-folder-retry-btn"
            (click)="retryUnavailableFolder()"
          >
            Enable retry
          </button>
        </div>
      }
      <ptah-attachment-tray [showPickButtons]="false" [showChips]="false" />
      <!-- Two-state streaming composer. Both states share one grid cell and
           fold by animating grid-template-rows 0fr <-> 1fr, so no height is
           measured in script. The folded state is inert (no tab stops, hidden
           from assistive tech). ComposerCompactStore owns the rules. -->
      <div
        class="ptah-composer-stage"
        [attr.data-compact]="isCompact() ? '' : null"
        data-testid="chat-composer-stage"
      >
        <div class="ptah-composer-fold ptah-composer-fold--full">
          <div
            class="ptah-composer-fold-clip"
            [class.is-unclipped]="compactStore.unclipped()"
            [id]="composerFullId"
            [attr.inert]="isCompact() ? '' : null"
            ptahComposerActivity
            data-testid="chat-composer-full"
          >
            <!-- Composer card (design-spec §6): workspace / branch hints, attachments,
           textarea, toolbar. A form landmark; sending stays on the Send click
           and Enter handlers, so a native submit is always prevented. The
           border carries the mode tint (plan = info, autopilot = primary). -->
            <form
              [class]="cardClasses()"
              data-glass-surface="tile"
              aria-label="Message composer"
              [attr.data-composer-layout]="voiceMode() ? 'voice-first' : null"
              data-testid="chat-composer-form"
              (submit)="$event.preventDefault()"
            >
              <!-- Compaction overlay on the card -->
              @if (resolvedIsCompacting()) {
                <div
                  class="absolute inset-0 z-10 flex items-center justify-center bg-base-100/60 backdrop-blur-[1px] rounded-xl"
                >
                  <div
                    class="flex items-center gap-2 text-base-content-muted text-sm font-medium"
                  >
                    <span class="loading loading-spinner loading-sm"></span>
                    <span>Optimizing context...</span>
                  </div>
                </div>
              }
              <!-- Drop zone overlay -->
              @if (composerInput.dragging()) {
                <div
                  class="absolute inset-0 z-10 flex items-center justify-center bg-primary/10 border border-dashed border-primary rounded-xl pointer-events-none"
                >
                  <div
                    class="flex items-center gap-2 text-primary text-sm font-medium"
                  >
                    <lucide-angular [img]="ImageIconRef" class="w-5 h-5" />
                    <span>Drop image here</span>
                  </div>
                </div>
              }

              <!-- Top strip: workspace and branch hints (no tab stops, design D8),
             then the session's live voice toggle. In the compact layout the top
             bar already names the workspace, so the hints hide and the strip
             carries the MCP and peer-send controls and the auth label (one row,
             not a second status row under the card). The strip itself does not
             fade there: the peer dialog is inline, and a faded ancestor would
             hide it. Only the voice toggle fades. -->
              @if (
                !isPhone() &&
                (workspaceName() ||
                  branchName() ||
                  voice.available ||
                  layoutCompact())
              ) {
                <div
                  class="h-[38px] compact:min-h-11 flex items-center gap-3.5 px-3 min-w-0 border-b border-surface-border text-xs text-base-content-muted"
                  data-testid="composer-top-strip"
                  [class.ptah-fold-fade]="!layoutCompact()"
                >
                  @if (workspaceName(); as name) {
                    <span
                      class="inline-flex items-center gap-1.5 min-w-0 flex-shrink compact:hidden"
                      [title]="workspaceRoot() ?? name"
                      data-testid="composer-workspace-hint"
                    >
                      <lucide-angular
                        [img]="FolderHintIcon"
                        class="w-3.5 h-3.5 flex-shrink-0"
                        aria-hidden="true"
                      />
                      <span class="ptah-composer-workspace-label truncate">{{
                        name
                      }}</span>
                    </span>
                  }
                  @if (branchName(); as branch) {
                    <span
                      class="inline-flex items-center gap-1.5 min-w-0 flex-shrink compact:hidden"
                      [title]="'Branch ' + branch"
                      data-testid="composer-branch-hint"
                    >
                      <lucide-angular
                        [img]="GitBranchIcon"
                        class="w-3.5 h-3.5 flex-shrink-0"
                        aria-hidden="true"
                      />
                      <span class="truncate font-mono text-[11.5px]">{{
                        branch
                      }}</span>
                    </span>
                  }
                  @if (layoutCompact() && !isCompact()) {
                    <div class="flex items-center gap-0.5 min-w-0">
                      <ptah-mcp-status-chip
                        [sessionId]="tabSessionId()"
                        [tabId]="mcpTabId()"
                      />
                      <ptah-peer-session-send />
                    </div>
                    @if (authMethodLabel(); as authLabel) {
                      <span
                        class="ml-auto min-w-0 truncate text-xs text-base-content-muted"
                        [title]="'Authenticated via ' + authLabel"
                        data-testid="composer-auth-label"
                        >{{ authLabel }}</span
                      >
                    }
                  }
                  @if (voice.available) {
                    <button
                      type="button"
                      ptahIconButton
                      size="xs"
                      class="flex-shrink-0 compact:!min-h-11 compact:!min-w-11"
                      [class.ml-auto]="!(layoutCompact() && authMethodLabel())"
                      [class.ptah-fold-fade]="layoutCompact()"
                      [class.text-base-content-muted]="!voiceMode()"
                      [style.color]="
                        voiceMode() ? 'var(--ptah-state-you)' : null
                      "
                      [label]="voiceToggleLabel()"
                      [selected]="voiceMode()"
                      [attr.aria-disabled]="
                        commandCenterHeld() || (voiceStarting() && !voiceMode())
                          ? 'true'
                          : null
                      "
                      data-testid="chat-live-voice-toggle"
                      (click)="toggleLiveVoice()"
                    >
                      <lucide-angular
                        [img]="voiceToggleIcon()"
                        class="w-4 h-4"
                        aria-hidden="true"
                      />
                    </button>
                  }
                </div>
              }

              <ptah-attachment-tray
                class="compact:[&_button]:!min-h-11 compact:[&_button]:!min-w-11"
                [showPickButtons]="false"
                [showError]="false"
              />
              @if (voiceSession(); as session) {
                <ptah-chat-voice-stage
                  [store]="session.store"
                  [answersQuestion]="voice.answersQuestion()"
                  [readsWrittenReply]="session.blocklessReplies() >= 3"
                  [delegateOffer]="delegateHintOffer()"
                  [draftId]="inputId"
                  [keptText]="session.textBeforeCapture()"
                  [showModes]="voice.micModesAvailable"
                  [announce]="!isCompact()"
                  (action)="onVoiceAction($event)"
                  (delegateEnable)="onDelegateHintEnable()"
                  (delegateDismiss)="onDelegateHintDismiss()"
                  (modeChange)="onVoiceModeChange($event)"
                  (retryClip)="onFailedClip($event, true)"
                  (removeClip)="onFailedClip($event, false)"
                />
              }
              <!-- Textarea + Suggestions Dropdown -->
              <div class="relative">
                <label class="sr-only" [attr.for]="inputId">{{
                  messageLabel()
                }}</label>
                <!-- Auto-resize is pure CSS (field-sizing: content), so typing never
               forces a document layout. The min-height is the 60 px resting
               field (design-spec §2.2, which field-sizing ignores); it grows
               to 8 lines on desktop, with a shorter cap in compact layouts. -->
                <textarea
                  dir="auto"
                  #inputElement
                  [id]="inputId"
                  style="field-sizing: content"
                  class="ptah-fold-fade block w-full min-h-[60px] max-h-[calc(8lh+1rem)] compact:max-h-[clamp(60px,20dvh,96px)] max-[479.98px]:min-h-[44px] max-[479.98px]:max-h-[clamp(44px,18dvh,120px)] overflow-y-auto resize-none bg-transparent border-0 px-3.5 pt-3 max-[479.98px]:pt-2.5 pb-1 text-[13px] compact:text-base leading-[1.6] text-base-content placeholder:text-base-content-muted outline-none focus:outline-none focus:ring-0"
                  [placeholder]="
                    commandCenterHeld()
                      ? 'Command Center voice owns this session — sends held'
                      : attachedReadOnly()
                        ? 'Session is attached to messaging — read-only'
                        : (botUnavailableReason() ??
                          (isBotTab()
                            ? messageLabel()
                            : 'Ask the orchestrator to plan, build or review...'))
                  "
                  [value]="currentMessage()"
                  [readonly]="
                    attachedReadOnly() ||
                    botUnavailableReason() !== null ||
                    voiceSending()
                  "
                  [class.opacity-60]="attachedReadOnly()"
                  (input)="handleInput($event)"
                  (keydown)="composerInput.handleKeyDown($event)"
                  (paste)="composerInput.handlePaste($event)"
                  rows="2"
                  role="combobox"
                  [attr.aria-expanded]="composerInput.showSuggestions()"
                  [attr.aria-controls]="composerInput.getListboxId()"
                  [attr.aria-activedescendant]="
                    composerInput.getActiveDescendantId()
                  "
                  aria-autocomplete="list"
                  ptahAtTrigger
                  (atActivated)="composerInput.handleAtActivated($event)"
                  (atTriggered)="composerInput.handleAtTriggered($event)"
                  (atClosed)="composerInput.handleAtClosed()"
                  (atQueryChanged)="composerInput.handleQueryChanged($event)"
                  ptahSlashTrigger
                  (slashActivated)="composerInput.handleSlashActivated($event)"
                  (slashTriggered)="composerInput.handleSlashTriggered()"
                  (slashClosed)="composerInput.handleSlashClosed()"
                  (slashQueryChanged)="composerInput.handleQueryChanged($event)"
                ></textarea>

                <!-- File/Folder Suggestions Dropdown - positioned above textarea.
               Rendered only once the fold has settled: while the card still
               moves, its clip box carries a translate, which makes it the
               containing block of this position:fixed panel. Floating UI
               would then write box-relative left/top that land near the
               window's top-left once the translate returns to none. -->
                @if (
                  composerInput.showSuggestions() &&
                  textareaOrigin() &&
                  compactStore.unclipped()
                ) {
                  <ptah-unified-suggestions-dropdown
                    #suggestionsDropdown
                    [overlayOrigin]="textareaOrigin()!"
                    [suggestions]="composerInput.filteredSuggestions()"
                    [groups]="composerInput.suggestionGroups()"
                    [isLoading]="composerInput.isLoadingSuggestions()"
                    [errorMessage]="composerInput.filePickerError()"
                    (suggestionSelected)="
                      composerInput.handleSuggestionSelected($event)
                    "
                    (closed)="composerInput.closeSuggestions()"
                  />
                }
              </div>

              <!-- In-card toolbar (design-spec §6.3 order): + -> approval chip ->
             spacer -> model / effort group -> stop / send -->
              <div
                class="ptah-composer-toolbar flex items-center gap-1 px-2 pr-2.5 pb-2 min-w-0 compact:min-[360px]:!flex-nowrap"
                [attr.data-phone]="isPhone() ? '' : null"
                [attr.data-options-open]="
                  isPhone() && optionsOpen() ? '' : null
                "
                [attr.data-voice-on]="isPhone() && voiceMode() ? '' : null"
              >
                <!-- Phone: one button folds every secondary control (attach,
                     approval, delegate, model, effort, MCP, peer, auth, mic)
                     into a tray under the row; Send stays on this row. -->
                @if (isPhone()) {
                  <button
                    type="button"
                    ptahIconButton
                    class="ptah-composer-options-toggle relative flex-shrink-0 !min-h-10 !min-w-10"
                    [label]="
                      showMcpMark()
                        ? 'More options, MCP needs attention'
                        : 'More options'
                    "
                    selectedAs="none"
                    [selected]="optionsOpen()"
                    [attr.aria-expanded]="optionsOpen()"
                    [attr.aria-controls]="
                      trayId +
                      '-start ' +
                      trayId +
                      '-extras ' +
                      trayId +
                      '-model'
                    "
                    data-testid="composer-options-toggle"
                    (click)="toggleOptions()"
                  >
                    <lucide-angular
                      [img]="EllipsisIcon"
                      class="w-4 h-4"
                      aria-hidden="true"
                    />
                    @if (showMcpMark()) {
                      <span
                        class="absolute right-1.5 top-1.5 size-2 rounded-full bg-warning"
                        aria-hidden="true"
                        data-testid="composer-options-attention"
                      ></span>
                    }
                  </button>
                }
                <div
                  class="ptah-composer-toolbar-start flex items-center gap-1 min-w-0 flex-1"
                  [id]="trayId + '-start'"
                >
                  <!-- The host has no box, so the dimming goes on the button. -->
                  <ptah-composer-attach-menu
                    class="compact:[&_button]:min-h-11 compact:[&_button]:min-w-11 [&[inert]_button]:opacity-50"
                    [attr.inert]="botUnavailableReason() !== null ? '' : null"
                    (pickFiles)="handleAttachFiles()"
                    (pickImages)="handleAttachImages()"
                  />

                  <!-- Approval chip (moved from the status line; data unchanged:
                 AutopilotStateService.stateFor(sessionId)) -->
                  <ptah-autopilot-popover
                    class="min-w-0"
                    [sessionId]="tabSessionId()"
                    [managedReason]="botManagedReason()"
                    [managedLabel]="botApproval()"
                  />

                  @if (
                    !isCommandCenterTab() && !isChildOrAgentTab() && !isBotTab()
                  ) {
                    <label
                      class="inline-flex items-center gap-1.5 h-7 px-1.5 rounded-md text-xs text-base-content-muted select-none min-w-0 flex-shrink compact:min-h-11"
                      [class.hover:text-base-content]="
                        !delegateFirstUnsupported()
                      "
                      [class.cursor-pointer]="!delegateFirstUnsupported()"
                      [class.cursor-not-allowed]="delegateFirstUnsupported()"
                      [class.opacity-50]="delegateFirstUnsupported()"
                      [title]="delegateFirstTooltip()"
                      data-testid="composer-delegate-first-switch"
                    >
                      <input
                        type="checkbox"
                        ptahToggle
                        size="xs"
                        class="flex-shrink-0"
                        aria-label="Delegate first"
                        [checked]="
                          !delegateFirstUnsupported() && delegateFirstEnabled()
                        "
                        [disabled]="delegateFirstUnsupported()"
                        (change)="onDelegateFirstChange($event)"
                        data-testid="composer-delegate-first-toggle"
                      />
                      <span class="ptah-composer-label truncate"
                        >Delegate first</span
                      >
                    </label>
                  }
                </div>

                @if (isPhone()) {
                  <!-- Phone tray: MCP, peer send, auth label, mic. The block sits
                       before the end group (model, Stop, Send) so the Tab order
                       runs options, tray, Stop, Send and the tray reads in its
                       own order. Its CSS dissolves the wrapper (display:
                       contents), so the mic can join the first row while live
                       voice is on. -->
                  <div
                    class="ptah-composer-extras text-xs text-base-content-muted"
                    [id]="trayId + '-extras'"
                    data-testid="composer-options-extras"
                  >
                    <!-- Folded: the bar carries these two controls (see the
                         compact bar below). Two peer controls must never
                         share one open dialog, so the tray's are not rendered
                         then, as with the top strip. -->
                    @if (!isCompact()) {
                      <div
                        class="ptah-composer-extras-status flex items-center gap-0.5 min-w-0"
                      >
                        <ptah-mcp-status-chip
                          [sessionId]="tabSessionId()"
                          [tabId]="mcpTabId()"
                        />
                        <ptah-peer-session-send />
                      </div>
                    }
                    @if (authMethodLabel(); as authLabel) {
                      <span
                        class="ptah-composer-extras-auth min-w-0 truncate"
                        [title]="'Authenticated via ' + authLabel"
                        data-testid="composer-auth-label"
                        >{{ authLabel }}</span
                      >
                    }
                    @if (voice.available) {
                      <button
                        type="button"
                        ptahIconButton
                        size="xs"
                        class="ptah-composer-voice flex-shrink-0 compact:!min-h-11 compact:!min-w-11"
                        [class.ml-auto]="
                          !(layoutCompact() && authMethodLabel())
                        "
                        [class.ptah-fold-fade]="layoutCompact()"
                        [class.text-base-content-muted]="!voiceMode()"
                        [style.color]="
                          voiceMode() ? 'var(--ptah-state-you)' : null
                        "
                        [label]="voiceToggleLabel()"
                        [selected]="voiceMode()"
                        [attr.aria-disabled]="
                          commandCenterHeld() ||
                          (voiceStarting() && !voiceMode())
                            ? 'true'
                            : null
                        "
                        data-testid="chat-live-voice-toggle"
                        (click)="toggleLiveVoice()"
                      >
                        <lucide-angular
                          [img]="voiceToggleIcon()"
                          class="w-4 h-4"
                          aria-hidden="true"
                        />
                      </button>
                    }
                  </div>
                }

                <!-- Right: model / effort, stop, send -->
                <div
                  class="ptah-composer-toolbar-end flex items-center gap-1 min-w-0 flex-shrink compact:ml-auto"
                >
                  <!-- Both existing controls kept (Decision A2-5); below 640 px the
                 effort label hides and its icon trigger stays. -->
                  <div
                    role="group"
                    aria-label="Model and effort"
                    [id]="trayId + '-model'"
                    class="ptah-composer-model-group inline-flex items-center h-7 min-w-0 rounded-md text-xs text-base-content-muted compact:h-auto compact:[&_button]:min-h-11 compact:[&_button]:min-w-11"
                  >
                    <ptah-model-selector class="min-w-0" />
                    <span class="px-0.5" aria-hidden="true">·</span>
                    <ptah-effort-selector
                      class="min-w-0 flex-shrink-0"
                      (effortChanged)="onEffortChange($event)"
                    />
                  </div>

                  <!-- Stop button, same 28 px circle as Send.
                 Available during generation and bot work. Exactly one Stop
                 exists at a time: while folded it lives on the compact bar,
                 because this card is then inert and clipped to zero height,
                 so a Stop left here keeps a layout box nothing can click. -->
                  @if (isActiveTabStreaming() && !isCompact()) {
                    <button
                      class="ptah-composer-action inline-flex items-center justify-center h-7 w-7 flex-shrink-0 rounded-full compact:size-11 bg-error/15 text-error hover:bg-error/25 transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[oklch(var(--s))]"
                      (click)="handleStop()"
                      title="Stop generating"
                      aria-label="Stop generating"
                      type="button"
                      data-testid="chat-stop-btn"
                    >
                      <lucide-angular
                        [img]="SquareIcon"
                        class="w-3.5 h-3.5"
                        aria-hidden="true"
                      />
                    </button>
                  }

                  <!-- Send Button (always functional - queues message during
                 streaming). Neutral inverse circle, design D1. -->
                  <button
                    class="ptah-composer-action inline-flex items-center justify-center h-7 w-7 flex-shrink-0 rounded-full compact:size-11 bg-base-content text-base-100 transition-transform enabled:hover:scale-105 enabled:active:scale-95 disabled:opacity-40 disabled:cursor-not-allowed focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[oklch(var(--s))]"
                    [disabled]="
                      !canSend() ||
                      attachedReadOnly() ||
                      botUnavailableReason() !== null ||
                      commandCenterHeld() ||
                      sessionFolderUnavailable() !== null
                    "
                    (click)="handleSend()"
                    type="button"
                    title="Send message"
                    aria-label="Send message"
                    data-testid="chat-send-btn"
                  >
                    <lucide-angular
                      [img]="ArrowUpIcon"
                      class="w-4 h-4"
                      aria-hidden="true"
                    />
                  </button>
                </div>
              </div>
            </form>

            <!-- Status line under the card: MCP, peer send, auth. The compact
                 layout moves all three into the card's top strip. -->
            @if (!layoutCompact()) {
              <div
                class="ptah-composer-status-line chat-composer-column flex items-center gap-2 px-1 mt-1.5 min-w-0 w-full mx-auto"
                data-glass-surface="plate"
              >
                <div class="flex items-center gap-0.5 min-w-0">
                  <!-- MCP status (host is display: contents; renders nothing when the
               session reports no servers) -->
                  <ptah-mcp-status-chip
                    [sessionId]="tabSessionId()"
                    [tabId]="mcpTabId()"
                  />

                  <!-- Peer session send affordance (TASK_2026_402 §11) -->
                  <ptah-peer-session-send />
                </div>

                @if (authMethodLabel()) {
                  <span
                    class="ml-auto min-w-0 truncate text-xs text-base-content-muted"
                    [title]="'Authenticated via ' + authMethodLabel()"
                    >{{ authMethodLabel() }}</span
                  >
                }
              </div>
            }
          </div>
        </div>

        <!-- Compact bar: shown only while the tab streams and the composer is
           idle; any expand request moves focus into the textarea. -->
        <div class="ptah-composer-fold ptah-composer-fold--bar">
          <div
            class="ptah-composer-fold-clip"
            [attr.inert]="isCompact() ? null : ''"
          >
            <ptah-composer-compact-bar
              class="compact:[&_.ptah-compact-row]:h-auto compact:[&_button]:!min-h-11 compact:[&_button]:!min-w-11"
              [statusLabel]="compactVoiceLabel() || compactStatusLabel()"
              [customMark]="voiceMode()"
              [modelLabel]="compactModelLabel()"
              [controlsId]="composerFullId"
              [showStop]="isActiveTabStreaming() && isCompact()"
              [collapsed]="!isCompact()"
              (expandRequested)="expandComposer()"
              (stopRequested)="stopFromCompact()"
            >
              @if (voiceOrb(); as orb) {
                <ptah-voice-orb
                  compactMark
                  size="sm"
                  class="flex-shrink-0"
                  [decorative]="true"
                  [view]="orb"
                />
              }
              @if (voiceOutputActive()) {
                <button
                  compactAction
                  type="button"
                  ptahIconButton
                  class="flex-shrink-0"
                  [label]="voicePaused() ? 'Resume' : 'Pause'"
                  aria-keyshortcuts="Control+Shift+Period"
                  data-testid="chat-voice-compact-pause"
                  (click)="onVoiceAction('togglePause')"
                >
                  <lucide-angular
                    [img]="voicePaused() ? PlayIcon : PauseIcon"
                    class="w-4 h-4"
                    aria-hidden="true"
                  />
                </button>
              }
              <!-- Folded in the compact layout: the card, and the MCP and
                   peer-send controls in its top strip (or, on a phone, in its
                   options tray), are inert. The bar carries the same two
                   controls, so they stay reachable (one row, no status row).
                   The peer draft lives in PeerSessionSendState. -->
              @if (layoutCompact() && isCompact()) {
                <div
                  compactAction
                  class="flex min-w-0 items-center gap-0.5"
                  data-testid="composer-compact-status-controls"
                >
                  <ptah-mcp-status-chip
                    [sessionId]="tabSessionId()"
                    [tabId]="mcpTabId()"
                  />
                  <ptah-peer-session-send />
                </div>
              }
            </ptah-composer-compact-bar>
          </div>
        </div>
      </div>

      @if (isCompact() && voiceOrb(); as orb) {
        <p
          class="sr-only"
          role="status"
          aria-live="polite"
          data-testid="chat-voice-compact-status"
        >
          {{ orb.word }}
        </p>
      }

      <!-- Announces the fold politely; empty until the first change. -->
      <div
        class="sr-only"
        aria-live="polite"
        aria-atomic="true"
        data-testid="chat-composer-fold-announcer"
      >
        {{ compactAnnouncement() }}
      </div>
    </div>
  `,
  // Narrow-width container queries and the streaming fold live in the sheet.
  styleUrl: './chat-input.component.css',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class ChatInputComponent implements OnInit, OnDestroy {
  readonly chatStore = inject(ChatStore);
  readonly tabManager = inject(TabManagerService);
  private readonly folderUnavailableStore = inject(
    SessionFolderUnavailableStore,
  );
  private readonly commandCenterSendLock = inject(CommandCenterSendLockService);
  private readonly appState = inject(AppStateManager);
  private readonly draftStore = inject(ComposerDraftStore);
  private readonly composerRestore = inject(ComposerRestoreService);
  private readonly _sessionContext = inject(SESSION_CONTEXT, {
    optional: true,
  });
  private readonly sessionStartGuard = inject(SESSION_START_GUARD, {
    optional: true,
  });
  private readonly sessionStopHandler = inject(SESSION_STOP_HANDLER, {
    optional: true,
  });
  readonly autopilotState = inject(AutopilotStateService);
  private readonly botTabState = inject(BotTabStateStore);
  private readonly vscodeService = inject(VSCodeService);
  private readonly gitStore = inject(SessionGitStatsStore);
  /** Textarea behaviour: `/` and `@` suggestions, paste, drop, keys, voice. */
  readonly composerInput = inject(ComposerInputController);
  /** Live voice outlives this composer; the composer only shows its tab's session. */
  protected readonly voice = inject(ChatVoiceRegistry);
  readonly commandDiscovery = inject(CommandDiscoveryFacade);
  private readonly authState = inject(AuthStateService);
  private readonly ptahCliState = inject(PtahCliStateService, {
    optional: true,
  });

  /**
   * Auth badge label, read straight off `AuthStateService`.
   *
   * This component used to issue the auth-status RPC itself in `ngOnInit` and
   * derive the label locally — a third independent boot caller of a 2-5s
   * handler, re-fired on every workspace switch because the input re-inits
   * (TASK_2026_342). The label rule now has one owner.
   */
  readonly authMethodLabel = this.authState.authMethodLabel;

  /**
   * Stop-button visibility. Include the dispatcher's busy predicate and bot
   * work that can be stopped before the first stream event.
   *
   * This used to read `tabManager.isTabStreaming()` (the `_streamingTabIds`
   * spinner set) alone, which is only one of that predicate's three sources.
   * Whenever the other two said busy and the spinner set did not, every send
   * was queued while Stop stayed hidden — and Stop is the only drain for a
   * queue outside a root turn-end, so the tab was a dead end until reload
   * (TASK_2026_382 review B5). Widening the busy predicate without widening the
   * recovery affordance that reads the same state is what made that reachable;
   * the two now cannot disagree by construction.
   */
  readonly isActiveTabStreaming = computed(() => {
    const tabId = this._sessionContext?.() ?? this.tabManager.activeTabId();
    if (!tabId) return false;
    // Resolved across workspaces, like the dispatcher: a canvas tile or a tab
    // parked in a background workspace is absent from `tabs()`.
    const tab = this.tabManager.findTabByIdAcrossWorkspaces(tabId)?.tab ?? null;
    if (tab?.bot) {
      const phase = this.botTabState.snapshotForTab(tab)?.phase;
      if (
        phase === 'working' ||
        phase === 'rolling-over' ||
        this.botTabState.isRolloverPending(tab.bot.conversationId)
      )
        return true;
    }
    return isTabBusyGenerating({
      status: tab?.status,
      streamingState: tab?.streamingState,
      isStreamingTab: this.tabManager.isTabStreaming(tabId),
    });
  });

  /**
   * Per-`SessionStatus` direct-send enablement matrix.
   *
   * - `fresh` — enabled
   * - `draft` — enabled
   * - `loaded` — enabled
   * - `awaiting-background` — enabled
   * - `sleeping` — enabled (agent idle until its next scheduled wakeup)
   * - `streaming` — disabled
   * - `resuming` — disabled
   * - `switching` — disabled
   */
  readonly inputEnabled = computed<boolean>(() => {
    const tabId = this._sessionContext?.() ?? this.tabManager.activeTabId();
    if (!tabId) return true;
    const tab = this.tabManager.tabs().find((t) => t.id === tabId);
    if (!tab) return true;
    switch (tab.status) {
      case 'fresh':
      case 'draft':
      case 'loaded':
      case 'awaiting-background':
      case 'sleeping':
        return true;
      case 'streaming':
      case 'resuming':
      case 'switching':
        return false;
    }
  });

  /**
   * The active tab resolved the same way `inputEnabled` resolves it
   * (SESSION_CONTEXT tile scope first, else the global active tab). Single
   * source of truth for both the read-only gate and the "Send to messaging"
   * trigger so they always agree on which tab they act on.
   */
  private readonly resolvedTab = computed(() => {
    const tabId = this._sessionContext?.() ?? this.tabManager.activeTabId();
    if (!tabId) return null;
    return this.tabManager.tabs().find((t) => t.id === tabId) ?? null;
  });

  /**
   * Working root of this composer's session for the top-strip workspace
   * hint: the same `sessionWorkingRoot` call the session details use
   * (worktree, else the tab's workspace partition, else the webview root).
   * With no tab yet, the webview root, where a new session starts.
   */
  protected readonly workspaceRoot = computed<string | null>(() => {
    const fallback =
      typeof this.vscodeService.config === 'function'
        ? this.vscodeService.config().workspaceRoot || undefined
        : undefined;
    const tab = this.resolvedTab();
    if (!tab) return fallback ?? null;
    return sessionWorkingRoot(
      tab,
      this.tabManager.findTabByIdAcrossWorkspaces(tab.id)?.workspacePath ??
        null,
      fallback,
    );
  });

  protected readonly workspaceName = computed(() => {
    const root = this.workspaceRoot();
    return root ? folderName(root) : null;
  });

  /**
   * Branch hint: the agent-origin branch, else the last known branch of the
   * working root. Reads the git state only; the composer never starts git
   * tracking, so the hint shows once another surface (the inspector) tracks
   * the root.
   */
  protected readonly branchName = computed(() =>
    sessionBranch(
      this.resolvedTab(),
      this.gitStore.stateFor(this.workspaceRoot()),
    ),
  );

  /** Ties the visually hidden label to the textarea. */
  protected readonly inputId = `ptah-composer-input-${nextComposerId++}`;

  /** The full composer region; the compact bar's `aria-controls` target. */
  protected readonly composerFullId = `${this.inputId}-full`;

  /**
   * Tab and session ids of the tab this composer belongs to, resolved exactly
   * as `ChatViewComponent` resolves them: a canvas tile scopes to its own tab
   * via SESSION_CONTEXT, the main panel falls back to the global active tab.
   * The MCP status chip gets both ids because the backend pushes MCP status
   * under the tabId until the SDK reports the session UUID. The autopilot
   * popover gets the session id so a toggle re-gates THIS tab's session, not
   * the backend's most recently active one.
   */
  protected readonly mcpTabId = computed(
    () => this._sessionContext?.() ?? this.tabManager.activeTabId(),
  );

  protected readonly tabSessionId = computed(() =>
    this._sessionContext
      ? (this.resolvedTab()?.claudeSessionId ?? null)
      : typeof this.chatStore.currentSessionId === 'function'
        ? this.chatStore.currentSessionId()
        : null,
  );

  /**
   * The messaging binding this tab's session is attached to, or null. When
   * non-null the composer is READ-ONLY (the session is being driven from
   * Telegram / Discord / Slack). The "attached" indicator and the "Resolve
   * back to webview" detach action now live in the tile header
   * (`SendToMessagingComponent`); this composer only gates input on the state.
   */
  private readonly attachedBinding = computed(
    () => this.resolvedTab()?.attachedBinding ?? null,
  );

  /** True when this tab's session is attached to a messaging binding. */
  readonly attachedReadOnly = computed(() => this.attachedBinding() != null);

  public readonly commandCenterHeld = computed(() => {
    this.commandCenterSendLock.state();
    const tab = this.resolvedTab();
    return tab != null && this.commandCenterSendLock.isHeld(tab.id);
  });

  /** Remote client: the text of this tab is not kept for a reload. */
  protected readonly draftNotKept = computed(() => {
    const tab = this.resolvedTab();
    return tab != null && this.draftStore.notKept().has(tab.id);
  });

  protected readonly isCommandCenterTab = computed(() =>
    validCommandCenterOrigin(this.resolvedTab()?.commandCenterOrigin),
  );

  protected readonly isChildOrAgentTab = computed(() => {
    const tab = this.resolvedTab();
    return tab?.agentOrigin != null || tab?.isChildSession === true;
  });

  /** The tab is the chat of a bot; its run settings belong to the bot. */
  protected readonly isBotTab = computed(() => !!this.resolvedTab()?.bot);
  protected readonly messageLabel = computed(() => {
    const tab = this.resolvedTab();
    const snapshot = this.botTabState.snapshotForTab(tab);
    return `Message ${botDisplayName(tab, snapshot) ?? 'the orchestrator'}`;
  });
  protected readonly botManagedReason = computed(() =>
    this.isBotTab() ? BOT_MANAGED_SETTING_REASON : null,
  );
  /** Why this bot takes no messages, or null. Makes the composer read-only. */
  protected readonly botUnavailableReason = computed(() => {
    const reason = this.botTabState.unavailability(this.resolvedTab());
    return reason && botUnavailableText(reason);
  });
  /** Known only while a run of the bot is active. */
  protected readonly botApproval = computed(() => {
    const config = this.botTabState.snapshotForTab(this.resolvedTab())
      ?.activeRun?.config;
    return config ? botApprovalLabel(config.policy.mode) : 'Set by bot';
  });

  private readonly knownDelegateFirstProvider = computed(() =>
    knownDelegateFirstProviderFor(this.resolvedTab(), {
      selectedPtahCliAgentId: this.ptahCliState?.selectedAgentId?.(),
      activeProviderId: this.authState.activeProviderId?.(),
    }),
  );

  protected readonly delegateFirstUnsupported = computed(
    () => !delegateFirstProviderSupported(this.knownDelegateFirstProvider()),
  );

  protected readonly delegateFirstTooltip = computed(() => {
    const providerId = this.knownDelegateFirstProvider();
    if (!providerId) {
      return 'Delegate first: answer briefly first, delegate larger work, and end the turn. Works with Claude sessions only.';
    }
    if (this.delegateFirstUnsupported()) {
      return 'Delegate first works with Claude sessions only.';
    }
    return 'Delegate first: answer briefly first, delegate larger work, and end the turn.';
  });

  protected readonly delegateFirstEnabled = computed(
    () => this.resolvedTab()?.delegateFirst === true,
  );

  private readonly delegateHint = inject(DelegateFirstHintService);

  /** The one-time offer of Delegate first while live voice runs in this chat. */
  protected readonly delegateHintOffer = computed(() =>
    this.delegateHint.offerFor(
      this.resolvedTab(),
      this.knownDelegateFirstProvider(),
    ),
  );

  protected onDelegateHintEnable(): void {
    const tabId = this.composerTabId();
    if (tabId) this.tabManager.setDelegateFirst(tabId, true);
    this.onDelegateHintDismiss();
  }

  protected onDelegateHintDismiss(): void {
    this.delegateHint.dismiss();
    this.textareaRef()?.nativeElement.focus({ preventScroll: true });
  }

  protected onDelegateFirstChange(event: Event): void {
    if (
      this.delegateFirstUnsupported() ||
      this.isCommandCenterTab() ||
      this.isChildOrAgentTab() ||
      this.isBotTab()
    ) {
      return;
    }
    const enabled = (event.target as HTMLInputElement).checked;
    let tabId = this.composerTabId();
    if (!tabId) {
      tabId = this.tabManager.createTab();
      if (!this.draftTabId) {
        // The new tab owns the text typed before it existed. Without this the
        // tab-change effect restores the empty draft of the tab over it.
        this.draftTabId = tabId;
        this.saveDraft();
      }
    }
    if (enabled && this.voiceSession() && this.delegateHintOffer()) {
      this.delegateHint.dismiss();
    }
    this.tabManager.setDelegateFirst(tabId, enabled);
  }

  // ---- Live voice (the session lives in ChatVoiceRegistry) ----
  /** This tab's live voice while it is on. */
  protected readonly voiceSession = computed(() =>
    this.voice.activeFor(this.composerTabId()),
  );
  protected readonly voiceMode = computed(() => this.voiceSession() !== null);
  /** The session that holds the draft; it can outlive live voice until its last words land. */
  private readonly draftSession = computed(() =>
    this.voice.sessionFor(this.composerTabId()),
  );
  /** The draft is on its way out; an edit now would be lost. */
  protected readonly voiceSending = computed(
    () => this.draftSession()?.submitting() === true,
  );
  protected readonly voiceOrb = computed(() => {
    const session = this.voiceSession();
    return session && chatVoiceOrb(session.store, this.voice.answersQuestion());
  });
  /** What the folded bar says instead of "Ptah is working…" while voice has news. */
  protected readonly compactVoiceLabel = computed(() => {
    const orb = this.voiceOrb();
    return !orb || orb.state === 'idle' || orb.state === 'working'
      ? ''
      : orb.word;
  });
  protected readonly voiceOutputActive = computed(() => {
    const store = this.voiceSession()?.store;
    return !!store && OUTPUT_ACTIVE_STATES.includes(store.voiceOutputState());
  });
  protected readonly voicePaused = computed(
    () => this.voiceSession()?.store.voiceOutputState() === 'paused',
  );
  protected readonly PauseIcon = Pause;
  protected readonly PlayIcon = Play;
  private readonly surfaceActive = inject(SURFACE_ACTIVE, { optional: true });
  private readonly sessionVisible = inject(SESSION_VISIBLE, { optional: true });
  /** False while another page, tab or tile hides this composer. */
  private readonly voiceInView = computed(
    () => this.surfaceActive?.() !== false && this.sessionVisible?.() !== false,
  );
  /** The key that holds push-to-talk; letting it go sends. */
  private heldTalkKey: string | null = null;
  /** The full shortcut's Space is down: its key repeats belong to it, not to the page. */
  private shortcutSpace = false;
  protected readonly voiceStarting = signal(false);
  protected readonly voiceToggleIcon = computed(() => {
    if (!this.voice.providerReady()) return MicOff;
    return this.voiceMode() ? AudioLines : Mic;
  });
  protected readonly voiceToggleLabel = computed(() => {
    if (this.commandCenterHeld())
      return 'Live voice: Command Center uses this session';
    if (this.voiceMode())
      return this.voiceSession()?.store.muted()
        ? 'Turn off live voice (dictation only, replies muted)'
        : 'Turn off live voice';
    if (!this.voice.providerReady())
      return 'Live voice: not set up. Open Voice settings';
    const privacy = this.voice.privacy();
    return privacy
      ? `Turn on live voice (${privacy.summary})`
      : 'Turn on live voice';
  });
  /** The draft text both sides last agreed on, and the session it belongs to. */
  private syncedText = '';
  private syncedSession: unknown = null;

  private composerTabId(): string | null {
    return this._sessionContext?.() ?? this.tabManager.activeTabId();
  }

  protected async toggleLiveVoice(): Promise<void> {
    if (this.voiceMode()) {
      // On a phone with the tray closed the mic sits on the first row only
      // while voice is on, so turning it off hides the button that has
      // focus. Focus moves to the options button first.
      if (this.isPhone() && !this.optionsOpen() && this.focusOnPhoneMic()) {
        this.focusOptionsToggle();
      }
      return this.voice.turnOff();
    }
    const tabId = this.composerTabId();
    if (!tabId || this.voiceStarting() || this.commandCenterHeld()) return;
    this.voiceStarting.set(true);
    try {
      const result = await this.voice.turnOn(tabId, () =>
        this.composerTabId() === tabId
          ? this._currentMessage()
          : (this.draftStore.get(tabId)?.text ?? ''),
      );
      if (result === 'no-provider') this.appState.setCurrentView('settings');
    } finally {
      this.voiceStarting.set(false);
    }
  }

  protected onVoiceAction(action: ChatVoiceStageAction): void {
    const session = this.voiceSession();
    if (!session) return;
    const { loop, store } = session;
    switch (action) {
      case 'start':
      case 'retryMic':
        store.setToast(null);
        store.setVoiceError(null);
        this.voice.startListening(session);
        return;
      case 'finish':
      case 'retrySend':
        void this.handleSend();
        return;
      case 'togglePause':
        return loop.toggleOutputPause();
      case 'skip':
        return loop.interruptSpeech();
      case 'toggleMute':
        return this.voice.toggleMute();
      case 'retrySpeech':
        return loop.retrySpeech();
      case 'undoCancel':
        return this.undoCancelledCapture();
      case 'openVoiceSettings':
        return this.appState.setCurrentView('settings');
      case 'goToRequest':
        return this.goToRequest();
      case 'focusDraft':
        this.textareaRef()?.nativeElement.focus({ preventScroll: true });
        return;
      case 'pauseListening':
        void loop.pauseListening();
        return;
      case 'cancelDraft':
        this.cancelCapture();
        // The Cancel button goes away when a send starts; focus must not go with it.
        this.textareaRef()?.nativeElement.focus({ preventScroll: true });
        return;
      case 'pttStart':
        void loop.startPtt();
        return;
      case 'pttEnd':
        void loop.releasePtt();
        return;
      case 'pttCancel':
        // Before the microphone opens, a release only cancels its start.
        if (store.micState() === 'ptt-held') this.cancelCapture();
        else void loop.releasePtt();
        return;
      // The orb reports a hold as pttStart and pttEnd.
      case 'hold':
        return;
    }
  }

  protected onVoiceModeChange(mode: VoiceMicMode): void {
    void this.voice.setMicMode(mode);
  }

  /** The words of a clip that could not be transcribed: try again, or give them up. */
  protected onFailedClip(id: ClipSlotId, retry: boolean): void {
    const session = this.voiceSession();
    if (!session || session.submitting()) return;
    session.store.setVoiceError(null);
    session.store.setToast(null);
    if (retry) void session.loop.retryClip(id);
    else session.loop.removeClip(id);
  }

  /**
   * Escape or Cancel: drops the words since the microphone opened. Older text
   * stays, and in hands-free all text the user typed. A send is not undone. Tap
   * and push-to-talk close the microphone; hands-free listens on.
   */
  private cancelCapture(): void {
    const session = this.voiceSession();
    if (!session || session.submitting()) return;
    this.syncVoiceDraft();
    const text = this._currentMessage();
    const kept = session.textBeforeCapture();
    const handsFree = session.store.micMode() === 'hands-free';
    const offer = session.store.toast();
    session.loop.cancelDraft();
    // Restored text is not sent by hands-free before new speech joins it.
    if (kept.trim()) session.loop.editDraft(kept, { restored: true });
    if (text !== kept) {
      session.cancelledText = text;
      this.syncVoiceDraft();
      this.replaceDraft();
      if (kept.trim())
        session.store.setToast({
          message: 'New words discarded.',
          tone: 'info',
          action: 'undo',
        });
      return;
    }
    // Nothing on screen changed, so an open Undo or Retry voice stays on offer.
    if (handsFree && offer?.action) return session.store.setToast(offer);
    session.dropUndo();
    if (handsFree)
      session.store.setToast({
        message: 'Cancelled. Ptah still listens.',
        tone: 'info',
      });
    else if (kept.trim()) session.store.setToast(null);
  }

  private undoCancelledCapture(): void {
    const session = this.voiceSession();
    if (!session || session.submitting()) return;
    const kept = session.textBeforeCapture();
    if (!kept.trim()) {
      session.loop.undoCancel();
      // The loop forgets the words at a second cancel. Never replace words or
      // clips that arrived after the cancel.
      const { text, segments } = session.store.draft();
      if (text.trim() || segments.some((s) => s.kind === 'clip')) {
        // The composer shows the words only at the next render; a page that
        // hides before that must still store them.
        this.syncVoiceDraft();
        this.saveDraft();
        return;
      }
    } else if (this._currentMessage() !== kept) return;
    session.loop.editDraft(session.cancelledText, { restored: true });
    session.store.setToast(null);
    // Words come back: a plain save keeps the stored copy until the new write.
    this.syncVoiceDraft();
    this.saveDraft();
  }

  /** The voice shortcuts work anywhere on the page that shows the owning session. */
  private onVoiceKeydown(event: KeyboardEvent): void {
    // A new press of Space ends the old shortcut, even when the checks below ignore it
    // (macOS sends no Space keyup when Cmd is let go first).
    if (event.code === 'Space' && !event.repeat) this.shortcutSpace = false;
    const session = this.voiceSession();
    const field = this.textareaRef()?.nativeElement;
    if (!session || !field || event.defaultPrevented) return;
    if (!this.voiceInView()) return;
    // A Space without Ctrl/Cmd types a space, whatever the target: only the full
    // shortcut is a voice key here. The shared key map takes the text field for
    // the page background, so it must never see this key. A focused orb holds
    // with Space by itself.
    if (event.key === ' ' || event.code === 'Space') {
      const chord =
        (event.ctrlKey || event.metaKey) && event.shiftKey && !event.altKey;
      // A key repeat of the shortcut must not type spaces (a modifier let go
      // early) or arm a focused button, whose release would click it.
      if (event.repeat && this.shortcutSpace) {
        event.preventDefault();
        return;
      }
      this.shortcutSpace = chord;
      if (!chord) return;
    }
    // An open suggestion list owns these keys, also while it still loads.
    if (
      event.target === field &&
      this.composerInput.showSuggestions() &&
      (event.key === 'Enter' || event.key === 'Escape')
    )
      return;
    const { store } = session;
    const action = resolveDockKeydown(event, {
      micMode: store.micMode(),
      micState: store.micState(),
      voiceOutputState: store.voiceOutputState(),
      // Only Escape in hands-free reads this. Its words are not in the draft
      // before the send starts, so Escape must work while Ptah listens.
      hasDraft: true,
      orbAction: this.voiceOrb()?.action ?? null,
      host: field,
    });
    // Ctrl+Shift+T and Ctrl+Shift+A belong to the Command Center only.
    if (!action || action === 'openTyping' || action === 'requestStatus')
      return;
    if (action === 'cancelDraft') {
      // Escape in a dialog, another field or another pane belongs to that place.
      const target = event.target;
      if (
        target !== this.document.body &&
        !(
          target instanceof Node &&
          field.closest('.ptah-composer')?.contains(target)
        )
      )
        return;
      event.preventDefault();
      // A held key is one cancel.
      if (!event.repeat) this.cancelCapture();
      return;
    }
    event.preventDefault();
    if (action === 'pttStart') this.heldTalkKey = event.code;
    this.onVoiceAction(action);
  }

  private onVoiceKeyup(event: KeyboardEvent): void {
    if (this.shortcutSpace && event.code === 'Space') {
      this.shortcutSpace = false;
      // Without this a focused button is clicked when the shortcut is let go.
      event.preventDefault();
    }
    // macOS sends no keyup for a key that is let go while Cmd is down.
    if (
      this.heldTalkKey === null ||
      (event.code !== this.heldTalkKey && event.key !== 'Meta')
    )
      return;
    this.heldTalkKey = null;
    event.preventDefault();
    this.onVoiceAction('pttEnd');
  }

  /** The window lost focus, so no keyup will come: the hold ends unsent. */
  private onVoiceBlur(): void {
    this.shortcutSpace = false;
    if (this.heldTalkKey === null) return;
    this.heldTalkKey = null;
    this.onVoiceAction('pttCancel');
  }

  /** Moves focus to the card that waits for the user in this session. */
  private goToRequest(): void {
    const card = this.textareaRef()
      ?.nativeElement.closest('.cs-shell')
      ?.querySelector<HTMLElement>('[data-request-id], ptah-question-card');
    if (!card) return;
    card.scrollIntoView({ block: 'nearest' });
    card
      .querySelector<HTMLElement>('button:not([disabled]), input, textarea')
      ?.focus({ preventScroll: true });
  }

  /**
   * Keeps the text field and the voice draft equal. The voice draft wins when
   * a session appears here; after that, whichever side changed wins.
   */
  private syncVoiceDraft(): void {
    const session = this.draftSession();
    const text = this._currentMessage();
    if (session !== this.syncedSession) {
      this.syncedSession = session;
      this.syncedText = text;
    }
    if (!session) return;
    // The send owns the draft; the loop clears or keeps it when the send settles.
    const sending = session.submitting();
    // Hands-free must not send half-typed text: it waits for new speech.
    if (text !== this.syncedText && !sending) {
      session.loop.editDraft(text, { restored: true });
      // Hands-free stays open, so Cancel must know what the user typed meanwhile.
      if (session.store.micMode() === 'hands-free') {
        session.textBeforeCapture.set(session.store.draft().text);
        // Undo would put the cancelled words in place of the new text.
        session.dropUndo();
      }
    }
    const draft = session.store.draft().text;
    if (text !== this.syncedText && sending && draft !== text) return;
    this.syncedText = draft;
    if (draft !== text) this.showDraft(draft);
  }

  /** Shows new draft text and keeps the caret at the same words. */
  private showDraft(text: string): void {
    const previous = this._currentMessage();
    this._currentMessage.set(text);
    const field = this.textareaRef()?.nativeElement;
    if (!field || this.document.activeElement !== field) return;
    const caret = field.selectionStart;
    let same = 0;
    while (same < caret && previous[same] === text[same]) same++;
    const next = same === caret ? caret : caret + text.length - previous.length;
    field.value = text;
    field.setSelectionRange(next, next);
  }

  private setupVoice(): void {
    if (!this.voice.available) return;
    void this.voice.refreshProvider();
    // Listens only while this tab owns the voice, so other key presses cost nothing.
    effect((onCleanup) => {
      const session = this.voiceSession();
      if (!session) return;
      const down = (event: KeyboardEvent) => this.onVoiceKeydown(event);
      const up = (event: KeyboardEvent) => this.onVoiceKeyup(event);
      const blur = () => this.onVoiceBlur();
      const view = this.document.defaultView;
      this.document.addEventListener('keydown', down);
      this.document.addEventListener('keyup', up);
      view?.addEventListener('blur', blur);
      onCleanup(() => {
        this.document.removeEventListener('keydown', down);
        this.document.removeEventListener('keyup', up);
        view?.removeEventListener('blur', blur);
        this.shortcutSpace = false;
        // Nothing can end a hold of this composer any more. The draft is kept.
        if (this.heldTalkKey === null) return;
        this.heldTalkKey = null;
        if (this.voice.activeFor(session.tabId) === session)
          void this.voice.turnOff();
      });
    });
    effect((onCleanup) => {
      const tabId = this.composerTabId();
      if (!tabId) return;
      const composer: ChatVoiceComposer = {
        send: (text, source) => this.sendVoiceDraft(text, source),
        visible: () => this.voiceInView(),
        takeDraft: (text) => {
          // Text typed since the last sync is newer than the voice draft.
          if (this._currentMessage() === this.syncedText) this.showDraft(text);
          this.syncedText = text;
        },
        reportLostWords: () =>
          this.showComposerError(
            'Some of your speech could not be transcribed. Say it again or type it.',
          ),
        dropAttachments: (sent) => this.dropAttachments(sent),
      };
      onCleanup(this.voice.bindComposer(tabId, composer));
    });
    effect(() => {
      this._currentMessage();
      const store = this.draftSession()?.store;
      store?.draft();
      store?.micState();
      // The tab-switch effect restores this tab's draft first.
      if (this.composerTabId() !== this.draftTabId) return;
      untracked(() => this.syncVoiceDraft());
    });
  }

  /** The voice draft goes out as an ordinary message with the attachments shown here. */
  private sendVoiceDraft(text: string, source: DraftSource): Promise<boolean> {
    // The last clip can have landed after the latest sync.
    this.syncedText = text;
    if (this._currentMessage() !== text) this.showDraft(text);
    // Live voice also holds text that was only typed; that is no voice message.
    return this.sendMessage(source === 'voice');
  }

  public openCommandCenter(): void {
    this.appState.setCurrentView('command-center');
  }

  /** Non-null when the tab's session folder was reported unavailable (`SESSION_FOLDER_UNAVAILABLE`). */
  public readonly sessionFolderUnavailable = computed(() => {
    const tabId = this._sessionContext?.() ?? this.tabManager.activeTabId();
    return this.folderUnavailableStore.forTab(tabId);
  });

  /** Clear the missing-folder gate so the user can retry after restoring or opening the folder. */
  public retryUnavailableFolder(): void {
    const tabId = this._sessionContext?.() ?? this.tabManager.activeTabId();
    if (!tabId) return;
    this.folderUnavailableStore.clear(tabId);
  }

  /**
   * Per-tab compaction state. In canvas mode, scoped to this tile's tab
   * (a tile whose SESSION_CONTEXT resolves null shows no overlay); otherwise
   * the global active tab. Reads the SAME registry derivation as the
   * chat-view banner, so the overlay and banner always agree.
   */
  readonly resolvedIsCompacting = computed(() =>
    this.chatStore.isCompactingForTab(
      this._sessionContext
        ? this._sessionContext()
        : this.tabManager.activeTabId(),
    ),
  );
  private readonly textareaRef =
    viewChild<ElementRef<HTMLTextAreaElement>>('inputElement');

  // ---- Two-state streaming composer (rules in ComposerCompactStore) ----
  protected readonly compactStore = inject(ComposerCompactStore);
  private readonly cdr = inject(ChangeDetectorRef);
  private readonly injector = inject(Injector);
  private readonly document = inject(DOCUMENT);
  private readonly composerActivity = viewChild(ComposerActivityDirective);
  private readonly modelSelector = viewChild(ModelSelectorComponent);
  private readonly attachMenu = viewChild(ComposerAttachMenuComponent);

  /** The composer is folded into its one-row bar. */
  readonly isCompact = this.compactStore.compact;

  /** The peer dialog draft; provided by this component (see providers). */
  private readonly peerSendState = inject(PeerSessionSendState);

  /**
   * The compact viewport layout (below 640 px). Not the streaming fold above:
   * it moves the MCP and peer-send controls into the card's top strip, or on
   * a phone into the options tray.
   */
  protected readonly layoutCompact = inject(LayoutBreakpointService).isCompact;

  /**
   * Phone width (below 480 px). The card top strip is not rendered; the
   * toolbar keeps one row (options button, Stop, Send) and the secondary
   * controls move into a tray under it.
   */
  protected readonly isPhone = inject(PhoneWidthService).isPhone;

  /** The phone options tray is open. */
  protected readonly optionsOpen = signal(false);

  /** Ids of the tray groups, for the options button's aria-controls. */
  protected readonly trayId = `ptah-composer-tray-${nextTrayId++}`;

  /**
   * Bumped each time the tray opens or closes. A send keeps the value from its
   * submission: a result that comes back after the tray changed in between
   * (closed and reopened, or opened by the peer dialog) must not close it.
   */
  private optionsRevision = 0;

  /** Absent only in specs that build the class outside a view. */
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef, {
    optional: true,
  });

  private readonly mcpRegistry = inject(SessionMcpStatusRegistry);
  private readonly mcpStatus = inject(McpServerStatusService);

  /**
   * An MCP server needs action, or a notice shows. The MCP chip sits in the
   * options tray on a phone, so the options button carries this mark while
   * the tray is closed. Same rule as the chip.
   */
  protected readonly mcpNeedsAttention = computed(() =>
    this.mcpStatus.needsAttention(
      this.mcpRegistry.statusFor(this.tabSessionId(), this.mcpTabId())(),
    ),
  );

  /** The options button shows the MCP mark: a problem, and the chip is out of sight. */
  protected readonly showMcpMark = computed(
    () => this.mcpNeedsAttention() && !this.optionsOpen(),
  );

  /**
   * Open or close the phone options tray. A peer dialog is part of the tray,
   * so closing the tray also closes it: a hidden dialog would still count as
   * an open composer overlay.
   */
  protected toggleOptions(): void {
    if (this.optionsOpen()) this.closeOptions();
    else this.openOptions();
  }

  private openOptions(): void {
    if (this.optionsOpen()) return;
    this.optionsRevision++;
    this.optionsOpen.set(true);
  }

  /**
   * Close the tray and the peer dialog in it; the tray also closes after a
   * send. Focus on a tray control moves to the options button first, so it
   * never rests on a control that is about to be hidden.
   */
  private closeOptions(): void {
    const refocus = this.focusInTray();
    this.optionsRevision++;
    this.optionsOpen.set(false);
    this.peerSendState.isOpen.set(false);
    if (refocus) this.focusOptionsToggle();
  }

  /** The tray groups, as CSS selectors inside the toolbar. */
  private static readonly TRAY_GROUPS =
    '.ptah-composer-toolbar-start, .ptah-composer-model-group, .ptah-composer-extras';

  /** Keyboard focus is on a control of the tray. */
  private focusInTray(): boolean {
    const active = this.document.activeElement;
    return (
      active instanceof Element &&
      (this.host?.nativeElement.contains(active) ?? false) &&
      active.closest(ChatInputComponent.TRAY_GROUPS) !== null
    );
  }

  /**
   * Focus is on a control that exists twice, once in the top strip and once
   * in the phone tray (MCP, peer send, the mic).
   */
  private focusInSwappedControls(): boolean {
    const active = this.document.activeElement;
    return (
      active instanceof Element &&
      (this.host?.nativeElement.contains(active) ?? false) &&
      active.closest(
        '.ptah-composer-extras, [data-testid="composer-top-strip"]',
      ) !== null
    );
  }

  /** A tray menu is open, or a tray control has focus. */
  private trayInUse(): boolean {
    return (
      (this.attachMenu()?.isOpen() ?? false) ||
      (this.composerActivity()?.popoverOpen() ?? false) ||
      this.focusInTray()
    );
  }

  /** Keyboard focus is on the mic button of the phone tray. */
  private focusOnPhoneMic(): boolean {
    const active = this.document.activeElement;
    return (
      active instanceof Element &&
      (this.host?.nativeElement.contains(active) ?? false) &&
      active.closest('.ptah-composer-extras .ptah-composer-voice') !== null
    );
  }

  private focusOptionsToggle(): void {
    this.host?.nativeElement
      .querySelector<HTMLElement>('[data-testid="composer-options-toggle"]')
      ?.focus({ preventScroll: true });
  }

  protected readonly compactStatusLabel = computed(() =>
    this.resolvedIsCompacting() ? 'Optimizing context…' : 'Ptah is working…',
  );

  /** The model chip reuses the selector's own display rule. */
  protected readonly compactModelLabel = computed(
    () => this.modelSelector()?.effectiveModelDisplay() ?? '',
  );

  /** Polite screen-reader note for each fold change (empty at first). */
  protected readonly compactAnnouncement = signal('');

  /**
   * Open the full composer and put focus in the textarea now, inside the
   * triggering event. The view is checked first so the region is no longer
   * inert; a key press that expanded it then types into the textarea.
   */
  expandComposer(): void {
    this.compactStore.expand();
    this.cdr.detectChanges();
    this.textareaRef()?.nativeElement.focus({ preventScroll: true });
  }

  /**
   * Stop from the bar. The bar turns inert when the stream ends, which drops
   * its focus; the textarea takes it back on that expand.
   */
  protected stopFromCompact(): Promise<void> {
    this.focusTextareaOnExpand = true;
    return this.handleStop();
  }
  private focusTextareaOnExpand = false;

  /** Paste while folded: expand, then take the clipboard text and images. */
  protected pasteIntoCompact(event: ClipboardEvent): void {
    const text = event.clipboardData?.getData('text/plain') ?? '';
    event.preventDefault();
    this.expandComposer();
    if (text) this._currentMessage.update((current) => current + text);
    this.composerInput.handlePaste(event);
  }

  /** Wire the store and the polite fold announcement. */
  private setupCompactComposer(): void {
    this.compactStore.connect({
      scope: computed(
        () => this._sessionContext?.() ?? this.tabManager.activeTabId(),
      ),
      streaming: this.isActiveTabStreaming,
      hasContent: computed(
        () =>
          this._currentMessage().length > 0 ||
          this._selectedFiles().length > 0 ||
          this._pastedImages().length > 0,
      ),
      focused: computed(() => this.composerActivity()?.focusWithin() ?? false),
      overlayOpen: computed(
        () =>
          this.composerInput.showSuggestions() ||
          // Words that are captured or on their way must stay in view.
          this.voiceSession()?.store.captureOpen() === true ||
          this.draftSession()?.isSettling === true ||
          (this.attachMenu()?.isOpen() ?? false) ||
          (this.composerActivity()?.popoverOpen() ?? false) ||
          // An open peer dialog is a composer overlay: the composer must not
          // fold under it, or the fold would make the dialog inert.
          this.peerSendState.isOpen(),
      ),
      dragging: this.composerInput.dragging,
    });

    // A peer dialog lives in the options tray on a phone. When it opens (from
    // the folded bar, or across the 480 px line) the tray opens with it, so
    // the dialog is never inside a closed tray.
    effect(() => {
      if (this.isPhone() && this.peerSendState.isOpen()) {
        untracked(() => this.openOptions());
      }
    });

    // The 480 px line. Narrowing: a tray control that has focus or owns an open
    // menu stays in view, so the tray opens around it. Widening: the options
    // button goes away, so focus on it moves to the textarea, and the tray
    // state resets.
    let wasPhone = this.isPhone();
    effect(() => {
      const phone = this.isPhone();
      if (phone === wasPhone) return;
      wasPhone = phone;
      untracked(() => {
        // MCP, peer send and the mic are drawn again on the other side of the
        // line, so focus on one of them is lost with the old copy. Once the
        // view is rebuilt, a focus that fell to the page goes to the options
        // button on a phone and to the textarea above it.
        if (this.focusInSwappedControls()) {
          afterNextRender(
            () => {
              const active = this.document.activeElement;
              if (active && active !== this.document.body) return;
              if (this.isPhone()) this.focusOptionsToggle();
              else
                this.textareaRef()?.nativeElement.focus({
                  preventScroll: true,
                });
            },
            { injector: this.injector },
          );
        }
        if (phone) {
          if (this.trayInUse()) this.openOptions();
          return;
        }
        const active = this.document.activeElement;
        const toggle = this.host?.nativeElement.querySelector(
          '[data-testid="composer-options-toggle"]',
        );
        if (toggle && active === toggle) {
          this.textareaRef()?.nativeElement.focus({ preventScroll: true });
        }
        this.optionsRevision++;
        this.optionsOpen.set(false);
      });
    });

    let announced = false;
    effect(() => {
      const compact = this.isCompact();
      if (!announced && !compact) return;
      announced = true;
      untracked(() => {
        this.compactAnnouncement.set(
          compact
            ? 'Composer minimized while Ptah works. Start typing to expand it.'
            : 'Composer expanded.',
        );
        if (compact || !this.focusTextareaOnExpand) return;
        this.focusTextareaOnExpand = false;
        afterNextRender(
          () => {
            const active = this.document.activeElement;
            if (active && active !== this.document.body) return;
            this.textareaRef()?.nativeElement.focus({ preventScroll: true });
          },
          { injector: this.injector },
        );
      });
    });
  }

  /**
   * Textarea origin for Floating UI positioning.
   * Returns an object with elementRef to match the expected interface.
   * Replaces CdkOverlayOrigin which was removed in the native migration.
   */
  readonly textareaOrigin = computed(() => {
    const ref = this.textareaRef();
    return ref ? { elementRef: ref } : null;
  });

  private readonly dropdownRef = viewChild<UnifiedSuggestionsDropdownComponent>(
    'suggestionsDropdown',
  );
  readonly ArrowUpIcon = ArrowUp;
  protected readonly EllipsisIcon = Ellipsis;
  readonly FolderHintIcon = FolderIcon;
  readonly GitBranchIcon = GitBranch;
  readonly SquareIcon = Square;
  readonly ImageIconRef = ImageIcon;

  /**
   * Composer card classes (design-spec §6 card line: surface-1, 12 px radius,
   * hairline, inset highlight + elevation). The 1px border doubles as the
   * mode indicator: info while plan mode is active (agent plan mode or the
   * `plan` permission level), primary while autopilot is on, else the
   * neutral hairline that strengthens on focus-within.
   */
  readonly cardClasses = computed(() => {
    const base = `chat-composer-column chat-composer-card ${COMPOSER_CARD_CLASS}`;
    // The user's own approval mode does not apply to a bot.
    if (this.isBotTab()) return `${base} ${COMPOSER_CARD_BORDER_CLASS}`;
    if (
      this.autopilotState.agentPlanMode() ||
      this.autopilotState.permissionLevel() === 'plan'
    ) {
      return `${base} chat-composer-card--plan border-info/50 focus-within:border-info/70`;
    }
    if (this.autopilotState.enabled()) {
      return `${base} border-primary/40 focus-within:border-primary/60`;
    }
    return `${base} ${COMPOSER_CARD_BORDER_CLASS}`;
  });

  private _lastSessionId: string | null = null;
  /** The draft text; the input controller edits it, this component owns it. */
  private readonly _currentMessage = signal('');
  readonly attachments = inject(ComposerAttachmentsService);
  private readonly _selectedFiles = this.attachments.files;
  private readonly _pastedImages = this.attachments.images;
  private draftTabId: string | null = null;
  /** Drafts whose send is still pending, with the tab they were sent from. */
  private readonly sendsInFlight = new Set<{
    tabId: string | null;
    draft: ComposerDraft;
  }>();
  private lastDraft: {
    text: string;
    files: ChatFile[];
    images: ComposerImage[];
  } | null = null;
  /**
   * The store revision of `draftTabId` that this composer last wrote or loaded.
   * A higher one in the store means that another composer has saved since.
   */
  private syncedRevision = 0;
  readonly imageAttachmentError = this.attachments.error.asReadonly();
  readonly currentMessage = this._currentMessage.asReadonly();
  readonly selectedFiles = this._selectedFiles.asReadonly();
  readonly pastedImages = this._pastedImages.asReadonly();
  readonly canSend = computed(
    () =>
      this.attachments.pendingReads() === 0 &&
      // Words on their way count: the send waits for them.
      (this.voiceSession()?.store.captureOpen() === true ||
        (this.draftSession()?.store.draft().pendingClips ?? 0) > 0 ||
        this.currentMessage().trim().length > 0 ||
        this._pastedImages().length > 0 ||
        this._selectedFiles().length > 0),
  );

  /**
   * Ensure auth status has been loaded once so the badge can render.
   * No-op after the first successful load — the guard lives in the service.
   */
  ngOnInit(): void {
    void this.authState.loadAuthStatus();
  }

  ngOnDestroy(): void {
    this.saveDraft();
  }

  /**
   * Value sync only: the textarea sizes itself via `field-sizing: content`,
   * and trigger detection lives in the directives.
   */
  handleInput(event: Event): void {
    const { value } = event.target as HTMLTextAreaElement;
    this._currentMessage.set(value);
    // Erased text leaves the browser storage now, not on the next render.
    if (!value.trim()) this.saveDraft();
    this.syncVoiceDraft();
  }

  /**
   * Show a transient, user-visible error near the input area.
   * Auto-clears after 4 seconds.
   */
  private showComposerError(message: string): void {
    this.attachments.showError(message);
  }

  /**
   * Open native file picker to attach workspace files.
   * Uses RPC to bypass webview sandbox limitation.
   */
  async handleAttachFiles(): Promise<void> {
    await this.attachments.pickFiles();
  }

  async handleAttachImages(): Promise<void> {
    await this.attachments.pickImages();
  }

  /** Dragover with files: show the drop zone and open a folded composer. */
  handleDragOver(event: DragEvent): void {
    if (this.composerInput.handleDragOver(event) && this.isCompact()) {
      this.compactStore.expand();
    }
  }

  /**
   * Handle effort level change from EffortSelectorComponent.
   * The EffortSelectorComponent now persists directly via EffortStateService,
   * so this handler is kept for any additional side-effects if needed.
   */
  onEffortChange(_effort: EffortLevel | undefined): void {
    console.log('ChatInputComponent.onEffortChange called');
  }

  /**
   * Sends the draft. While live voice holds it, the loop first waits for words
   * still in transcription, then sends once through `sendVoiceDraft`.
   */
  async handleSend(): Promise<void> {
    this.syncVoiceDraft();
    const session = this.draftSession();
    if (
      session &&
      (session.isSettling ||
        session.store.captureOpen() ||
        session.store.draft().text.trim() !== '')
    ) {
      const blockReason = this.sessionStartGuard?.();
      if (blockReason) {
        this.showComposerError(blockReason);
        return;
      }
      const tabId = this.composerTabId();
      const result = await session.loop.finishDraft();
      // Nothing was said, but the message still has its image.
      if (result !== 'empty' || this._pastedImages().length === 0) return;
      // The composer can show another tab by now.
      if (this.composerTabId() !== tabId) return;
      session.store.setToast(null);
      await this.sendMessage();
      return;
    }
    const tabId = this.composerTabId();
    if (await this.sendMessage()) this.voice.silenceSpeech(tabId);
  }

  /** False when nothing was sent and the draft is kept. */
  private async sendMessage(fromVoice = false): Promise<boolean> {
    // Composer is read-only while the session is attached to a messaging
    // binding — block sends; the user must "Resolve back to webview" first.
    if (
      this.attachedReadOnly() ||
      this.botUnavailableReason() !== null ||
      this.commandCenterHeld() ||
      this.sessionFolderUnavailable() !== null ||
      this.attachments.pendingReads() > 0
    ) {
      return false;
    }
    const content = this.currentMessage().trim();
    const images = this._pastedImages();
    if (!content && images.length === 0) return false;
    const blockReason = this.sessionStartGuard?.();
    if (blockReason) {
      this.showComposerError(blockReason);
      return false;
    }
    const normalizedContent = content;
    // Captured before the await: the user may switch tabs while it runs, and
    // the draft effect then shows (and stores) another tab's draft.
    const sendingTabId =
      this._sessionContext?.() ?? this.tabManager.activeTabId();
    const submitted = {
      text: this._currentMessage(),
      files: this._selectedFiles(),
      images,
    };
    const revision =
      this.draftTabId === sendingTabId ? this.syncedRevision : null;
    // A double click, or Enter then a click, re-submits the unchanged draft
    // while its send is pending. An edited or other-tab draft still sends.
    for (const pending of this.sendsInFlight) {
      if (
        pending.tabId === sendingTabId &&
        this.isSubmittedDraft(submitted, pending.draft)
      ) {
        return false;
      }
    }
    // The tray and the peer dialog as the send started: a result that comes
    // back late must not close what the user opened after it.
    const trayOpenAtSend = this.optionsOpen();
    const revisionAtSend = this.optionsRevision;
    const peerOpenAtSend = this.peerSendState.isOpen();
    const inFlight = { tabId: sendingTabId, draft: submitted };
    this.sendsInFlight.add(inFlight);
    const sendingBot = this.resolvedTab()?.bot;
    const endBotSubmit =
      sendingBot && sendingTabId
        ? this.botTabState.beginSubmit(sendingTabId, submitted)
        : undefined;
    if (sendingTabId) this.draftStore.beginSend(sendingTabId, [submitted.text]);

    try {
      const sendAttachments = this.attachments.toSendOptions();
      const outcome = await this.chatStore.sendOrQueueMessage(
        normalizedContent || 'What is in this image?',
        {
          ...sendAttachments,
          ...(!normalizedContent && { authoredText: '' }),
          // A bot run records the voice channel; other chats ignore it.
          ...(fromVoice && { voice: true as const }),
          tabId: this._sessionContext?.() ?? undefined,
        },
      );
      if (sendingBot && sendingTabId && outcome?.success === false) {
        this.returnDraftToReplacedBotTab(sendingBot, sendingTabId, submitted);
      }
      // When the session folder is unavailable, or the tab moves to a new chat,
      // no bubble holds the prompt; keep the draft so the user does not lose it.
      if (
        outcome?.errorCode === SESSION_FOLDER_UNAVAILABLE_CODE ||
        outcome?.keepDraft
      ) {
        return false;
      }
      // A failed send also clears: the sender keeps the prompt as the user's
      // bubble, so a kept draft would duplicate it on retry.
      // Only what was sent goes, from the draft of the sending tab and from
      // every composer that shows that tab: a newer edit or attachment stays.
      if (this.draftTabId === sendingTabId) this.dropSentDraft(submitted);
      if (sendingTabId)
        this.draftStore.settleSend(sendingTabId, submitted, revision);
      // A rollover moved an edited draft to the new tab, with what was sent.
      if (sendingBot && sendingTabId && outcome?.success !== false) {
        const replacement = this.replacementOf(sendingBot, sendingTabId);
        if (replacement)
          this.draftStore.settleMovedSend(replacement.id, submitted);
      }
      // The emptied `[value]` binding plus `field-sizing: content` shrink the
      // textarea back to its resting height — no manual height reset.
      // Phone: the tray closes after a send that went through, so the next
      // message starts from the one-row toolbar. A failed result keeps it
      // open. So does a result for another tab, one that arrives after the
      // tray changed or the peer dialog opened, or one that arrives while a
      // tray menu is open or a tray control has focus.
      if (
        outcome?.success !== false &&
        trayOpenAtSend &&
        this.optionsOpen() &&
        this.optionsRevision === revisionAtSend &&
        !this.trayInUse() &&
        this.peerSendState.isOpen() === peerOpenAtSend &&
        (this._sessionContext?.() ?? this.tabManager.activeTabId()) ===
          sendingTabId
      ) {
        this.closeOptions();
      }
      return true;
    } catch (error) {
      console.error('[ChatInputComponent] Failed to send message:', error);
      return false;
    } finally {
      this.sendsInFlight.delete(inFlight);
      endBotSubmit?.();
      if (sendingTabId) this.draftStore.endSend(sendingTabId, [submitted.text]);
    }
  }

  /**
   * A rollover replaced the tab while its message was on the way, and the
   * message was then refused. The old tab is gone, so its text goes to the new
   * one; a refused `/rollover` has nothing left to do there.
   */
  private returnDraftToReplacedBotTab(
    bot: BotTabBinding,
    sentFromTabId: string,
    draft: ComposerDraft,
  ): void {
    if (draft.text.trim() === BOT_ROLLOVER_COMMAND) return;
    const tab = this.replacementOf(bot, sentFromTabId);
    if (!tab) return;
    this.composerRestore.restore(tab.id, [draft.text]);
    this.composerRestore.restoreAttachments(tab.id, draft.files, draft.images);
  }

  /** The tab that took over the conversation of a closed bot tab. */
  private replacementOf(bot: BotTabBinding, tabId: string): TabState | null {
    if (this.tabManager.findTabByIdAcrossWorkspaces(tabId)) return null;
    return this.tabManager.findBotTabByConversation(bot.conversationId);
  }

  /**
   * Stop streaming (abort current response).
   * Uses abortWithConfirmation() to warn user about running sub-agents.
   */
  async handleStop(): Promise<void> {
    const tabId = this._sessionContext?.() ?? this.tabManager.activeTabId();
    this.voice.markStopped(tabId, true);
    if (tabId && this.sessionStopHandler?.(tabId) === 'handled') return;
    try {
      const aborted = await this.chatStore.abortWithConfirmation();
      if (!aborted) this.voice.markStopped(tabId, false);
      console.log('[ChatInputComponent] Stop requested, aborted:', aborted);
    } catch (error) {
      console.error('[ChatInputComponent] Failed to stop streaming:', error);
    }
  }

  /**
   * Restore content to input textarea (called by effect when signal changes)
   * FIX #2: Check if input is empty before restoring to prevent overwriting user input
   * @param content - Content to restore to input
   * @param options - `replace: true` overwrites a non-empty input. Used for
   *   explicit user selections (a prompt picked from the `/` dropdown, which
   *   replaces the trigger and the input); the queued-restore effect keeps
   *   the default so it never clobbers typed text.
   */
  restoreContentToInput(
    content: string,
    options?: { replace?: boolean },
  ): void {
    if (!options?.replace && this._currentMessage().trim()) {
      return;
    }
    this.composerInput.replaceText(content);
  }

  constructor() {
    this.composerInput.connect({
      text: this._currentMessage,
      textarea: this.textareaRef,
      dropdown: this.dropdownRef,
      commands: computed(() =>
        this.isBotTab() ? BOT_COMMANDS : DISCOVERY_COMMANDS,
      ),
      commandScope: computed(() => {
        const tab = this.resolvedTab();
        const sessionId =
          tab?.claudeSessionId ?? this.tabSessionId() ?? undefined;
        return {
          sessionId,
          workspaceRoot: this.workspaceRoot() ?? undefined,
          ...(tab?.providerId ? { providerId: tab.providerId } : {}),
        };
      }),
      fileMode: signal<ComposerFileMode>('reference').asReadonly(),
      prompts: computed(() => !this.isBotTab()),
      // Read-only while attached to messaging or held by Command Center:
      // Enter must not send (handleSend checks the same gates).
      submit: () => {
        if (
          this.attachedReadOnly() ||
          this.botUnavailableReason() !== null ||
          this.commandCenterHeld() ||
          this.sessionFolderUnavailable() !== null
        ) {
          return;
        }
        void this.handleSend();
      },
    });
    this.setupCompactComposer();
    this.draftTabId = this._sessionContext?.() ?? this.tabManager.activeTabId();
    if (this.draftTabId) this.restoreDraft(this.draftTabId);
    const releaseDraftFlush = this.draftStore.registerLiveComposer({
      read: (tabId) => this.liveDraftFor(tabId),
      dropSent: (tabId, submitted) => {
        if (tabId === this.draftTabId) this.dropSentDraft(submitted);
      },
      dropAttachments: (tabId, sent) => {
        if (tabId === this.draftTabId) this.dropAttachments(sent);
      },
      saveEdit: () => this.saveDraft(),
    });
    inject(DestroyRef).onDestroy(releaseDraftFlush);
    effect(() => {
      const tabId = this._sessionContext?.() ?? this.tabManager.activeTabId();
      if (tabId !== this.draftTabId) {
        untracked(() => {
          this.saveDraft();
          this.draftTabId = tabId;
          if (tabId) {
            this.restoreDraft(tabId);
            this.applyComposerRestore(tabId);
          } else this.clearLocalDraft();
        });
      }
      this._currentMessage();
      this._selectedFiles();
      this._pastedImages();
      untracked(() => this.saveDraft());
    });
    // Follow-ups a Stop withdrew, a withdrawn queued item, a failed one
    // (TASK_2026_884): waiting per tab until this composer shows that tab.
    effect(() => {
      const tabId = this._sessionContext?.() ?? this.tabManager.activeTabId();
      if (!tabId || this.composerRestore.pendingFor(tabId) === null) return;
      if (this.voiceSending()) return;
      untracked(() => {
        if (tabId === this.draftTabId) this.applyComposerRestore(tabId);
      });
    });
    effect(() => {
      const tabId = this._sessionContext?.() ?? this.tabManager.activeTabId();
      if (!tabId || this.composerRestore.pendingAttachmentsFor(tabId) === null)
        return;
      if (this.voiceSending()) return;
      untracked(() => {
        if (tabId !== this.draftTabId) return;
        const restored = this.composerRestore.mergeAttachments(
          tabId,
          this.attachments.files(),
          this.attachments.images(),
        );
        if (!restored) return;
        this.attachments.restore(restored.files, restored.images);
      });
    });
    this.setupVoice();
    effect(() => {
      const currentTabId = this.tabManager.activeTabId();
      if (currentTabId !== this._lastSessionId) {
        if (this._lastSessionId !== null && currentTabId !== null) {
          this.commandDiscovery.clearCache();
        }
        this._lastSessionId = currentTabId;
      }
    });
  }

  /**
   * This composer's current value for `tabId`, or `null` when the local
   * fields belong to another tab. `ComposerDraftStore` reads it before a close
   * check so the check sees text typed in the same frame: the save effect has
   * not run yet.
   *
   * Matches `draftTabId`, the owner of the local fields. After a tab switch
   * the fields keep the old tab's content until the switch effect saves it and
   * restores the new tab, so the shown tab is not the owner yet.
   */
  liveDraftFor(tabId: string): ComposerDraft | null {
    if (this.draftTabId !== tabId) return null;
    return {
      text: this._currentMessage(),
      files: this._selectedFiles(),
      images: this._pastedImages(),
    };
  }

  /** Saves after Cancel or Undo: the stored copy of the old words goes now. */
  private replaceDraft(): void {
    this.lastDraft = null;
    this.saveDraft((tabId, draft) => this.draftStore.replaceText(tabId, draft));
  }

  private saveDraft(
    write = (tabId: string, draft: ComposerDraft) =>
      this.draftStore.save(tabId, draft),
  ): void {
    if (!this.draftTabId) return;
    if (!this.tabManager.findTabByIdAcrossWorkspaces(this.draftTabId)) return;
    const text = this._currentMessage();
    const files = this._selectedFiles();
    const images = this._pastedImages();
    if (
      this.lastDraft?.text === text &&
      this.lastDraft.files === files &&
      this.lastDraft.images === images
    )
      return;
    this.lastDraft = { text, files, images };
    if (!text && files.length === 0 && images.length === 0)
      this.draftStore.clear(this.draftTabId);
    else write(this.draftTabId, { text, files, images });
    this.syncedRevision = this.draftStore.revisionOf(this.draftTabId);
  }

  /**
   * Put the tab's restored follow-up text in front of what the composer holds
   * (it was typed earlier), so neither is lost.
   */
  private applyComposerRestore(tabId: string): void {
    // A voice send owns the draft; the restore waits until it settles.
    if (this.voiceSending()) return;
    // Join the voice draft first, so neither text replaces the other.
    this.syncVoiceDraft();
    const restored = this.composerRestore.consume(tabId);
    if (restored === null) return;
    const current = this._currentMessage();
    this.restoreContentToInput(
      current.trim()
        ? `${restored}
${current}`
        : restored,
      { replace: true },
    );
    this.syncVoiceDraft();
  }

  private restoreDraft(tabId: string): void {
    const draft = this.draftStore.restoreFor(tabId);
    this.syncedRevision = this.draftStore.revisionOf(tabId);
    this._currentMessage.set(draft?.text ?? '');
    this.attachments.restore(draft?.files ?? [], draft?.images ?? []);
    this.lastDraft = {
      text: this._currentMessage(),
      files: this._selectedFiles(),
      images: this._pastedImages(),
    };
  }

  /** The local fields follow the same rule as `ComposerDraftStore.settleSend`. */
  private dropSentDraft(submitted: ComposerDraft): void {
    const shown = {
      text: this._currentMessage(),
      files: this._selectedFiles(),
      images: this._pastedImages(),
    };
    const left = draftLeftAfterSend(shown, submitted);
    if (left === shown) return;
    const ownsStored =
      this.draftTabId !== null &&
      this.draftStore.revisionOf(this.draftTabId) === this.syncedRevision;
    this._currentMessage.set('');
    if (left) {
      // Not `restore()`: that aborts an upload that still runs.
      this._selectedFiles.set(left.files);
      this._pastedImages.set(left.images);
    } else this.attachments.clear();
    // The stored draft is this composer's own: store what is left of it. Else
    // it is a newer edit of another composer, which no save may replace now.
    if (ownsStored) this.saveDraft();
    else
      this.lastDraft = {
        text: '',
        files: this._selectedFiles(),
        images: this._pastedImages(),
      };
    this.composerInput.resetTriggers();
  }

  /** Takes the attachments of `sent` out of the local fields; the text stays. */
  private dropAttachments(sent: Pick<ComposerDraft, 'files' | 'images'>): void {
    const paths = new Set(sent.files.map((file) => file.path));
    const ids = new Set(sent.images.map((image) => image.id));
    const files = this._selectedFiles();
    const images = this._pastedImages();
    // Not `restore()`: that aborts an upload that still runs. A new list
    // without a change would only save the draft again.
    if (files.some((file) => paths.has(file.path)))
      this._selectedFiles.set(files.filter((f) => !paths.has(f.path)));
    if (images.some((image) => ids.has(image.id)))
      this._pastedImages.set(images.filter((i) => !ids.has(i.id)));
  }

  /** The same text and the same file and image lists (by reference). */
  private isSubmittedDraft(
    draft: ComposerDraft | undefined,
    submitted: ComposerDraft,
  ): boolean {
    return (
      draft !== undefined &&
      draft.text === submitted.text &&
      draft.files === submitted.files &&
      draft.images === submitted.images
    );
  }

  private clearLocalDraft(): void {
    this._currentMessage.set('');
    this.attachments.clear();
    this.lastDraft = null;
  }
}
