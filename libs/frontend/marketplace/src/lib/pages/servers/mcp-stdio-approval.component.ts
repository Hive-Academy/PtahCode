import {
  ChangeDetectionStrategy,
  Component,
  computed,
  effect,
  inject,
  signal,
} from '@angular/core';
import { WorkspaceScopeService } from '@ptah-extension/core';
import { PtahBadgeDirective, PtahButtonDirective } from '@ptah-extension/ui';
import type { InstalledServerGroup } from '@ptah-extension/chat-ui';
import type {
  CapabilityScope,
  InstalledMcpServer,
  McpStdioApprovalState,
} from '@ptah-extension/shared';

import { MarketplaceInventoryStore } from '../../data/marketplace-inventory.store';

/** The decisions this prompt offers; `pending` is never a decision. */
export type StdioApprovalDecision = Exclude<McpStdioApprovalState, 'pending'>;

/** The scope word of one recorded command, as the badge shows it. */
export const STDIO_APPROVAL_SCOPE_LABELS: Readonly<
  Record<CapabilityScope, string>
> = {
  workspace: 'This workspace',
  global: 'All workspaces',
};

/** Which kind of request one prompt asks about. */
export type StdioApprovalKind = 'command' | 'request';

/**
 * One recorded command, or one recorded remote request, that waits for a
 * decision or was blocked (#1506, #1569).
 *
 * The two kinds share every field: the detail of the kind that does not apply
 * is empty, so the template shows a group only when it has content and needs
 * no type narrowing.
 *
 * SECURITY: `envNames`, `headerNames` and `variableNames` carry NAMES only.
 * The host empties the environment values and the header values of an
 * installed row that carries a decision record, so the renderer never holds
 * one, and no template binding and no attribute can print one. `url` is the
 * address as recorded: it can hold a `${VAR}` reference, never its value.
 */
export interface StdioApprovalPrompt {
  /** `serverKey` + scope + fingerprint + revision: one decision. */
  readonly id: string;
  readonly kind: StdioApprovalKind;
  /**
   * `serverKey` + scope: the RECORD the decision addresses, across revisions.
   *
   * A refusal is keyed by this, not by {@link StdioApprovalPrompt.id}: the
   * store re-reads the installed slice before it reports a changed command, so
   * the row that shows the message is already the NEW revision, with a new
   * `id`. The key and the scope do not change with a revision.
   */
  readonly targetId: string;
  readonly serverKey: string;
  readonly scope: CapabilityScope;
  /** `pending` asks the question; `denied` shows the blocked state. */
  readonly state: Exclude<McpStdioApprovalState, 'approved'>;
  /**
   * {@link InstalledMcpServer.approvalFingerprint} of the row shown here, as
   * the host computed it. Sent back with the decision.
   */
  readonly fingerprint: string;
  /**
   * {@link McpStdioApproval.requestedAt} of the record shown here. Sent with
   * the decision: the fingerprint cannot see an environment VALUE or a header
   * VALUE, so this is what lets the host refuse a run that changed after this
   * prompt was drawn.
   */
  readonly requestedAt: string;
  /** The question this row asks, already in the words of its kind. */
  readonly question: string;
  /** The label a screen reader reads for the Allow button. */
  readonly allowLabel: string;
  /** The label a screen reader reads for the Block button. */
  readonly blockLabel: string;
  /** The recorded command. Empty for a remote request. */
  readonly command: string;
  readonly args: readonly string[];
  /** `Object.keys` of the recorded environment. Never its values. */
  readonly envNames: readonly string[];
  /** The recorded address. Empty for a command. */
  readonly url: string;
  /** `Object.keys` of the recorded headers. Never its values. */
  readonly headerNames: readonly string[];
  /**
   * The host variables the recorded URL and headers reference
   * ({@link InstalledMcpServer.approvalVariables}), which the gateway would
   * read from this computer and send. NAMES only.
   */
  readonly variableNames: readonly string[];
  /**
   * Why this workspace cannot decide, when it cannot. A linked worktree lists
   * its main checkout's records, and the decision writes to that checkout, so
   * the row states where to go and offers no button.
   */
  readonly blockedReason?: string;
}

