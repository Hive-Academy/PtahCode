import { Injectable, inject } from '@angular/core';
import { ClaudeRpcService, LoggingService } from '@ptah-extension/core';
import { ChildTabCloseService } from '@ptah-extension/chat-state';
import type {
  ChildTabCloseResult,
  ChildTabCloseSkipReason,
} from '@ptah-extension/shared';
import { z } from 'zod';
import { MessageDispatchService } from './chat-store/message-dispatch.service';
import { ComposerDraftStore } from './composer-draft.store';

const LOG_CONTEXT = '[ChildTabsClose]';
const MAX_TABS = 50;
const MAX_REMEMBERED_REQUESTS = 128;
const closeTabsSchema = z.object({
  requestId: z.string().min(1),
  tabs: z
    .array(
      z.object({
        tabId: z.string().min(1),
        sessionId: z.string().min(1).nullable(),
      }),
    )
    .max(MAX_TABS),
});
const requestIdSchema = z.object({ requestId: z.string().min(1) });
const invalidTabsSchema = z.object({
  tabs: z.array(z.unknown()),
});
const tabIdSchema = z.object({ tabId: z.string().min(1) });

/** Closes the tabs of finished child sessions and answers the host once. */
@Injectable({ providedIn: 'root' })
export class ChildTabsCloseRequestService {
  private readonly closer = inject(ChildTabCloseService);
  private readonly messageDispatch = inject(MessageDispatchService);
  private readonly logger = inject(LoggingService);
  private readonly rpc = inject(ClaudeRpcService);
  private readonly drafts = inject(ComposerDraftStore);
  private readonly answeredRequests = new Set<string>();
  private readonly processingRequests = new Set<string>();

  async closeTabs(payload: unknown): Promise<void> {
    const parsed = closeTabsSchema.safeParse(payload);
    const requestId = parsed.success
      ? parsed.data.requestId
      : requestIdSchema.safeParse(payload).data?.requestId;
    if (!parsed.success) {
      this.logger.warn(LOG_CONTEXT, 'invalid close tabs request');
    }
    if (
      !requestId ||
      this.answeredRequests.has(requestId) ||
      this.processingRequests.has(requestId)
    )
      return;
    this.processingRequests.add(requestId);
    try {
      const results: ChildTabCloseResult[] = [];
      if (parsed.success) {
        // One at a time: each close changes the tab list the next one reads.
        for (const target of parsed.data.tabs) {
          results.push(
            await this.closer.closeIfSafe(target.tabId, target.sessionId, {
              extraBlocker: (tab) => this.blockerOf(tab.id),
            }),
          );
        }
      } else {
        results.push(...this.rejectedResults(payload));
      }
      await this.replyOnce(requestId, results);
    } finally {
      this.processingRequests.delete(requestId);
    }
  }

  /** The blockers that only the chat library can see. */
  private blockerOf(tabId: string): ChildTabCloseSkipReason | null {
    if (this.messageDispatch.hasPendingPermissionForTab(tabId))
      return 'permission-prompt';
    // The unsent message lives in the composer draft, and a close deletes it.
    const draft = this.drafts.get(tabId);
    return draft && (draft.text || draft.files.length || draft.images.length)
      ? 'unsent-input'
      : null;
  }

  /** Every tab id that an invalid request still names, as `invalid-request`. */
  private rejectedResults(payload: unknown): ChildTabCloseResult[] {
    const tabs = invalidTabsSchema.safeParse(payload).data?.tabs ?? [];
    return tabs.slice(0, MAX_TABS).flatMap((entry) => {
      const tabId = tabIdSchema.safeParse(entry).data?.tabId;
      return tabId
        ? [{ tabId, outcome: 'skipped', reason: 'invalid-request' } as const]
        : [];
    });
  }

  private async replyOnce(
    requestId: string,
    results: ChildTabCloseResult[],
  ): Promise<void> {
    if (this.answeredRequests.size >= MAX_REMEMBERED_REQUESTS) {
      const oldest = this.answeredRequests.values().next().value;
      if (oldest !== undefined) this.answeredRequests.delete(oldest);
    }
    this.answeredRequests.add(requestId);
    try {
      const result = await this.rpc.call('session:childTabsCloseResult', {
        requestId,
        results,
      });
      if (!result.success) {
        this.logger.warn(LOG_CONTEXT, 'close tabs reply failed', {
          requestId,
          error: result.error,
        });
      }
    } catch (error: unknown) {
      this.logger.warn(LOG_CONTEXT, 'close tabs reply failed', {
        requestId,
        error,
      });
    }
  }
}
