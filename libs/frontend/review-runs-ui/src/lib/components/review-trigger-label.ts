import type { ReviewRun } from '@ptah-extension/review-contracts';

export const REVIEW_TRIGGER_LABEL: Readonly<Record<ReviewRun['trigger'], string>> = {
  poll: 'Poll',
  manual: 'Manual',
  mention: 'Mention',
};
