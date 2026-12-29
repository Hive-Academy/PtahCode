import { Injectable, computed, inject, signal } from '@angular/core';
import {
  ClaudeRpcService,
  LoggingService,
  VSCodeService,
} from '@ptah-extension/core';
import {
  EMPTY_REVIEW_LANE_SETTINGS,
  OperatorSettingsSchema,
  REVIEW_LANE_ERROR_MESSAGES,
  ReviewLaneErrorCode,
  ReviewLaneRoleSchema,
  ReviewLaneSettingsSchema,
  ReviewRpcSchemas,
  ReviewStateSchema,
  duplicatePoolEntryIndex,
  type OperatorSettings,
  type ReviewLaneEntry,
  type ReviewLaneListing,
  type ReviewLaneListState,
  type ReviewLaneSettings,
  type RepositorySettings,
  type RepoIdentity,
  type ReviewFinding,
  type ReviewRun,
} from '@ptah-extension/review-contracts';
import { z } from 'zod';
import type { RpcMethodParams, RpcUserErrorCode } from '@ptah-extension/shared';

export type ReviewListState =
  'loading' | 'ready' | 'offline' | 'error' | 'no-lanes';
export type ReviewStateFilter = 'all' | z.infer<typeof ReviewStateSchema>;
/** Allows several 15-second GitHub GET attempts plus per-pull base-config reads. */
const REVIEW_REFRESH_TIMEOUT_MS = 120_000;
/** Lane listing reads every lane's live model catalog (host bound 10 s), so it gets more than the default. */
const REVIEW_LIST_LANES_TIMEOUT_MS = 20_000;
/**
 * The other review calls answer from local state. Main and the renderer can each stall for several
 * seconds while the app starts, so a 5-second cap timed out calls the host had already answered.
 */
const REVIEW_RPC_TIMEOUT_MS = 15_000;
const LANES_DUPLICATE_MESSAGE =
  'Review lanes were not saved: the pool has a duplicate entry. Remove it and save again.';
const LANE_ERROR_CODES: readonly string[] = Object.values(ReviewLaneErrorCode);

/** A lane-save failure the host reported by its `errorCode`; the message comes from the contract table. */
class ReviewLaneSaveError extends Error {
  constructor(readonly code: ReviewLaneErrorCode) {
    super(REVIEW_LANE_ERROR_MESSAGES[code]);
  }
}

function laneErrorCode(
  code: RpcUserErrorCode | undefined,
): ReviewLaneErrorCode | null {
  return code !== undefined && LANE_ERROR_CODES.includes(code)
    ? (code as ReviewLaneErrorCode)
    : null;
}
const botIdentitySchema = z
  .object({
    login: z.string(),
    scopes: z.array(z.string()),
    connectedAt: z.string(),
    verifiedAt: z.string().nullable(),
    tokenStorage: z.enum(['encrypted', 'plaintext']),
  })
  .nullable();
export type ReviewBotIdentity = z.infer<typeof botIdentitySchema>;
const defaultSettings: OperatorSettings = {
  repositories: [],
  maintainerLogins: [],
  pollMinutes: 10,
  globalPublicationPaused: false,
  laneCapPerPr: 6,
  confidenceFloor: 0.8,
  maxNewInline: 10,
  fallbackFamilies: [],
};

