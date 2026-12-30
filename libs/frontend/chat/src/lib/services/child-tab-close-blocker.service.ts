import { Injectable, inject } from '@angular/core';
import { TabManagerService } from '@ptah-extension/chat-state';
import type { ChildTabCloseSkipReason } from '@ptah-extension/shared';
import { MessageDispatchService } from './chat-store/message-dispatch.service';
import { isTabBusyGenerating } from './chat-store/tab-busy';
import { ComposerDraftStore } from './composer-draft.store';

@Injectable({ providedIn: 'root' })
export class ChildTabCloseBlocker {
  private readonly messageDispatch = inject(MessageDispatchService);
  private readonly drafts = inject(ComposerDraftStore);
  private readonly tabManager = inject(TabManagerService);

  /** The blockers that only the chat library can see. */
  blockerOf(tabId: string): ChildTabCloseSkipReason | null {
    if (this.messageDispatch.hasPendingPermissionForTab(tabId))
      return 'permission-prompt';
    // The unsent message lives in the composer draft, and a close deletes it.
    // Read what the composer shows now: its save effect has not run yet when a
    // close arrives in the same frame as the last keystroke.
    const draft = this.drafts.draftForClose(tabId);
    if (draft && (draft.text || draft.files.length || draft.images.length))
      return 'unsent-input';
    const tab = this.tabManager.findTabByIdAcrossWorkspaces(tabId)?.tab;
    if (
      tab &&
      isTabBusyGenerating({
        status: tab.status,
        streamingState: tab.streamingState,
        isStreamingTab: this.tabManager.isTabStreaming(tabId),
      })
    )
      return 'live-turn';
    return null;
  }
}
