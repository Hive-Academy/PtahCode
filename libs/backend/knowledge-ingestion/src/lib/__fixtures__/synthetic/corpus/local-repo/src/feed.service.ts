/**
 * The ranked-feed read path of the synthetic fixture service.
 *
 * Fixture content. Not compiled, not linted, never imported by the library.
 */
export interface FeedEntry {
  subject: string;
  kind: 'view' | 'click' | 'dwell';
  at: number;
  weight: number;
}

export const MAX_PAGE = 50;

/** Ranks one subject's events and returns at most one page. */
export function readFeed(
  entries: FeedEntry[],
  subject: string,
  limit: number,
): { entries: FeedEntry[]; nextCursor?: string } {
  const page = entries
    .filter((e) => e.subject === subject)
    .sort((a, b) => b.weight - a.weight || b.at - a.at)
    .slice(0, Math.min(limit, MAX_PAGE));
  // A partial page is never returned without a cursor.
  const nextCursor =
    page.length === Math.min(limit, MAX_PAGE) ? String(page[page.length - 1].at) : undefined;
  return nextCursor ? { entries: page, nextCursor } : { entries: page };
}