@Injectable({ providedIn: 'root' })
export class ReviewRunsStore {
  private readonly rpc = inject(ClaudeRpcService);
  private readonly logger = inject(LoggingService);
  private readonly vscode = inject(VSCodeService);
  /**
   * Review settings, the publication pause and the bot token are host-only.
   * A remote browser reads runs and findings and answers findings, nothing more.
   */
  readonly canEditSettings = computed(() =>
    this.vscode.isAvailableRemotely('review:updateSettings'),
  );
  /** Monotonic findings-request generation; replies from superseded loads are ignored. */
  private findingsGeneration = 0;
  /** Monotonic lane-listing generation; replies from superseded loads are ignored. */
  private laneListGeneration = 0;
  readonly runs = signal<ReviewRun[]>([]);
  /** Cursor of the next run page; null when the backend has no more runs. */
  readonly nextCursor = signal<string | null>(null);
  readonly loadingMore = signal(false);
  readonly loadMoreError = signal(false);
  readonly poll = signal<{
    status: 'succeeded' | 'failed' | null;
    error: string | null;
    lastSuccessAt: string | null;
    lastErrorAt: string | null;
  } | null>(null);
  readonly repositories = signal<RepositorySettings[]>([]);
  readonly state = signal<ReviewListState>('loading');
  readonly repoFilter = signal<string>('all');
  readonly stateFilter = signal<ReviewStateFilter>('all');
  /** Local search over PR number and repository ("owner/name"), applied with the filters. */
  readonly searchQuery = signal('');
  readonly lastRefreshedAt = signal<Date | null>(null);
  readonly selectedAttemptId = signal<string | null>(null);
  /** The registered workspace folder of the reviewed repository of the loaded findings; null when it is not open. */
  readonly repositoryRoot = signal<string | null>(null);
  readonly selectedRun = signal<ReviewRun | null>(null);
  readonly detailState = signal<'loading' | 'ready' | 'error'>('ready');
  readonly findings = signal<readonly ReviewFinding[]>([]);
  readonly findingsState = signal<'loading' | 'ready' | 'error'>('ready');
  readonly settings = signal<OperatorSettings | null>(null);
  readonly draftSettings = signal<OperatorSettings>(defaultSettings);
  readonly hasToken = signal(false);
  readonly tokenStorage = signal<'encrypted' | 'plaintext'>('encrypted');
  readonly liveAttested = signal(false);
  readonly attestorLogin = signal('');
  readonly botIdentity = signal<ReviewBotIdentity>(null);
  readonly botIdentityError = signal<string | null>(null);
  readonly credentialState = signal<'idle' | 'saving' | 'error'>('idle');
  readonly rerunState = signal<'idle' | 'running' | 'error'>('idle');
  readonly settingsSaving = signal(false);
  readonly settingsSaveError = signal<string | null>(null);
  readonly settingsState = signal<'loading' | 'ready' | 'error'>('loading');
  /** Lanes the host last returned or stored. */
  readonly settingsLanes = signal<ReviewLaneSettings>(
    EMPTY_REVIEW_LANE_SETTINGS,
  );
  readonly draftLanes = signal<ReviewLaneSettings>(EMPTY_REVIEW_LANE_SETTINGS);
  /** The host could not read its stored lane document; the next save replaces it (M1). */
  readonly lanesCorrupt = signal(false);
  /** Last lane listing read. Kept while a reload runs or fails; the section ignores it on error. */
  readonly laneListing = signal<ReviewLaneListing | null>(null);
  /** Lane listing load state, separate from `settingsState`. */
  readonly laneListState = signal<ReviewLaneListState>('idle');
  /** Lane-specific save error for the lanes section; `settingsSaveError` carries it too. */
  readonly lanesSaveError = signal<string | null>(null);
  readonly pauseSaving = signal(false);
  readonly pauseError = signal(false);
  readonly refreshError = signal(false);
  readonly refreshErrorMessage = signal<string | null>(null);
  readonly isRefreshing = signal(false);
  readonly hasCache = computed(() => this.lastRefreshedAt() !== null);
  readonly filteredRuns = computed(() => {
    const query = this.searchQuery().trim().toLowerCase();
    return this.runs().filter(
      (run) =>
        (this.repoFilter() === 'all' ||
          `${run.repo.owner}/${run.repo.name}` === this.repoFilter()) &&
        (this.stateFilter() === 'all' || run.status === this.stateFilter()) &&
        (query === '' ||
          String(run.prNumber).includes(query) ||
          `${run.repo.owner}/${run.repo.name}`.toLowerCase().includes(query)),
    );
  });
  readonly queuedCount = computed(
    () => this.runs().filter((run) => run.status === 'queued').length,
  );

