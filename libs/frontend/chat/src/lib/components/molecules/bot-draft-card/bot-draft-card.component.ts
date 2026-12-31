import { AppStateManager } from '@ptah-extension/core';
import {
  isBotDraftMcpTool,
  newBotToolGrants,
  requiresBotDraftToolConfirmation,
  uncheckedBotDraftToolWarning,
} from '@ptah-extension/shared';
import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  ElementRef,
  Injector,
  afterNextRender,
  computed,
  effect,
  inject,
  input,
  output,
  signal,
  untracked,
} from '@angular/core';
import {
  PtahBadgeDirective,
  PtahButtonDirective,
  PtahCheckboxDirective,
  PtahInputDirective,
  PtahSelectDirective,
  PtahTextareaDirective,
} from '@ptah-extension/ui';
import type {
  BotDraftApprovalMode,
  BotDraftFieldName,
  BotDraftInput,
  BotDraftMemory,
  BotDraftScopeKind,
  BotDraftView,
} from '@ptah-extension/shared';
import { LucideAngularModule } from 'lucide-angular';
import { BotDraftClient } from '../../../services/bot-draft/bot-draft.client';
import * as h from './bot-draft-card.helpers';
import type {
  BotDraftToolResultRef,
  CardBlocker,
  InstructionDiffLine,
  NameCheckState,
} from './bot-draft-card.helpers';

export type { CardBlocker, NameCheckState };

const NAME_CHECK_DEBOUNCE_MS = 300;
const PREVIEW_LINE_LIMIT = 6;
let nextCardId = 0;

