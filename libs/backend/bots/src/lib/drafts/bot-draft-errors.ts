import type {
  BotDraftConfirmationKind,
  BotDraftRpcErrorCode,
  BotDraftToolErrorCode,
} from '@ptah-extension/shared';

export type BotDraftErrorCode = BotDraftToolErrorCode | BotDraftRpcErrorCode;

export interface BotDraftErrorOptions {
  readonly field?: string;
  readonly confirmations?: readonly BotDraftConfirmationKind[];
}

export const BOT_DRAFT_ERROR_MESSAGES: Readonly<
  Record<BotDraftErrorCode, string>
> = {
  INVALID_PARAMS: 'Invalid bot draft parameters.',
  NO_REVIEW_SURFACE: 'Bot drafts need a chat session the user can see.',
  BOT_SESSION_REFUSED: 'A bot cannot create or change bots.',
  DRAFT_LIMIT: 'Ask the user to review or reject the open drafts first.',
  NOT_FOUND: 'Bot draft not found.',
  REVISION_CONFLICT: 'Bot revision changed.',
  UNAVAILABLE: 'Bots are not available in this host.',
  DRAFT_NOT_PENDING: 'Bot draft is no longer pending review.',
  DRAFT_EXPIRED: 'Bot draft has expired.',
  DRAFT_CHANGED: 'Bot draft changed before accept.',
  DUPLICATE_NAME: 'A bot with this name already exists.',
  CONFIRMATION_REQUIRED: 'Additional confirmation is required.',
  SKILL_UNRESOLVED: 'One or more selected skills are not installed.',
  CATALOG_UNAVAILABLE: 'Bot catalog is unavailable.',
  WORKSPACE_CHANGED: 'Workspace is no longer open.',
  DESKTOP_CONTROL_ACTIVE:
    'An agent controls this desktop. Stop desktop control to create this bot.',
  PERSISTENCE_UNAVAILABLE: 'Bot draft storage is unavailable.',
};

/** Domain error carrying a fixed contract code and message without host paths. */
export class BotDraftError extends Error {
  readonly field?: string;
  readonly confirmations?: readonly BotDraftConfirmationKind[];

  constructor(
    readonly code: BotDraftErrorCode,
    message: string = BOT_DRAFT_ERROR_MESSAGES[code],
    options?: BotDraftErrorOptions,
  ) {
    super(message);
    this.name = 'BotDraftError';
    this.field = options?.field;
    this.confirmations = options?.confirmations;
  }
}