  async load(): Promise<void> {
    const generation = ++this.listGeneration;
    this.isRefreshing.set(true);
    if (!this.hasCache()) this.state.set('loading');
    try {
      const [repositories, runs] = await Promise.all([
        this.request(
          'review:listRepositories',
          ReviewRpcSchemas['review:listRepositories'].params.parse({}),
          ReviewRpcSchemas['review:listRepositories'].result,
        ),
        this.request(
          'review:listRuns',
          ReviewRpcSchemas['review:listRuns'].params.parse({ limit: 100 }),
          ReviewRpcSchemas['review:listRuns'].result,
        ),
      ]);
      // A newer first-page load owns the list; drop this stale result.
      if (generation !== this.listGeneration) return;
      this.listEpoch++;
      this.repositories.set(repositories);
      this.runs.set(runs.runs);
      this.nextCursor.set(runs.nextCursor);
      this.loadMoreError.set(false);
      this.poll.set(runs.poll);
      this.lastRefreshedAt.set(new Date());
      this.state.set('ready');
    } catch {
      if (generation === this.listGeneration)
        this.state.set(this.hasCache() ? 'offline' : 'error');
    } finally {
      if (generation === this.listGeneration) this.isRefreshing.set(false);
    }
  }

  private listGeneration = 0;
  /** Counts the first pages that replaced the list. `listGeneration` counts the loads that started. */
  private listEpoch = 0;

  /** Appends the next run page through the `review:listRuns` cursor. */
  async loadMore(): Promise<void> {
    const cursor = this.nextCursor();
    if (cursor === null || this.loadingMore()) return;
    const generation = this.listGeneration;
    const epoch = this.listEpoch;
    this.loadingMore.set(true);
    this.loadMoreError.set(false);
    try {
      const result = await this.request(
        'review:listRuns',
        ReviewRpcSchemas['review:listRuns'].params.parse({
          limit: 100,
          cursor,
        }),
        ReviewRpcSchemas['review:listRuns'].result,
      );
      // A refresh replaced the list while this page loaded: the page and its
      // cursor belong to the old list. The epoch finds a refresh that started
      // before this page and replaced the list during it.
      if (generation !== this.listGeneration || epoch !== this.listEpoch)
        return;
      this.runs.update((current) => {
        const known = new Set(current.map((run) => run.attemptId));
        const fresh = result.runs.filter((run) => {
          if (known.has(run.attemptId)) return false;
          known.add(run.attemptId);
          return true;
        });
        return [...current, ...fresh];
      });
      this.nextCursor.set(result.nextCursor);
    } catch {
      // The current list stays usable; the next press of the button retries.
      if (generation === this.listGeneration && epoch === this.listEpoch)
        this.loadMoreError.set(true);
    } finally {
      this.loadingMore.set(false);
    }
  }