@Component({
  selector: 'ptah-bot-draft-card',
  standalone: true,
  imports: [
    LucideAngularModule,
    PtahBadgeDirective,
    PtahButtonDirective,
    PtahCheckboxDirective,
    PtahInputDirective,
    PtahSelectDirective,
    PtahTextareaDirective,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './bot-draft-card.component.html',
  styleUrl: './bot-draft-card.component.css',
})
export class BotDraftCardComponent {
  protected readonly instanceId = ++nextCardId;
  private readonly client = inject(BotDraftClient);
  private readonly appState = inject(AppStateManager);
  private readonly destroyRef = inject(DestroyRef);
  private readonly injector = inject(Injector);
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);

  protected readonly icons = h.BOT_DRAFT_CARD_ICONS;

  // Inputs
  readonly toolName = input<string | undefined>(undefined);
  readonly toolInput = input<Record<string, unknown> | undefined>(undefined);
  readonly toolResult = input<BotDraftToolResultRef | null>(null);
  readonly isError = input<boolean>(false);
  readonly nodeError = input<string | undefined>(undefined);
  /** Raw tool output; holds the reason when the proposal was refused. */
  readonly toolOutput = input<unknown>(undefined);
  readonly executionAvailable = input<boolean>(true);

  // Outputs
  readonly talkToBot = output<{ botId: string }>();
  readonly openInBots = output<{ botId: string }>();

  // Internal state
  protected readonly loadError = signal<string | null>(null);
  protected readonly submitting = signal(false);
  /** Which create button the user pressed; drives only the busy mark. */
  protected readonly turningOn = signal(false);
  protected readonly acceptError = signal<string | null>(null);
  protected readonly errorTitle = signal('');
  protected readonly desktopControlBlocked = signal(false);
  protected readonly revisionConflict = signal(false);
  protected readonly actionFeedback = signal<string | null>(null);
  /** The newer draft has no card that can take focus on this page. */
  protected readonly newerDraftMissing = signal(false);

  protected readonly detailsOpen = signal(false);
  protected readonly instructionsExpanded = signal(false);
  protected readonly instructionsShownOnce = signal(false);
  protected readonly detailsShownOnce = signal(false);

  /**
   * The stored text plus the user's own edits. Accept sends exactly this.
   * The template displays {@link shown}, never the other way around.
   */
  protected readonly workingDefinition = signal<BotDraftInput>(
    h.EMPTY_DRAFT_INPUT,
  );
  protected readonly hasUserEdits = signal(false);
  protected readonly editing = signal(false);
  protected readonly editBuffer = signal<BotDraftInput>(h.EMPTY_DRAFT_INPUT);
  protected readonly editError = computed(() => {
    const { whyBot, instructions } = this.editBuffer();
    if (!whyBot.trim())
      return { field: 'whyBot', message: 'Why a bot is required.' };
    if (!instructions.trim())
      return { field: 'instructions', message: 'Instructions are required.' };
    return null;
  });
  protected readonly editAllowToolsText = signal('');
  protected readonly editDenyToolsText = signal('');

  protected readonly agentChangedWhileEdited = signal(false);
  protected readonly showingAgentChanges = signal(false);

  protected readonly confirmWorkspaceMemory = signal(false);
  protected readonly confirmAutoApproval = signal(false);
  protected readonly confirmUserScope = signal(false);
  protected readonly confirmToolWidening = signal(false);

  protected readonly nameCheckState = signal<NameCheckState>('ok');

  private loadedDraftId: string | null = null;
  private loadedRevision: number | null = null;
  private loadedStatus: BotDraftView['status'] | null = null;
  private nameDebounceTimer: ReturnType<typeof setTimeout> | null = null;
  private nameCheckSequence = 0;

  protected readonly draftId = computed(
    () => this.toolResult()?.draftId ?? null,
  );

  protected readonly draft = computed<BotDraftView | null>(() => {
    const id = this.draftId();
    if (!id) return null;
    return this.client.draftFor(id)();
  });

  protected readonly failureReason = computed(
    () =>
      this.nodeError() ||
      h.extractDraftFailureReason(this.toolOutput()) ||
      'Could not propose a bot draft.',
  );

  protected readonly canAcceptOnHost = this.client.canAcceptOnHost;

  /** Display copies with hidden characters as markers. Never sent back. */
  protected readonly shown = computed(() =>
    h.revealDefinition(this.workingDefinition()),
  );
  protected readonly shownProposed = computed(() =>
    h.revealDefinition(this.draft()?.proposed ?? h.EMPTY_DRAFT_INPUT),
  );
  protected readonly shownSaved = computed(() => {
    const saved = this.draft()?.target?.current;
    return saved ? h.revealDefinition(saved) : null;
  });

  protected readonly operation = computed<'create' | 'update'>(
    () => this.draft()?.operation ?? 'create',
  );

  protected readonly currentName = computed(() =>
    this.draft()
      ? h.reveal(this.draft()?.result?.name ?? '') ||
        this.shown().name ||
        this.shownProposed().name
      : h.reveal(h.extractDraftNameFallback(this.toolInput())),
  );
  protected readonly initials = computed(() =>
    h.botInitials(this.currentName()),
  );
  protected readonly suggestedAlternateName = computed(() =>
    h.suggestAlternateBotName(this.workingDefinition().name),
  );
  protected readonly workspaceLabel = computed(() => {
    const label = this.draft()?.workspaceLabel;
    return label ? h.reveal(label) : null;
  });
  protected readonly workspaceUnavailable = computed(
    () => this.operation() === 'create' && this.workspaceLabel() === null,
  );
  protected readonly locationText = computed(() =>
    h.formatScopeLocationText(
      this.draft()?.result?.scope ?? this.workingDefinition().scope,
      this.workspaceLabel(),
    ),
  );
  protected readonly proposerSubline = computed(() =>
    h.formatProposerSubline(this.draft()?.proposer),
  );
  protected readonly outcomeLine = computed(() =>
    h.buildDraftOutcomeLine({
      name: this.shown().name,
      locationText: this.locationText(),
      operation: this.operation(),
      savedEnabled: this.draft()?.target?.enabled ?? false,
    }),
  );
  protected readonly instructionLines = computed(() =>
    h.computeInstructionLines(this.shown().instructions),
  );
  protected readonly previewLines = computed(() =>
    this.instructionLines().slice(0, PREVIEW_LINE_LIMIT),
  );
  protected readonly flaggedLines = computed<ReadonlySet<number>>(() =>
    h.collectFlaggedLines(this.draft()?.hints ?? []),
  );
  protected readonly hasHints = computed(
    () => (this.draft()?.hints.length ?? 0) > 0,
  );
  private readonly workingCheck = signal<{
    diagnostics: BotDraftView['diagnostics'];
    runtime: BotDraftInput['runtime'];
  } | null>(null);
  private readonly diagnostics = computed(() => {
    const stored = this.draft()?.diagnostics ?? [];
    const local = this.workingCheck()?.diagnostics;
    if (!local) return stored;
    // A newer bot blocks the draft whatever the user selected in the card.
    const code = 'REVISION_CONFLICT';
    return local.some((item) => item.code === code)
      ? local
      : [...local, ...stored.filter((item) => item.code === code)];
  });
  protected readonly missingSkillIds = computed(() => {
    const missing = h.extractUnresolvedSkillDiagnostics(this.diagnostics());
    return [...new Set(this.workingDefinition().skills)].filter((id) =>
      missing.has(id),
    );
  });

  /** Denied tools that the catalog does not know; an edit that drops the deny clears it. */
  protected readonly uncheckedDeniedTools = computed(() =>
    h.uncheckedDeniedTools(
      this.diagnostics(),
      this.workingDefinition().toolRequirements,
    ),
  );
  protected readonly runtimeWarning = computed(() =>
    this.workingDefinition().runtime.kind === 'default'
      ? null
      : this.diagnostics().find((d) => d.code === 'CAPABILITIES_UNKNOWN')
          ?.message,
  );
  protected readonly unavailableModelDiag = computed(() =>
    h.extractUnavailableModelDiagnostic(this.diagnostics()),
  );

  protected readonly showModelBlocker = computed(() => {
    const runtime = this.workingDefinition().runtime;
    const diagnostic = this.unavailableModelDiag();
    if (!diagnostic || runtime.kind === 'default') return false;
    return (
      diagnostic.code === 'MODELS_UNAVAILABLE' ||
      this.draft()?.operation !== 'update' ||
      JSON.stringify(runtime) !==
        JSON.stringify(this.draft()?.target?.current.runtime)
    );
  });

  protected readonly suggestions = computed(() =>
    h.computeSuggestionFlags(this.draft()),
  );
  protected readonly confirmNeeds = computed(() =>
    h.computeConfirmationFlags(this.draft(), this.workingDefinition()),
  );

  protected readonly toolWidening = computed(() => {
    const d = this.draft();
    const def = this.workingDefinition();
    if (this.operation() !== 'update' || !d?.target) {
      const addedAllow = def.toolRequirements.allow.filter(
        requiresBotDraftToolConfirmation,
      );
      return { widened: addedAllow.length > 0, addedAllow, removedDeny: [] };
    }
    return h.computeToolWidening(
      d.target.current.toolRequirements,
      def.toolRequirements,
    );
  });

  protected readonly uncheckedToolWarnings = computed(() => {
    const draft = this.draft();
    const warnings = new Set(
      this.diagnostics()
        .filter((d) => d.code === 'TOOL_UNRESOLVED' && d.severity === 'warning')
        .map((d) => d.message),
    );
    if (!draft) return [];
    const saved = draft.target?.current.toolRequirements;
    const proposed = newBotToolGrants(saved, draft.proposed.toolRequirements);
    return [
      ...new Set(
        newBotToolGrants(saved, this.workingDefinition().toolRequirements),
      ),
    ]
      .filter(isBotDraftMcpTool)
      .filter(
        (id) =>
          !proposed.includes(id) ||
          warnings.has(uncheckedBotDraftToolWarning(id)),
      )
      .map(uncheckedBotDraftToolWarning);
  });

  protected readonly changedFieldList = computed<readonly BotDraftFieldName[]>(
    () => {
      const d = this.draft();
      if (!d?.target) return d?.changedFields ?? [];
      return h.computeChangedFieldList(
        d.target.current,
        this.workingDefinition(),
      );
    },
  );
  protected readonly changedFields = computed<ReadonlySet<BotDraftFieldName>>(
    () => new Set(this.draft()?.target ? this.changedFieldList() : []),
  );
  protected readonly agentRevisionFields = computed(() => {
    const d = this.draft();
    if (!d) return '';
    return h
      .computeChangedFieldList(d.proposed, this.workingDefinition())
      .map(h.formatFieldLabel)
      .join(', ');
  });

  protected readonly instructionDiffLines = computed<
    readonly InstructionDiffLine[]
  >(() => {
    const d = this.draft();
    if (!d?.target) return [];
    return h.computeInstructionDiffLines(
      d.target.current.instructions,
      this.workingDefinition().instructions,
    );
  });

  protected readonly blockers = computed<readonly CardBlocker[]>(() => {
    const d = this.draft();
    if (!d || d.status !== 'pending-review') return [];
    const needs = this.confirmNeeds();
    return h.computeCardBlockers({
      nameCheckState: this.nameCheckState(),
      editing: this.editing(),
      userScopeWithWorkspaceMemory:
        this.workingDefinition().scope === 'user' &&
        this.workingDefinition().memory === 'workspace',
      name: this.shown().name,
      locationText: this.locationText(),
      missingSkillIds: this.missingSkillIds(),
      showModelBlocker: this.showModelBlocker(),
      needsMemoryConfirmation: needs.memory,
      confirmWorkspaceMemory: this.confirmWorkspaceMemory(),
      needsAutoApprovalConfirmation: needs.approval,
      confirmAutoApproval: this.confirmAutoApproval(),
      needsUserScopeConfirmation: needs.scope,
      confirmUserScope: this.confirmUserScope(),
      toolWidened: this.toolWidening().widened,
      confirmToolWidening: this.confirmToolWidening(),
      instructionsShownOnce: this.instructionsShownOnce(),
      detailsShownOnce: this.detailsShownOnce(),
      operation: this.operation(),
      diagnosticBlockers: h.computeDiagnosticBlockers(
        this.diagnostics(),
        newBotToolGrants(
          d.target?.current.toolRequirements,
          this.workingDefinition().toolRequirements,
        ),
        this.revisionConflict(),
        JSON.stringify(this.workingDefinition().runtime) !==
          JSON.stringify(this.workingCheck()?.runtime ?? d.proposed.runtime),
      ),
    });
  });
  protected readonly canRecheck = computed(() =>
    this.blockers().some((blocker) => blocker.kind === 'catalog'),
  );

  protected readonly showNameBox = computed(() => {
    const state = this.nameCheckState();
    return state !== 'ok' || h.hasDuplicateNameDiagnostic(this.diagnostics());
  });

  protected readonly primaryDisabled = computed(() => {
    const d = this.draft();
    if (!d || d.status !== 'pending-review') return true;
    if (this.submitting()) return true;
    if (!this.canAcceptOnHost()) return true;
    return this.blockers().length > 0;
  });

  protected readonly expiryLabel = computed(() => {
    const d = this.draft();
    return d ? h.formatRelativeExpiry(d.expiresAt) : '';
  });
  protected readonly formatRuntime = h.formatRuntimeLabel;
  protected readonly reveal = h.reveal;
  protected readonly formatField = h.formatFieldLabel;
  protected readonly formatHint = h.formatHintLabel;
  protected readonly formatMemory = h.formatMemoryDisplayLabel;
  protected readonly formatApproval = h.formatApprovalDisplayLabel;
  protected readonly formatScope = h.formatScopeDisplayLabel;

  constructor() {
    this.destroyRef.onDestroy(() => this.clearNameTimer());
    effect(() => {
      const id = this.draftId();
      if (!id || id === this.loadedDraftId || !this.canAcceptOnHost()) return;
      this.loadedDraftId = id;
      this.loadedRevision = null;
      this.loadedStatus = null;
      untracked(() => void this.fetchDraft(id));
    });
    effect(() => {
      const d = this.draft();
      if (!d) return;
      const previousStatus = this.loadedStatus;
      this.loadedStatus = d.status;
      if (this.loadedRevision === d.draftRevision) {
        if (previousStatus !== d.status)
          untracked(() => this.onDraftStatusChanged(d));
        else if (d.status === 'pending-review')
          untracked(() => this.refreshNameCheck(d));
        return;
      }
      const isInitial = this.loadedRevision === null;
      this.loadedRevision = d.draftRevision;
      untracked(() => this.onDraftRevisionLoaded(d, isInitial));
    });
  }

  /** A draft that returns to pending at the same revision needs the whole review again. */
  private onDraftStatusChanged(d: BotDraftView): void {
    if (d.status === 'created' || d.status === 'updated') {
      this.acceptError.set(null);
    }
    if (d.status !== 'pending-review') return;
    this.resetForReview();
    this.refreshNameCheck(d);
  }

  private refreshNameCheck(d: BotDraftView): void {
    const name = this.editing()
      ? this.editBuffer().name
      : this.workingDefinition().name;
    if (name === d.proposed.name) this.applyStoredNameCheck(d);
    else this.triggerNameCheck(name, true);
  }

  private resetForReview(): void {
    this.workingCheck.set(null);
    this.resetReview();
    this.acceptError.set(null);
    this.desktopControlBlocked.set(false);
    this.revisionConflict.set(false);
    this.actionFeedback.set(null);
  }

  private applyStoredNameCheck(d: BotDraftView): void {
    // A check that still runs belongs to a name that is no longer shown.
    this.clearNameTimer();
    this.nameCheckSequence++;
    this.nameCheckState.set(
      d.status === 'pending-review' &&
        h.hasDuplicateNameDiagnostic(d.diagnostics)
        ? 'conflict'
        : 'ok',
    );
  }

  private onDraftRevisionLoaded(d: BotDraftView, isInitial: boolean): void {
    this.resetForReview();
    if (
      !isInitial &&
      (this.hasUserEdits() || this.editing()) &&
      d.status === 'pending-review'
    ) {
      this.agentChangedWhileEdited.set(true);
      this.refreshNameCheck(d);
      return;
    }
    this.agentChangedWhileEdited.set(false);
    this.showingAgentChanges.set(false);
    this.hasUserEdits.set(false);
    this.workingDefinition.set(h.buildSafeInitialDefinition(d));
    if (!isInitial && d.status === 'pending-review') {
      this.actionFeedback.set(
        'This draft has a new version. Read it again before you decide.',
      );
    }
    this.applyStoredNameCheck(d);
  }

  protected async fetchDraft(id: string): Promise<void> {
    this.loadError.set(null);
    const result = await this.client.get(id);
    if (!result.isSuccess() && this.draftId() === id) {
      this.loadError.set(result.error ?? 'Could not load bot draft.');
    }
  }

  /** Asks the host to run its draft checks again. */
  protected async recheckDraft(): Promise<void> {
    const d = this.draft();
    if (!d || this.submitting()) return;
    const pressed = document.activeElement;
    this.submitting.set(true);
    this.acceptError.set(null);
    await this.checkWorkingDraft(d);
    this.submitting.set(false);
    this.restoreFocus(pressed);
  }

  private isCurrentDraft(d: BotDraftView): boolean {
    const current = this.draft();
    return (
      current?.draftId === d.draftId &&
      current.draftRevision === d.draftRevision &&
      current.status === d.status
    );
  }

  private async checkWorkingDraft(d: BotDraftView): Promise<void> {
    const { scope, skills, runtime, toolRequirements } =
      this.workingDefinition();
    const selection = { scope, skills, runtime, toolRequirements };
    const local =
      scope !== d.proposed.scope ||
      JSON.stringify(skills) !== JSON.stringify(d.proposed.skills) ||
      JSON.stringify(runtime) !== JSON.stringify(d.proposed.runtime) ||
      JSON.stringify(toolRequirements) !==
        JSON.stringify(d.proposed.toolRequirements);
    const result = await this.client.get(
      d.draftId,
      local ? selection : undefined,
    );
    if (!this.isCurrentDraft(d)) return;
    if (!result.isSuccess()) {
      // Keep Check again available even if the follow-up request itself failed.
      this.workingCheck.set({
        runtime,
        diagnostics: [
          ...this.diagnostics().filter(
            (item) => item.code !== 'CATALOG_UNAVAILABLE',
          ),
          {
            code: 'CATALOG_UNAVAILABLE',
            severity: 'error',
            message: 'Bot catalog is unavailable.',
          },
        ],
      });
      this.errorTitle.set('Check failed.');
      this.acceptError.set(result.error ?? 'Could not check the draft.');
      return;
    }
    const checked = result.data.draft;
    if (!this.isCurrentDraft(checked)) {
      await this.fetchDraft(d.draftId);
      return;
    }
    this.workingCheck.set(
      local ? { diagnostics: checked.diagnostics, runtime } : null,
    );
    if (local) this.refreshNameCheck(checked);
  }

  protected inputValue(event: Event): string {
    const t = event.target as
      HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement | null;
    return t?.value ?? '';
  }

  protected inputChecked(event: Event): boolean {
    return (event.target as HTMLInputElement | null)?.checked ?? false;
  }

  protected retryLoad(): void {
    const id = this.draftId();
    if (id) void this.fetchDraft(id);
  }

  protected toggleInstructions(): void {
    const next = !this.instructionsExpanded();
    this.instructionsExpanded.set(next);
    if (next) this.instructionsShownOnce.set(true);
  }

  protected toggleDetails(): void {
    const next = !this.detailsOpen();
    this.detailsOpen.set(next);
    if (next) this.detailsShownOnce.set(true);
  }

  protected onMemoryChange(value: string): void {
    const memory: BotDraftMemory =
      value === 'workspace' ? 'workspace' : 'private';
    this.workingDefinition.update((def) => ({ ...def, memory }));
    this.hasUserEdits.set(true);
    if (memory !== 'workspace') this.confirmWorkspaceMemory.set(false);
  }

  protected onApprovalChange(value: string): void {
    const approvalMode: BotDraftApprovalMode =
      value === 'auto' ? 'auto' : value === 'deny' ? 'deny' : 'ask';
    this.workingDefinition.update((def) => ({ ...def, approvalMode }));
    this.hasUserEdits.set(true);
    if (approvalMode !== 'auto') this.confirmAutoApproval.set(false);
  }

  protected onScopeChange(value: string): void {
    if (this.operation() === 'update') return;
    const scope: BotDraftScopeKind = value === 'user' ? 'user' : 'workspace';
    if (scope === 'workspace' && this.workspaceUnavailable()) return;
    this.workingDefinition.update((def) => ({ ...def, scope }));
    this.hasUserEdits.set(true);
    if (scope !== 'user') this.confirmUserScope.set(false);
  }

  protected onNameInput(value: string): void {
    this.workingDefinition.update((def) => ({ ...def, name: value }));
    this.hasUserEdits.set(true);
    this.triggerNameCheck(value, false);
  }

  protected applySuggestedName(): void {
    const suggested = this.suggestedAlternateName();
    this.workingDefinition.update((def) => ({ ...def, name: suggested }));
    this.hasUserEdits.set(true);
    this.triggerNameCheck(suggested, true);
  }

  protected useDefaultModel(): void {
    this.workingDefinition.update((def) => ({
      ...def,
      runtime: { kind: 'default' },
    }));
    this.hasUserEdits.set(true);
  }

  protected openSkills(): void {
    this.appState.openMarketplace({ page: 'skills' });
  }

  protected removeSkill(skillId: string): void {
    const pressed = document.activeElement;
    this.workingDefinition.update((def) => ({
      ...def,
      skills: def.skills.filter((s) => s !== skillId),
    }));
    this.hasUserEdits.set(true);
    this.restoreFocus(pressed);
    this.actionFeedback.set(`Removed ${h.reveal(skillId)} from this bot.`);
  }

  protected revertToolWidening(): void {
    const pressed = document.activeElement;
    this.restoreFocus(pressed);
    const saved = this.draft()?.target?.current.toolRequirements;
    if (!saved) {
      this.workingDefinition.update((def) => ({
        ...def,
        toolRequirements: {
          ...def.toolRequirements,
          allow: def.toolRequirements.allow.filter(
            (tool) => !requiresBotDraftToolConfirmation(tool),
          ),
        },
      }));
      this.confirmToolWidening.set(false);
      this.hasUserEdits.set(true);
      return;
    }
    this.workingDefinition.update((def) => ({
      ...def,
      toolRequirements: { allow: [...saved.allow], deny: [...saved.deny] },
    }));
    this.confirmToolWidening.set(false);
    this.hasUserEdits.set(true);
  }

  // Edit mode
  protected startEdit(): void {
    const current = this.workingDefinition();
    this.editBuffer.set(h.cloneDraftInput(current));
    this.editAllowToolsText.set(current.toolRequirements.allow.join('\n'));
    this.editDenyToolsText.set(current.toolRequirements.deny.join('\n'));
    this.editing.set(true);
  }

  protected cancelEdit(): void {
    this.editing.set(false);
    this.triggerNameCheck(this.workingDefinition().name, true);
  }

  protected updateEditField<K extends keyof BotDraftInput>(
    key: K,
    value: BotDraftInput[K],
  ): void {
    this.editBuffer.update((buf) => ({ ...buf, [key]: value }));
    if (key === 'name' && typeof value === 'string') {
      this.triggerNameCheck(value, false);
    }
  }

  protected saveEdit(): void {
    if (this.editError()) return;
    const previous = this.workingDefinition();
    const nextDef = h.buildEditedDefinition(
      previous,
      this.editBuffer(),
      this.editAllowToolsText(),
      this.editDenyToolsText(),
    );
    this.workingDefinition.set(nextDef);
    if (
      JSON.stringify(previous.toolRequirements) !==
      JSON.stringify(nextDef.toolRequirements)
    )
      this.confirmToolWidening.set(false);
    this.hasUserEdits.set(true);
    this.editing.set(false);
    if (nextDef.memory !== 'workspace') this.confirmWorkspaceMemory.set(false);
    if (nextDef.approvalMode !== 'auto') this.confirmAutoApproval.set(false);
    if (nextDef.scope !== 'user') this.confirmUserScope.set(false);
    if (
      nextDef.name !== previous.name ||
      this.nameCheckState() === 'checking' ||
      this.nameCheckState() === 'empty'
    ) {
      this.triggerNameCheck(nextDef.name, true);
    }
  }

  protected keepMyEdits(): void {
    this.agentChangedWhileEdited.set(false);
    this.showingAgentChanges.set(false);
    void this.recheckDraft();
  }

  protected toggleShowAgentChanges(): void {
    this.showingAgentChanges.update((v) => !v);
  }

  protected adoptAgentRevision(): void {
    const d = this.draft();
    if (!d) return;
    this.workingCheck.set(null);
    this.agentChangedWhileEdited.set(false);
    this.showingAgentChanges.set(false);
    this.hasUserEdits.set(false);
    this.editing.set(false);
    this.workingDefinition.set(h.buildSafeInitialDefinition(d));
    this.resetReview();
    this.triggerNameCheck(d.proposed.name, true);
  }

  /** Accepts the draft. Runs only from a click on one of the buttons. */
  protected async acceptDraft(turnOn: boolean): Promise<void> {
    const d = this.draft();
    if (!d || this.primaryDisabled()) return;
    this.turningOn.set(turnOn);
    const pressed = document.activeElement;
    await this.submitAccept(d, turnOn);
    this.restoreFocus(pressed);
  }

  protected async rejectDraft(): Promise<void> {
    const d = this.draft();
    if (!d || this.submitting()) return;
    const pressed = document.activeElement;
    this.submitting.set(true);
    this.acceptError.set(null);
    const result = await this.client.reject(d.draftId, d.draftRevision);
    if (
      !result.isSuccess() &&
      ['DRAFT_CHANGED', 'DRAFT_EXPIRED', 'DRAFT_NOT_PENDING'].includes(
        result.errorCode ?? '',
      )
    )
      await this.client.get(d.draftId);
    this.submitting.set(false);
    if (!result.isSuccess() && this.isCurrentDraft(d)) {
      this.errorTitle.set('Reject failed.');
      this.acceptError.set(result.error ?? 'Could not reject draft.');
    }
    this.restoreFocus(pressed);
  }

  protected async renewDraft(): Promise<void> {
    const id = this.draftId();
    if (!id || this.submitting()) return;
    const pressed = document.activeElement;
    this.submitting.set(true);
    this.acceptError.set(null);
    const result = await this.client.renew(id);
    if (
      !result.isSuccess() &&
      [
        'DRAFT_LIMIT',
        'DRAFT_EXPIRED',
        'NOT_FOUND',
        'DRAFT_NOT_PENDING',
      ].includes(result.errorCode ?? '')
    )
      await this.client.get(id);
    this.submitting.set(false);
    if (
      !result.isSuccess() &&
      this.draftId() === id &&
      this.draft()?.status === 'expired' &&
      !this.draft()?.cannotRenew
    ) {
      this.acceptError.set(result.error ?? 'Could not renew draft.');
    }
    this.restoreFocus(pressed);
  }

  protected navigateToNewerDraft(): void {
    const newerId = this.draft()?.supersededBy;
    if (!newerId) return;
    const title = Array.from(
      document.querySelectorAll<HTMLElement>('[data-bot-draft-id]'),
    )
      .find((card) => card.dataset['botDraftId'] === newerId)
      ?.querySelector<HTMLElement>('.bd-title');
    title?.focus({ preventScroll: true });
    // A card in a collapsed part of the chat cannot take focus.
    if (!title || document.activeElement !== title) {
      this.newerDraftMissing.set(true);
      return;
    }
    this.newerDraftMissing.set(false);
    const reduceMotion =
      window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? true;
    title.scrollIntoView?.({
      behavior: reduceMotion ? 'auto' : 'smooth',
      block: 'center',
    });
  }

  /**
   * An action disables or removes its own button, which drops focus to the
   * page body. Focus goes back to the button, else to `replacement` (the part
   * that took its place), else to the card title. Focus that the user moved stays where it is.
   * The chat scrolls only when the user still saw the button and the title
   * replaced it: an error next to a disabled button must stay in view.
   */
  private restoreFocus(pressed: Element | null, replacement?: string): void {
    if (this.destroyRef.destroyed) return;
    const seen = pressed?.isConnected
      ? pressed
      : this.host.nativeElement.querySelector('[data-bot-draft-id]');
    const box = seen?.getBoundingClientRect();
    const inView = !!box && box.bottom > 0 && box.top < window.innerHeight;
    afterNextRender(
      () => {
        const active = document.activeElement;
        if (active && active !== document.body) return;
        const host = this.host.nativeElement;
        const title = host.querySelector('.bd-title');
        const part = replacement ? host.querySelector(replacement) : null;
        for (const next of [pressed, part, title]) {
          if (!(next instanceof HTMLElement) || !next.isConnected) continue;
          if (next === document.body) continue;
          next.focus({ preventScroll: true });
          if (document.activeElement !== next) continue;
          if (inView && !pressed?.isConnected)
            next.scrollIntoView?.({ block: 'nearest' });
          return;
        }
      },
      { injector: this.injector },
    );
  }

  protected onOpenInBots(): void {
    const botId = this.draft()?.result?.botId;
    if (!botId) return;
    this.openInBots.emit({ botId });
  }

  protected onTalkToBot(): void {
    const botId = this.draft()?.result?.botId;
    if (botId) this.talkToBot.emit({ botId });
  }

  /** Turns the created bot on, then hands over to its conversation. */
  protected async onTurnOnAndTalk(): Promise<void> {
    const d = this.draft();
    if (!d?.result || this.submitting()) return;
    const pressed = document.activeElement;
    this.submitting.set(true);
    this.acceptError.set(null);
    this.desktopControlBlocked.set(false);
    const result = await this.client.enable(d.draftId);
    // The bot was edited or deleted elsewhere: load its new state, because
    // this action can no longer succeed.
    if (
      result.errorCode === 'REVISION_CONFLICT' ||
      result.errorCode === 'NOT_FOUND'
    ) {
      try {
        await this.client.get(d.draftId);
      } catch {
        // degradation-audit: reported - the refusal is shown below.
      }
    }
    this.submitting.set(false);
    if (this.destroyRef.destroyed || this.draftId() !== d.draftId) return;
    if (result.isSuccess()) {
      this.talkToBot.emit({ botId: result.data.botId });
      return;
    }
    if (result.errorCode === 'DESKTOP_CONTROL_ACTIVE') {
      this.desktopControlBlocked.set(true);
    } else {
      const now = this.draft()?.result;
      // A reloaded card already says that the bot was changed or deleted.
      if (!now?.changedSinceAccept && !now?.removed)
        this.acceptError.set(result.error ?? 'Ptah could not turn on the bot.');
    }
    this.restoreFocus(pressed);
  }

  private async submitAccept(d: BotDraftView, turnOn: boolean): Promise<void> {
    this.submitting.set(true);
    this.acceptError.set(null);
    this.desktopControlBlocked.set(false);
    this.revisionConflict.set(false);
    const needs = this.confirmNeeds();
    const params = h.buildDraftAcceptParams({
      draft: d,
      definition: this.workingDefinition(),
      enableAfterCreate: turnOn,
      confirmations: {
        ...(needs.memory && this.confirmWorkspaceMemory()
          ? { workspaceMemory: true as const }
          : {}),
        ...(needs.approval && this.confirmAutoApproval()
          ? { autoApproval: true as const }
          : {}),
        ...(needs.scope && this.confirmUserScope()
          ? { userScope: true as const }
          : {}),
        ...(this.toolWidening().widened && this.confirmToolWidening()
          ? { toolWidening: true as const }
          : {}),
      },
    });
    const name = params.definition.name;
    const stillCurrent = () =>
      this.isCurrentDraft(d) && this.workingDefinition().name === name;
    const result = await this.client.accept(params);
    if (!stillCurrent()) {
      this.submitting.set(false);
      return;
    }
    if (h.isRpcTimeout(result.error)) {
      this.errorTitle.set('Save not confirmed.');
      this.acceptError.set(
        'Ptah did not answer in time. The bot may still be saving. This card updates when the save ends.',
      );
      await this.client.get(d.draftId);
      // A save that ends well replaces this text through the push. If the
      // draft still reads as pending, the host has not confirmed the save.
      if (stillCurrent()) {
        this.acceptError.set(
          'Ptah has not confirmed the save. Check the Bots page for this bot before you try again.',
        );
      }
      this.submitting.set(false);
      return;
    }
    this.submitting.set(false);
    if (result.isSuccess()) return;
    const code = result.errorCode;
    if (code === 'DESKTOP_CONTROL_ACTIVE') {
      this.desktopControlBlocked.set(true);
      return;
    }
    if (code === 'REVISION_CONFLICT') {
      await this.client.get(d.draftId);
      if (!stillCurrent()) return;
      this.resetReview();
      this.revisionConflict.set(true);
      return;
    }
    if (code === 'DUPLICATE_NAME') {
      this.clearNameTimer();
      this.nameCheckSequence++;
      this.nameCheckState.set('conflict');
      return;
    }
    if (
      code === 'SKILL_UNRESOLVED' ||
      code === 'CATALOG_UNAVAILABLE' ||
      (code === 'INVALID_PARAMS' &&
        result.error?.toLowerCase().includes('runtime'))
    ) {
      await this.recheckDraft();
      if (
        !stillCurrent() ||
        this.acceptError() ||
        this.canRecheck() ||
        this.missingSkillIds().length ||
        this.showModelBlocker()
      )
        return;
    }
    if (
      code === 'DRAFT_CHANGED' ||
      code === 'DRAFT_EXPIRED' ||
      code === 'DRAFT_NOT_PENDING'
    ) {
      await this.client.get(d.draftId);
      if (!stillCurrent()) return;
    }
    this.errorTitle.set(
      d.operation === 'update' ? 'Save failed.' : 'Create failed.',
    );
    this.acceptError.set(
      result.error ?? 'Ptah could not save the bot. Retry the request.',
    );
  }

  private triggerNameCheck(rawName: string, immediate: boolean): void {
    this.clearNameTimer();
    const trimmed = rawName.trim();
    if (!trimmed) {
      this.nameCheckSequence++;
      this.nameCheckState.set('empty');
      return;
    }
    const draft = this.draft();
    if (!draft) return;
    this.nameCheckState.set('checking');
    const seq = ++this.nameCheckSequence;
    if (immediate) {
      void this.executeNameCheck(draft, trimmed, seq);
      return;
    }
    this.nameDebounceTimer = setTimeout(() => {
      this.nameDebounceTimer = null;
      void this.executeNameCheck(draft, trimmed, seq);
    }, NAME_CHECK_DEBOUNCE_MS);
  }

  private async executeNameCheck(
    draft: BotDraftView,
    name: string,
    seq: number,
  ): Promise<void> {
    const result = await this.client.checkName(draft.draftId, name);
    const currentName = this.editing()
      ? this.editBuffer().name
      : this.workingDefinition().name;
    if (
      seq !== this.nameCheckSequence ||
      !this.isCurrentDraft(draft) ||
      currentName.trim() !== name
    )
      return;
    if (!result.isSuccess()) {
      this.nameCheckState.set('error');
      return;
    }
    if (result.data.available) {
      this.nameCheckState.set('ok');
    } else {
      this.nameCheckState.set('conflict');
    }
  }

  private clearNameTimer(): void {
    if (this.nameDebounceTimer !== null) {
      clearTimeout(this.nameDebounceTimer);
      this.nameDebounceTimer = null;
    }
  }

  /** A changed draft or saved bot needs the whole review again. */
  private resetReview(): void {
    this.resetConfirmations();
    this.instructionsShownOnce.set(false);
    this.instructionsExpanded.set(false);
    this.detailsShownOnce.set(false);
    this.detailsOpen.set(false);
  }

  private resetConfirmations(): void {
    this.confirmWorkspaceMemory.set(false);
    this.confirmAutoApproval.set(false);
    this.confirmUserScope.set(false);
    this.confirmToolWidening.set(false);
  }
}
