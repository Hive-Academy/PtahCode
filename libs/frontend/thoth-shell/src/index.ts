export { ThothShellComponent } from './lib/components/thoth-shell.component';
export {
  THOTH_TAB_IDS,
  MEMORY_TAB_VIEWS,
  KNOWLEDGE_TAB_VIEWS,
  isThothTabId,
  isMemoryTabView,
  isKnowledgeTabView,
  isThothTabView,
  resolveThothDestination,
  type MemoryTabView,
  type KnowledgeTabView,
  type ThothTabView,
  type ThothDestinationInput,
  type ThothDestinationContext,
  type ThothDestination,
} from './lib/thoth-destination';
export type { ThothActiveTabId } from '@ptah-extension/core';
export {
  ThothViewMemoryService,
  type ThothWorkspaceViewMap,
} from './lib/thoth-view-memory.service';
export { THOTH_ROUTES } from './lib/thoth.routes';