  async refresh(): Promise<void> {
    if (this.isRefreshing()) return;
    this.isRefreshing.set(true);
    this.refreshError.set(false);
    this.refreshErrorMessage.set(null);
    let selectedRepo: RepositorySettings | null = null;
    try {
      const repositories = await this.request(
        'review:listRepositories',
        ReviewRpcSchemas['review:listRepositories'].params.parse({}),
        ReviewRpcSchemas['review:listRepositories'].result,
      );
      this.repositories.set(repositories);
      const enabled = repositories.filter((entry) => entry.enabled);
      const repos =
        this.repoFilter() === 'all'
          ? enabled
          : enabled.filter(
              (entry) => `${entry.owner}/${entry.name}` === this.repoFilter(),
            );
      selectedRepo = repos.length === 1 ? repos[0] : null;
      if (repos.length === 0) {
        await this.load();
        return;
      }
      const previousPoll = await Promise.all(
        repos.map((repo) => this.repositoryPoll(repo)),
      );
      for (const repo of repos) {
        const result = await this.request(
          'review:refresh',
          ReviewRpcSchemas['review:refresh'].params.parse({
            repo: { owner: repo.owner, name: repo.name },
          }),
          ReviewRpcSchemas['review:refresh'].result,
        );
        if (!result.ok) throw new Error('Review poll failed');
      }
      await this.load();
      this.isRefreshing.set(true);
      const deadline = Date.now() + REVIEW_REFRESH_TIMEOUT_MS;
      let refreshedPoll = await Promise.all(
        repos.map((repo) => this.repositoryPoll(repo)),
      );
      while (
        this.state() === 'ready' &&
        Date.now() < deadline &&
        refreshedPoll.some(
          (poll, index) =>
            poll.lastSuccessAt === previousPoll[index].lastSuccessAt &&
            poll.lastErrorAt === previousPoll[index].lastErrorAt,
        )
      ) {
        await new Promise<void>((resolve) => setTimeout(resolve, 1_000));
        await this.load();
        this.isRefreshing.set(true);
        refreshedPoll = await Promise.all(
          repos.map((repo) => this.repositoryPoll(repo)),
        );
      }
      const failedIndex = refreshedPoll.findIndex(
        (poll, index) =>
          poll.status === 'failed' &&
          poll.lastErrorAt !== previousPoll[index].lastErrorAt,
      );
      if (failedIndex >= 0) {
        this.refreshError.set(true);
        const failedRepo = repos[failedIndex];
        if (
          refreshedPoll[failedIndex].error?.startsWith('No local checkout of ')
        )
          this.refreshErrorMessage.set(
            `No local checkout of ${failedRepo.owner}/${failedRepo.name} is open in Ptah. Add its folder as a workspace.`,
          );
      }
    } catch (error: unknown) {
      // The host may finish after the RPC timeout. Reload its latest poll state.
      this.refreshError.set(true);
      if (
        error instanceof Error &&
        error.message === 'REVIEW_CHECKOUT_MISSING' &&
        selectedRepo
      )
        this.refreshErrorMessage.set(
          `No local checkout of ${selectedRepo.owner}/${selectedRepo.name} is open in Ptah. Add its folder as a workspace.`,
        );
      await this.load();
    } finally {
      this.isRefreshing.set(false);
    }
  }

  private async repositoryPoll(
    repo: RepoIdentity,
  ): Promise<
    NonNullable<
      z.output<(typeof ReviewRpcSchemas)['review:listRuns']['result']>['poll']
    >
  > {
    const result = await this.request(
      'review:listRuns',
      ReviewRpcSchemas['review:listRuns'].params.parse({
        repo: { owner: repo.owner, name: repo.name },
        limit: 1,
      }),
      ReviewRpcSchemas['review:listRuns'].result,
    );
    return result.poll;
  }

