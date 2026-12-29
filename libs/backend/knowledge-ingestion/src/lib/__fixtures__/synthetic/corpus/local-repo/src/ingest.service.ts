/**
 * The write path of the synthetic fixture service.
 *
 * Fixture content. Not compiled, not linted, never imported by the library.
 */
import type { FeedEntry } from './feed.service';

/** Derived from the event, so replaying a batch is a no-op. */
export function ingestId(e: FeedEntry): string {
  return `${e.subject}:${e.kind}:${e.at}`;
}

export function ingest(store: Map<string, FeedEntry>, e: FeedEntry): string {
  const id = ingestId(e);
  if (store.has(id)) return id; // idempotent replay
  if (!e.subject) throw new Error('subject is required: the ranker groups on it');
  if (e.weight < 0) throw new Error('weight must not be negative');
  store.set(id, e);
  return id;
}