/** The fixed copy of each kind, in the words that kind needs. */
const PROMPT_COPY: Readonly<
  Record<
    StdioApprovalKind,
    {
      readonly pending: string;
      readonly denied: string;
      readonly allow: string;
      readonly block: string;
    }
  >
> = {
  command: {
    pending: 'Allow this command to run?',
    denied: 'This command is blocked. Ptah does not run it.',
    allow: 'Allow the command of {key} to run',
    block: 'Block the command of {key}',
  },
  request: {
    pending: 'Allow this server to receive these values?',
    denied: 'This server is blocked. Ptah sends it no value.',
    allow: 'Allow the request of {key}',
    block: 'Block the request of {key}',
  },
};

/**
 * The prompt of one installed row, or `null` when the row asks nothing.
 *
 * A row asks for a decision only when an agent recorded it (`ptah-intent`), it
 * carries an approval record and the fingerprint the host computed for it, and
 * the payload names the scope the decision has to address. An `approved`
 * record asks nothing — with one exception below.
 */
function promptOf(server: InstalledMcpServer): StdioApprovalPrompt | null {
  const { approval, approvalFingerprint, config, scope } = server;
  if (server.origin !== 'ptah-intent' || approval === undefined) return null;
  if (scope === undefined || approvalFingerprint === undefined) return null;
  // An `approved` record whose fingerprint no longer describes the config
  // beside it is NOT served (`isMcpIntentServable`). Only a hand edit of the
  // intent file can put it in that state, and hiding the row would leave the
  // server quietly dead with no control to revive it. So ask again. The
  // question is the same one, so the row reads as waiting.
  if (
    approval.state === 'approved' &&
    approval.fingerprint === approvalFingerprint
  ) {
    return null;
  }
  const state: Exclude<McpStdioApprovalState, 'approved'> =
    approval.state === 'approved' ? 'pending' : approval.state;
  const kind: StdioApprovalKind =
    config.type === 'stdio' ? 'command' : 'request';
  const copy = PROMPT_COPY[kind];
  const detail =
    config.type === 'stdio'
      ? {
          command: config.command,
          args: config.args ?? [],
          envNames: Object.keys(config.env ?? {}),
          url: '',
          headerNames: [] as readonly string[],
          variableNames: [] as readonly string[],
        }
      : {
          command: '',
          args: [] as readonly string[],
          envNames: [] as readonly string[],
          url: config.url,
          headerNames: Object.keys(config.headers ?? {}),
          variableNames: server.approvalVariables ?? [],
        };
  return {
    // `requestedAt` is part of the identity: a re-recorded run keeps the same
    // fingerprint when only an environment value or a header value changed,
    // and that is a new decision, not the one already on screen.
    id: `${server.serverKey}\u0000${scope}\u0000${approvalFingerprint}\u0000${approval.requestedAt}`,
    kind,
    targetId: `${server.serverKey}\u0000${scope}`,
    serverKey: server.serverKey,
    scope,
    state,
    fingerprint: approvalFingerprint,
    requestedAt: approval.requestedAt,
    question: state === 'denied' ? copy.denied : copy.pending,
    allowLabel: copy.allow.replace('{key}', server.serverKey),
    blockLabel: copy.block.replace('{key}', server.serverKey),
    ...detail,
    ...(server.approvalBlockedReason === undefined
      ? {}
      : { blockedReason: server.approvalBlockedReason }),
  };
}

/**
 * The prompts of an installed list, in list order, one per decision.
 *
 * The host emits one installed row per install target, so the same record
 * arrives several times; rows that share a key, a scope, a fingerprint AND the
 * record's `requestedAt` are one decision and get one prompt. The same key in
 * two scopes keeps two prompts: the two records can hold different configs.
 */
export function stdioApprovalPrompts(
  groups: readonly InstalledServerGroup[],
): StdioApprovalPrompt[] {
  const seen = new Set<string>();
  const prompts: StdioApprovalPrompt[] = [];
  for (const group of groups) {
    for (const server of group.servers) {
      const prompt = promptOf(server);
      if (prompt === null || seen.has(prompt.id)) continue;
      seen.add(prompt.id);
      prompts.push(prompt);
    }
  }
  return prompts;
}