  setRepoFilter(repo: string): void {
    this.repoFilter.set(repo);
  }
  setStateFilter(state: ReviewStateFilter): void {
    this.stateFilter.set(state);
  }
  setSearch(query: string): void {
    this.searchQuery.set(query);
  }
  clearFilters(): void {
    this.repoFilter.set('all');
    this.stateFilter.set('all');
    this.searchQuery.set('');
  }
  selectRun(attemptId: string): void {
    this.selectedAttemptId.set(attemptId);
    this.selectedRun.set(
      this.runs().find((run) => run.attemptId === attemptId) ?? null,
    );
    void this.loadRun(attemptId);
  }
  closeRun(): void {
    this.findingsGeneration++;
    this.selectedAttemptId.set(null);
    this.selectedRun.set(null);
    this.findings.set([]);
    this.findingsState.set('ready');
  }
  async loadRun(attemptId: string): Promise<void> {
    this.detailState.set('loading');
    void this.loadFindings(attemptId);
    try {
      const run = await this.request(
        'review:getRun',
        ReviewRpcSchemas['review:getRun'].params.parse({ attemptId }),
        ReviewRpcSchemas['review:getRun'].result,
      );
      if (this.selectedAttemptId() !== attemptId) return;
      if (run === null) {
        this.detailState.set('error');
        return;
      }
      this.selectedRun.set(run);
      this.detailState.set('ready');
    } catch {
      if (this.selectedAttemptId() === attemptId) this.detailState.set('error');
    }
  }
  /** Loads the findings of the selected run; late replies for another or superseded load are ignored. */
  private async loadFindings(attemptId: string): Promise<void> {
    const generation = ++this.findingsGeneration;
    this.findings.set([]);
    this.repositoryRoot.set(null);
    this.findingsState.set('loading');
    try {
      const result = await this.request(
        'review:listFindings',
        ReviewRpcSchemas['review:listFindings'].params.parse({ attemptId }),
        ReviewRpcSchemas['review:listFindings'].result,
      );
      if (
        this.findingsGeneration !== generation ||
        this.selectedAttemptId() !== attemptId
      )
        return;
      this.findings.set(result.findings);
      this.repositoryRoot.set(result.repositoryRoot ?? null);
      this.findingsState.set('ready');
    } catch {
      if (
        this.findingsGeneration === generation &&
        this.selectedAttemptId() === attemptId
      ) {
        this.findings.set([]);
        this.findingsState.set('error');
      }
    }
  }
  /** Reloads the findings of the selected run; does nothing when no run is selected. */
  reloadFindings(): void {
    const attemptId = this.selectedAttemptId();
    if (attemptId === null) return;
    void this.loadFindings(attemptId);
  }
  async loadSettings(): Promise<void> {
    this.settingsState.set('loading');
    try {
      const response = await this.request(
        'review:getSettings',
        ReviewRpcSchemas['review:getSettings'].params.parse({}),
        ReviewRpcSchemas['review:getSettings'].result,
      );
      this.applyHostSettings(response);
      const lanes = response.lanes ?? EMPTY_REVIEW_LANE_SETTINGS;
      this.draftLanes.set(lanes);
      this.lanesSaveError.set(null);
      this.settingsState.set('ready');
      if (this.canEditSettings()) await this.loadBotIdentity();
    } catch {
      this.settingsState.set('error');
    }
  }
  /**
   * After a lanes-only save failure the host has stored the operator settings: re-read them so
   * `settings`, `draftSettings` and `repositories` match the host. The lane draft and its error stay.
   */
  private async refreshSavedSettings(): Promise<void> {
    try {
      const response = await this.request(
        'review:getSettings',
        ReviewRpcSchemas['review:getSettings'].params.parse({}),
        ReviewRpcSchemas['review:getSettings'].result,
      );
      this.applyHostSettings(response);
      if (response.settings)
        this.repositories.set(response.settings.repositories);
    } catch (error: unknown) {
      // degradation-audit: reported — lanesSaveError already tells the operator to save again.
      this.logger.warn(
        'ReviewRunsStore',
        'Settings refresh after a lane save failure failed',
        error,
      );
    }
  }
  private applyHostSettings(
    response: z.output<
      (typeof ReviewRpcSchemas)['review:getSettings']['result']
    >,
  ): void {
    this.settings.set(response.settings);
    this.draftSettings.set(response.settings ?? defaultSettings);
    this.settingsLanes.set(response.lanes ?? EMPTY_REVIEW_LANE_SETTINGS);
    this.lanesCorrupt.set(response.lanesCorrupt === true);
    this.hasToken.set(response.hasToken);
    this.tokenStorage.set(response.tokenStorage);
  }
  /** Reads the lane listing for the lanes section; Retry calls it again. */
  async loadLanes(): Promise<void> {
    const generation = ++this.laneListGeneration;
    this.laneListState.set('loading');
    try {
      const listing = await this.request(
        'review:listLanes',
        ReviewRpcSchemas['review:listLanes'].params.parse({}),
        ReviewRpcSchemas['review:listLanes'].result,
      );
      if (generation !== this.laneListGeneration) return;
      this.laneListing.set(listing);
      this.laneListState.set('ready');
    } catch {
      // degradation-audit: reported — laneListState 'error' shows the failure and offers Retry.
      if (generation === this.laneListGeneration)
        this.laneListState.set('error');
    }
  }
  updateDraftLanes(next: ReviewLaneSettings): void {
    this.draftLanes.set(next);
    this.lanesSaveError.set(null);
  }
  async loadBotIdentity(): Promise<void> {
    if (!this.canEditSettings()) return;
    this.botIdentityError.set(null);
    try {
      this.botIdentity.set(
        await this.request('review:getBotIdentity', {}, botIdentitySchema),
      );
    } catch (error: unknown) {
      this.botIdentity.set(null);
      this.botIdentityError.set(
        `Could not verify the bot token: ${this.safeIdentityError(error)}`,
      );
    }
  }
  private safeIdentityError(error: unknown): string {
    if (
      error instanceof Error &&
      /rejected|unreachable|could not be reached|unauthorized|forbidden|network|timed out|timeout/i.test(
        error.message,
      )
    ) {
      if (/rejected|unauthorized|forbidden/i.test(error.message))
        return 'GitHub rejected the token.';
      if (/timed out|timeout/i.test(error.message))
        return 'GitHub verification timed out. Try again.';
      return 'GitHub could not be reached. Try again.';
    }
    return 'Verification failed. Try again.';
  }
  async setBotToken(token: string): Promise<boolean> {
    if (
      !this.canEditSettings() ||
      !token.trim() ||
      this.credentialState() === 'saving'
    )
      return false;
    this.credentialState.set('saving');
    try {
      await this.request(
        'review:setBotToken',
        { token },
        z.object({ ok: z.literal(true) }),
      );
      this.hasToken.set(true);
      this.liveAttested.set(false);
      await this.loadBotIdentity();
      this.credentialState.set('idle');
      return true;
    } catch {
      // degradation-audit: reported — credentialState 'error' shows the failure in the drawer.
      this.credentialState.set('error');
      return false;
    }
  }
  async clearBotToken(): Promise<void> {
    if (!this.canEditSettings()) return;
    this.credentialState.set('saving');
    try {
      await this.request(
        'review:clearBotToken',
        {},
        z.object({ ok: z.literal(true) }),
      );
      this.hasToken.set(false);
      this.botIdentity.set(null);
      this.credentialState.set('idle');
      this.liveAttested.set(false);
    } catch {
      this.credentialState.set('error');
    }
  }
  async rerun(attemptId: string, dryRun: boolean): Promise<void> {
    this.rerunState.set('running');
    try {
      await this.request(
        'review:rerun',
        { attemptId, dryRun },
        z.object({ attemptId: z.string() }),
      );
      await this.load();
      this.rerunState.set('idle');
    } catch {
      this.rerunState.set('error');
    }
  }
  updateDraft(patch: Partial<OperatorSettings>): void {
    this.draftSettings.update((current) => ({ ...current, ...patch }));
  }
  setRepositoryEnabled(owner: string, name: string, enabled: boolean): void {
    this.draftSettings.update((current) => ({
      ...current,
      repositories: current.repositories.map((repo) =>
        repo.owner === owner && repo.name === name
          ? { ...repo, enabled }
          : repo,
      ),
    }));
  }
  async saveSettings(): Promise<void> {
    if (!this.canEditSettings() || this.settingsSaving()) return;
    const parsed = OperatorSettingsSchema.safeParse(this.draftSettings());
    if (!parsed.success) {
      this.settingsSaveError.set(
        'Enter a maintainer login and valid review limits.',
      );
      return;
    }
    if (
      parsed.data.repositories.some((repo) => !repo.dryRun) &&
      (!this.hasToken() || !this.botIdentity())
    ) {
      this.settingsSaveError.set(
        'Connect a bot token to enable live publication.',
      );
      return;
    }
    if (duplicatePoolEntryIndex(this.draftLanes().pool) !== null) {
      this.lanesSaveError.set(LANES_DUPLICATE_MESSAGE);
      this.settingsSaveError.set(LANES_DUPLICATE_MESSAGE);
      return;
    }
    // Parse on the client too, so the lanes kept as saved equal what the host stores (trimmed ids).
    const lanes = ReviewLaneSettingsSchema.safeParse(this.draftLanes());
    if (!lanes.success) {
      const message = REVIEW_LANE_ERROR_MESSAGES[ReviewLaneErrorCode.Invalid];
      this.lanesSaveError.set(message);
      this.settingsSaveError.set(message);
      return;
    }
    // Unchanged lanes are left out, so the host keeps what it stored (Req 1.5). An unreadable stored
    // document is always replaced, so its lanes are sent even when they equal the empty fallback (M1).
    const sentLanes =
      !this.lanesCorrupt() && sameLaneSettings(lanes.data, this.settingsLanes())
        ? undefined
        : lanes.data;
    this.settingsSaving.set(true);
    this.settingsSaveError.set(null);
    this.lanesSaveError.set(null);
    try {
      const saved = await this.request(
        'review:updateSettings',
        ReviewRpcSchemas['review:updateSettings'].params.parse({
          settings: parsed.data,
          lanes: sentLanes,
          attestation:
            this.liveAttested() && this.botIdentity()
              ? {
                  who:
                    this.attestorLogin().trim() ||
                    parsed.data.maintainerLogins[0] ||
                    '',
                  permissions: [
                    'Pull requests: Read and write',
                    'Contents: Read',
                    'Metadata: Read',
                  ],
                }
              : undefined,
        }),
        ReviewRpcSchemas['review:updateSettings'].result,
      );
      this.settings.set(saved);
      this.draftSettings.set(saved);
      this.repositories.set(saved.repositories);
      if (sentLanes) {
        // The update result carries no lanes (A14): the host stored exactly the parsed draft.
        this.settingsLanes.set(sentLanes);
        this.draftLanes.set(sentLanes);
        this.lanesCorrupt.set(false);
      }
      this.liveAttested.set(false);
    } catch (error: unknown) {
      if (error instanceof ReviewLaneSaveError) {
        this.settingsSaveError.set(error.message);
        this.lanesSaveError.set(error.message);
        if (error.code === ReviewLaneErrorCode.NotSaved)
          await this.refreshSavedSettings();
      } else {
        const message = error instanceof Error ? error.message : '';
        this.settingsSaveError.set(
          message.startsWith('Only one repository can publish live') ||
            message.startsWith('Permission attestation required') ||
            message.startsWith('Bot identity') ||
            message.startsWith('Connect a bot token')
            ? message
            : 'Review settings could not be saved.',
        );
      }
    } finally {
      this.settingsSaving.set(false);
    }
  }
  async setPublicationPause(
    paused: boolean,
    confirmed = false,
    repo?: RepoIdentity,
  ): Promise<void> {
    if (!this.canEditSettings()) return;
    if (!paused && !confirmed) return;
    if (!this.settings() || this.pauseSaving()) return;
    this.pauseSaving.set(true);
    this.pauseError.set(false);
    try {
      const result = await this.request(
        'review:setPublicationPause',
        ReviewRpcSchemas['review:setPublicationPause'].params.parse({
          paused,
          repo: repo ? { owner: repo.owner, name: repo.name } : undefined,
        }),
        ReviewRpcSchemas['review:setPublicationPause'].result,
      );
      if (!result.ok) throw new Error('Publication pause update failed');
      this.settings.update((current) =>
        current
          ? repo
            ? {
                ...current,
                repositories: current.repositories.map((entry) =>
                  entry.owner.toLowerCase() === repo.owner.toLowerCase() &&
                  entry.name.toLowerCase() === repo.name.toLowerCase()
                    ? { ...entry, publicationPaused: paused }
                    : entry,
                ),
              }
            : { ...current, globalPublicationPaused: paused }
          : current,
      );
    } catch (error: unknown) {
      this.logger.error(
        'ReviewRunsStore',
        'Publication pause update failed',
        error,
      );
      this.pauseError.set(true);
    } finally {
      this.pauseSaving.set(false);
    }
  }
  /** Integration may report lane availability independently of the list RPC. */
  setNoLanesAvailable(): void {
    this.state.set('no-lanes');
  }

