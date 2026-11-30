import {
  ChangeDetectionStrategy,
  Component,
  computed,
  inject,
  signal,
} from '@angular/core';
import { PtahBadgeDirective, PtahButtonDirective } from '@ptah-extension/ui';
import type { InstalledServerGroup } from '@ptah-extension/chat-ui';
import { mcpStdioApprovalFingerprint } from '@ptah-extension/shared';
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

/**
 * One recorded stdio command that waits for a decision, or was blocked.
 *
 * SECURITY: `envNames` carries the environment variable NAMES only. An
 * environment VALUE never leaves the installed row, so no template binding and
 * no attribute can print one.
 */
export interface StdioApprovalPrompt {
  /** `serverKey` + scope + fingerprint: the identity of one decision. */
  readonly id: string;
  readonly serverKey: string;
  readonly scope: CapabilityScope;
  /** `pending` asks the question; `denied` shows the blocked state. */
  readonly state: Exclude<McpStdioApprovalState, 'approved'>;
  /** {@link mcpStdioApprovalFingerprint} of the command shown here. */
  readonly fingerprint: string;
  readonly command: string;
  readonly args: readonly string[];
  /** `Object.keys` of the recorded environment. Never its values. */
  readonly envNames: readonly string[];
}

/**
 * The prompt of one installed row, or `null` when the row asks nothing.
 *
 * A row asks for a decision only when an agent recorded it (`ptah-intent`), it
 * carries an approval record, that record is not `approved`, its config is
 * stdio, and the payload names the scope the decision has to address.
 */
function promptOf(server: InstalledMcpServer): StdioApprovalPrompt | null {
  const { approval, config, scope } = server;
  if (server.origin !== 'ptah-intent' || approval === undefined) return null;
  const state = approval.state;
  if (state === 'approved') return null;
  if (config.type !== 'stdio' || scope === undefined) return null;
  const fingerprint = mcpStdioApprovalFingerprint(config);
  return {
    id: `${server.serverKey}\u0000${scope}\u0000${fingerprint}`,
    serverKey: server.serverKey,
    scope,
    state,
    fingerprint,
    command: config.command,
    args: config.args ?? [],
    envNames: Object.keys(config.env ?? {}),
  };
}

/**
 * The prompts of an installed list, in list order, one per decision.
 *
 * The host emits one installed row per install target, so the same recorded
 * command arrives several times; rows that share a key, a scope AND a
 * fingerprint are one decision and get one prompt. The same key in two scopes
 * keeps two prompts: the two records can hold different commands.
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
 * McpStdioApprovalComponent — the one-time "Allow this command to run?" prompt
 * of the Installed tab (#1506).
 *
 * Ptah's MCP gateway spawns stdio servers itself, so a command an AGENT
 * recorded is stored as `pending` and never spawned until the user decides
 * here. The rows come from the installed slice
 * ({@link MarketplaceInventoryStore.installed}) through
 * {@link stdioApprovalPrompts}, so the page's grouping is untouched and a
 * decision simply drops the prompt when the slice re-reads.
 *
 * Shown above the list, and nothing at all while no command waits. A `denied`
 * command keeps a row with an Allow button, so the user can change the
 * decision.
 *
 * SECURITY: the prompt prints the command, each argument and the environment
 * variable NAMES. It never prints an environment VALUE, in text or in an
 * attribute: {@link StdioApprovalPrompt} carries no value to print.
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
            Commands that need your approval
          </h2>
          <p class="text-xs text-base-content-muted">
            An agent asked Ptah to run these commands. Ptah runs a command only
            after you allow it.
          </p>
        </div>

        <ul
          class="divide-y divide-base-300"
          aria-label="Commands that need your approval"
        >
          @for (prompt of prompts(); track prompt.id) {
            <li
              class="space-y-2 py-2.5"
              data-testid="stdio-approval-row"
              [attr.data-server-key]="prompt.serverKey"
              [attr.data-scope]="prompt.scope"
              [attr.data-state]="prompt.state"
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
                {{
                  prompt.state === 'denied'
                    ? 'This command is blocked. Ptah does not run it.'
                    : 'Allow this command to run?'
                }}
              </p>

              <dl class="space-y-1.5">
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
              </dl>

              @if (errors().get(prompt.id); as message) {
                <p
                  role="alert"
                  class="rounded-md border border-error/40 bg-error/10 px-3 py-2 text-xs text-base-content"
                  data-testid="stdio-approval-error"
                >
                  {{ message }}
                </p>
              }

              <div class="flex flex-wrap gap-1.5">
                <button
                  type="button"
                  ptahButton
                  variant="primary"
                  size="xs"
                  data-testid="stdio-approval-allow"
                  [disabled]="busy().has(prompt.id)"
                  [attr.aria-label]="
                    'Allow the command of ' + prompt.serverKey + ' to run'
                  "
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
                    [attr.aria-label]="
                      'Block the command of ' + prompt.serverKey
                    "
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

  protected readonly scopeLabel = STDIO_APPROVAL_SCOPE_LABELS;

  /** The decision in flight per prompt; a prompt takes one at a time. */
  protected readonly busy = signal<ReadonlyMap<string, StdioApprovalDecision>>(
    new Map(),
  );
  /** The last refusal of each prompt, by prompt id. */
  protected readonly errors = signal<ReadonlyMap<string, string>>(new Map());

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
   * Send one decision. A refusal stays on the row as fixed copy; the store has
   * already re-read the list when the recorded command changed, so there is no
   * silent retry.
   */
  protected async decide(
    prompt: StdioApprovalPrompt,
    decision: StdioApprovalDecision,
  ): Promise<void> {
    if (this.busy().has(prompt.id)) return;
    this.setError(prompt.id, null);
    this.setBusy(prompt.id, decision);
    try {
      const outcome = await this.inventory.setServerStdioApproval(
        {
          serverKey: prompt.serverKey,
          scope: prompt.scope,
          fingerprint: prompt.fingerprint,
        },
        decision,
      );
      if (outcome.status === 'failed') {
        this.setError(prompt.id, outcome.message);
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