/**
 * McpStdioApprovalComponent — the one-time approval prompt of the Installed
 * tab (#1506, #1569).
 *
 * Ptah's MCP gateway spawns stdio servers itself, and it expands `${VAR}` in a
 * remote URL and in header values out of its own environment. So a command an
 * AGENT recorded, and a remote request an AGENT recorded that uses host
 * variables, are stored as `pending` and served to nobody until the user
 * decides here. The rows come from the installed slice
 * ({@link MarketplaceInventoryStore.installed}) through
 * {@link stdioApprovalPrompts}, so the page's grouping is untouched and a
 * decision simply drops the prompt when the slice re-reads.
 *
 * Shown above the list, and nothing at all while nothing waits. A `denied` row
 * keeps an Allow button, so the user can change the decision.
 *
 * SECURITY: the prompt prints the command, each argument, the environment
 * variable NAMES, the recorded URL, the header NAMES and the referenced
 * variable NAMES. It never prints an environment value or a header value, in
 * text or in an attribute: {@link StdioApprovalPrompt} carries no value to
 * print.
 */
@Component({
  selector: 'ptah-mcp-stdio-approval',
  standalone: true,
  imports: [PtahButtonDirective, PtahBadgeDirective],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @if (prompts().length > 0) {
      <section
        class="space-y-2 rounded-lg border border-warning/40 bg-base-100 p-3"
        data-glass-surface="content"
        aria-labelledby="stdio-approval-heading"
        data-testid="stdio-approval-panel"
      >
        <div class="space-y-0.5">
          <h2
            id="stdio-approval-heading"
            class="text-sm font-semibold text-base-content"
          >
            Requests that need your approval
          </h2>
          <p class="text-xs text-base-content-muted">
            An agent asked Ptah to run these commands, or to send values of
            this computer. Ptah acts only after you allow it.
          </p>
        </div>

        <ul
          class="divide-y divide-base-300"
          aria-label="Requests that need your approval"
        >
          @for (prompt of prompts(); track prompt.id) {
            <li
              class="space-y-2 py-2.5"
              data-testid="stdio-approval-row"
              [attr.data-server-key]="prompt.serverKey"
              [attr.data-scope]="prompt.scope"
              [attr.data-state]="prompt.state"
              [attr.data-kind]="prompt.kind"
            >
              <div class="flex flex-wrap items-center gap-1.5">
                <span
                  class="truncate text-sm font-medium text-base-content"
                  data-testid="stdio-approval-name"
                  >{{ prompt.serverKey }}</span
                >
                <span
                  ptahBadge
                  appearance="outline"
                  tone="neutral"
                  data-testid="stdio-approval-scope"
                  >{{ scopeLabel[prompt.scope] }}</span
                >
                @if (prompt.state === 'denied') {
                  <span
                    ptahBadge
                    tone="err"
                    data-testid="stdio-approval-blocked-badge"
                    >Blocked</span
                  >
                }
              </div>

              <p
                class="text-xs font-medium text-base-content"
                data-testid="stdio-approval-question"
              >
                {{ prompt.question }}
              </p>

              <dl class="space-y-1.5">
                @if (prompt.command) {
                  <dt
                    class="text-[11px] font-medium uppercase tracking-wide text-base-content-muted"
                  >
                    Command
                  </dt>
                  <dd>
                    <code
                      class="block break-all rounded bg-base-200/60 px-2 py-1 font-mono text-xs text-base-content"
                      data-testid="stdio-approval-command"
                      >{{ prompt.command }}</code
                    >
                  </dd>
                }

                @if (prompt.url) {
                  <dt
                    class="text-[11px] font-medium uppercase tracking-wide text-base-content-muted"
                  >
                    Address
                  </dt>
                  <dd>
                    <code
                      class="block break-all rounded bg-base-200/60 px-2 py-1 font-mono text-xs text-base-content"
                      data-testid="stdio-approval-url"
                      >{{ prompt.url }}</code
                    >
                  </dd>
                }

                @if (prompt.args.length > 0) {
                  <dt
                    class="text-[11px] font-medium uppercase tracking-wide text-base-content-muted"
                  >
                    Arguments
                  </dt>
                  <dd>
                    <ul class="space-y-1" aria-label="Arguments">
                      @for (arg of prompt.args; track $index) {
                        <li>
                          <code
                            class="block break-all rounded bg-base-200/60 px-2 py-1 font-mono text-xs text-base-content"
                            data-testid="stdio-approval-arg"
                            >{{ arg }}</code
                          >
                        </li>
                      }
                    </ul>
                  </dd>
                }

                @if (prompt.envNames.length > 0) {
                  <dt
                    class="text-[11px] font-medium uppercase tracking-wide text-base-content-muted"
                  >
                    Environment variables
                  </dt>
                  <dd class="space-y-1">
                    <ul
                      class="flex flex-wrap gap-1.5"
                      aria-label="Environment variables"
                    >
                      @for (name of prompt.envNames; track name) {
                        <li>
                          <code
                            class="rounded bg-base-200/60 px-2 py-1 font-mono text-xs text-base-content"
                            data-testid="stdio-approval-env-name"
                            >{{ name }}</code
                          >
                        </li>
                      }
                    </ul>
                    <p class="text-[11px] text-base-content-muted">
                      Ptah shows the names only. The values stay hidden.
                    </p>
                  </dd>
                }

                @if (prompt.headerNames.length > 0) {
                  <dt
                    class="text-[11px] font-medium uppercase tracking-wide text-base-content-muted"
                  >
                    Headers
                  </dt>
                  <dd>
                    <ul class="flex flex-wrap gap-1.5" aria-label="Headers">
                      @for (name of prompt.headerNames; track name) {
                        <li>
                          <code
                            class="rounded bg-base-200/60 px-2 py-1 font-mono text-xs text-base-content"
                            data-testid="stdio-approval-header-name"
                            >{{ name }}</code
                          >
                        </li>
                      }
                    </ul>
                  </dd>
                }

                @if (prompt.variableNames.length > 0) {
                  <dt
                    class="text-[11px] font-medium uppercase tracking-wide text-base-content-muted"
                  >
                    Values of this computer
                  </dt>
                  <dd class="space-y-1">
                    <ul
                      class="flex flex-wrap gap-1.5"
                      aria-label="Values of this computer"
                    >
                      @for (name of prompt.variableNames; track name) {
                        <li>
                          <code
                            class="rounded bg-base-200/60 px-2 py-1 font-mono text-xs text-base-content"
                            data-testid="stdio-approval-variable-name"
                            >{{ name }}</code
                          >
                        </li>
                      }
                    </ul>
                    <p class="text-[11px] text-base-content-muted">
                      Ptah would read these variables of this computer and send
                      them to the address above. It shows the names only.
                    </p>
                  </dd>
                }
              </dl>

              @if (errors().get(prompt.targetId); as message) {
                <p
                  role="alert"
                  class="rounded-md border border-error/40 bg-error/10 px-3 py-2 text-xs text-base-content"
                  data-testid="stdio-approval-error"
                >
                  {{ message }}
                </p>
              }

              @if (prompt.blockedReason; as reason) {
                <p
                  class="rounded-md border border-base-300 bg-base-200/40 px-3 py-2 text-xs text-base-content-muted"
                  data-testid="stdio-approval-elsewhere"
                >
                  {{ reason }}
                </p>
              } @else {
              <div class="flex flex-wrap gap-1.5">
                <button
                  type="button"
                  ptahButton
                  variant="primary"
                  size="xs"
                  data-testid="stdio-approval-allow"
                  [disabled]="busy().has(prompt.id)"
                  [attr.aria-label]="prompt.allowLabel"
                  (click)="decide(prompt, 'approved')"
                >
                  @if (busy().get(prompt.id) === 'approved') {
                    <span
                      class="loading loading-spinner loading-xs"
                      aria-hidden="true"
                    ></span>
                    Working...
                  } @else {
                    Allow
                  }
                </button>
                @if (prompt.state === 'pending') {
                  <button
                    type="button"
                    ptahButton
                    tone="danger"
                    size="xs"
                    data-testid="stdio-approval-block"
                    [disabled]="busy().has(prompt.id)"
                    [attr.aria-label]="prompt.blockLabel"
                    (click)="decide(prompt, 'denied')"
                  >
                    @if (busy().get(prompt.id) === 'denied') {
                      <span
                        class="loading loading-spinner loading-xs"
                        aria-hidden="true"
                      ></span>
                      Working...
                    } @else {
                      Block
                    }
                  </button>
                }
              </div>
              }
            </li>
          }
        </ul>
      </section>
    }
  `,
  styles: [
    `
      :host {
        display: block;
      }
      /*
       * While no command waits the host holds only the @if anchor comment, and
       * a comment does not count against :empty. Hiding it keeps the page's
       * vertical rhythm: an empty box must not take the list's top margin.
       */
      :host:empty {
        display: none;
      }
    `,
  ],
})
export class McpStdioApprovalComponent {
  private readonly inventory = inject(MarketplaceInventoryStore);
  private readonly scope = inject(WorkspaceScopeService);

  protected readonly scopeLabel = STDIO_APPROVAL_SCOPE_LABELS;

  /** The decision in flight per prompt; a prompt takes one at a time. */
  protected readonly busy = signal<ReadonlyMap<string, StdioApprovalDecision>>(
    new Map(),
  );
  /**
   * The last refusal of each record, by {@link StdioApprovalPrompt.targetId}.
   *
   * Not by prompt id: a `commandChanged` refusal arrives after the store has
   * re-read the list, so the row on screen is the new revision and a message
   * under the old id would never be seen.
   */
  protected readonly errors = signal<ReadonlyMap<string, string>>(new Map());

  /** The workspace the messages in {@link errors} were produced for. */
  private seenWorkspaceGeneration = this.scope.generation();

  /**
   * Drop the messages of the previous workspace when the active one changes.
   *
   * A record key and a scope repeat across workspaces, so a message left from
   * workspace A would appear under a waiting row of workspace B. The store
   * re-reads the installed slice on the same switch, so the rows are B's.
   */
  private readonly workspaceEffect = effect(() => {
    const generation = this.scope.generation();
    if (generation === this.seenWorkspaceGeneration) return;
    this.seenWorkspaceGeneration = generation;
    this.errors.set(new Map());
  });

  /**
   * The waiting and blocked commands of the installed slice. Empty until the
   * slice is `ready`, so a failed read shows no prompt rather than a guess.
   */
  protected readonly prompts = computed((): StdioApprovalPrompt[] => {
    const slice = this.inventory.installed();
    if (slice.state !== 'ready') return [];
    return stdioApprovalPrompts(slice.data);
  });

  /**
   * Send one decision. The request names the revision the prompt showed, so a
   * run the agent rewrote in between is refused, not approved. A refusal stays
   * with the RECORD as fixed copy, so the row of the new revision shows it
   * after the store re-reads the list. There is no silent retry.
   *
   * An answer that arrives after the user changed the workspace reports
   * nothing: the key and the scope of the message repeat across workspaces,
   * and the rows on screen are no longer the ones this decision addressed.
   */
  protected async decide(
    prompt: StdioApprovalPrompt,
    decision: StdioApprovalDecision,
  ): Promise<void> {
    if (this.busy().has(prompt.id)) return;
    const workspace = this.scope.generation();
    this.setError(prompt.targetId, null);
    this.setBusy(prompt.id, decision);
    try {
      const outcome = await this.inventory.setServerStdioApproval(
        {
          serverKey: prompt.serverKey,
          scope: prompt.scope,
          fingerprint: prompt.fingerprint,
          requestedAt: prompt.requestedAt,
        },
        decision,
      );
      if (
        outcome.status === 'failed' &&
        this.scope.generation() === workspace
      ) {
        this.setError(prompt.targetId, outcome.message);
      }
    } finally {
      this.setBusy(prompt.id, null);
    }
  }

  private setBusy(id: string, decision: StdioApprovalDecision | null): void {
    this.busy.update((current) => {
      const next = new Map(current);
      if (decision === null) next.delete(id);
      else next.set(id, decision);
      return next;
    });
  }

  private setError(id: string, message: string | null): void {
    this.errors.update((current) => {
      const next = new Map(current);
      if (message === null) next.delete(id);
      else next.set(id, message);
      return next;
    });
  }
}