  private async request<
    M extends
      | 'review:listRepositories'
      | 'review:listRuns'
      | 'review:getRun'
      | 'review:listFindings'
      | 'review:getSettings'
      | 'review:listLanes'
      | 'review:updateSettings'
      | 'review:setPublicationPause'
      | 'review:refresh'
      | 'review:getBotIdentity'
      | 'review:setBotToken'
      | 'review:clearBotToken'
      | 'review:rerun',
    T = unknown,
  >(method: M, params: RpcMethodParams<M>, schema: z.ZodType<T>): Promise<T> {
    const response = await this.rpc.call(method, params, {
      timeout:
        method === 'review:refresh'
          ? REVIEW_REFRESH_TIMEOUT_MS
          : method === 'review:listLanes'
            ? REVIEW_LIST_LANES_TIMEOUT_MS
            : REVIEW_RPC_TIMEOUT_MS,
    });
    if (!response.isSuccess()) {
      if (
        method === 'review:refresh' &&
        response.errorCode === 'REVIEW_DISABLED' &&
        typeof response.error === 'string' &&
        response.error.startsWith('No local checkout of ') &&
        response.error.endsWith(
          ' is open in Ptah. Add its folder as a workspace.',
        )
      )
        throw new Error('REVIEW_CHECKOUT_MISSING');
      if (method === 'review:getBotIdentity') {
        const reason =
          response.errorCode === 'REVIEW_DISABLED' &&
          response.error === 'GitHub rejected the bot token or its permissions'
            ? 'GitHub rejected the token.'
            : response.error === 'GitHub bot verification timed out'
              ? 'GitHub verification timed out.'
              : response.error ===
                  'Could not reach GitHub to verify the bot token'
                ? 'GitHub could not be reached.'
                : 'Verification failed.';
        throw new Error(reason);
      }
      if (
        method === 'review:updateSettings' &&
        response.errorCode === 'REVIEW_DISABLED' &&
        typeof response.error === 'string' &&
        /^(Only one repository can publish live at a time|Permission attestation required for this repository|Bot identity verification failed|Connect a bot token before enabling live publication)$/.test(
          response.error,
        )
      )
        throw new Error(response.error);
      const laneCode =
        method === 'review:updateSettings'
          ? laneErrorCode(response.errorCode)
          : null;
      if (laneCode !== null) throw new ReviewLaneSaveError(laneCode);
      throw new Error('Review data is unavailable');
    }
    return schema.parse(response.data);
  }
}

function sameLaneEntry(
  a: ReviewLaneEntry | undefined,
  b: ReviewLaneEntry | undefined,
): boolean {
  return a?.lane === b?.lane && a?.model === b?.model;
}

/** Pool order counts; pins and lane windows compare per role. */
function sameLaneSettings(
  a: ReviewLaneSettings,
  b: ReviewLaneSettings,
): boolean {
  return (
    a.pool.length === b.pool.length &&
    a.pool.every((entry, index) => sameLaneEntry(entry, b.pool[index])) &&
    ReviewLaneRoleSchema.options.every(
      (role) =>
        sameLaneEntry(a.pins[role], b.pins[role]) &&
        a.windows?.[role] === b.windows?.[role],
    )
  );
}
