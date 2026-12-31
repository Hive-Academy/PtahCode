/**
 * Keenable Search Provider Adapter
 *
 * Implements IWebSearchProvider using the Keenable Search REST API.
 * No SDK required - uses native fetch() with JSON request/response.
 *
 * API: POST https://api.keenable.ai/v1/search
 * Auth: X-API-Key header
 * Body: { query: string, max_results: number }
 * Response: { results: Array<{ title, url, snippet, ... }>, ... }
 *
 * Keenable is only used with a saved key, when the user selects it or a tool
 * call names it.
 * It is never part of the default provider list.
 */

import type {
  IWebSearchProvider,
  WebSearchProviderResult,
  WebSearchProviderType,
  WebSearchResultItem,
} from '../web-search-provider.interface';

const KEENABLE_API_URL = 'https://api.keenable.ai/v1/search';
const KEENABLE_FETCH_TIMEOUT_MS = 15_000;
const KEENABLE_MAX_RESULTS = 50;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * The response is outside data. Check it at the boundary so a malformed body
 * fails this provider alone: the merge step in WebSearchService runs outside
 * the per-provider error handling and assumes string fields.
 *
 * A body without `results` means no results. A body that is not an object, or
 * `results` that is not an array, is a provider error. An item without a
 * string `url` is dropped. A title or snippet that is not a string becomes ''.
 */
function parseResults(data: unknown): WebSearchResultItem[] {
  if (!isRecord(data)) {
    throw new Error('Keenable API error: unexpected response body.');
  }
  const raw = data['results'];
  if (raw === undefined) {
    return [];
  }
  if (!Array.isArray(raw)) {
    throw new Error('Keenable API error: unexpected results format.');
  }
  const items: WebSearchResultItem[] = [];
  for (const entry of raw as unknown[]) {
    if (!isRecord(entry) || typeof entry['url'] !== 'string') {
      continue;
    }
    items.push({
      title: typeof entry['title'] === 'string' ? entry['title'] : '',
      url: entry['url'],
      snippet: typeof entry['snippet'] === 'string' ? entry['snippet'] : '',
    });
  }
  return items;
}

export class KeenableSearchProvider implements IWebSearchProvider {
  readonly name: WebSearchProviderType = 'keenable';

  constructor(private readonly apiKey: string) {}

  async search(
    query: string,
    maxResults: number,
  ): Promise<WebSearchProviderResult> {
    const controller = new AbortController();
    const timeout = setTimeout(
      () => controller.abort(),
      KEENABLE_FETCH_TIMEOUT_MS,
    );

    try {
      const response = await fetch(KEENABLE_API_URL, {
        method: 'POST',
        headers: {
          'X-API-Key': this.apiKey,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          query,
          max_results: Math.min(Math.max(1, maxResults), KEENABLE_MAX_RESULTS),
        }),
        signal: controller.signal,
      });

      if (!response.ok) {
        if (response.status === 401 || response.status === 403) {
          throw new Error(
            `Keenable API error: invalid or expired API key. Please check your API key in Ptah Settings > Web Search.`,
          );
        }
        if (response.status === 429) {
          throw new Error(
            `Keenable API error: rate limit exceeded. Please wait a moment and try again.`,
          );
        }
        throw new Error(
          `Keenable API error: HTTP ${response.status} ${response.statusText}`,
        );
      }

      const data: unknown = await response.json();

      return {
        results: parseResults(data),
        summary: undefined,
      };
    } catch (error: unknown) {
      if (error instanceof Error && error.name === 'AbortError') {
        throw new Error(
          `Keenable API error: request timed out after ${KEENABLE_FETCH_TIMEOUT_MS / 1000}s.`,
          { cause: error },
        );
      }
      if (
        error instanceof Error &&
        error.message.startsWith('Keenable API error:')
      ) {
        throw error;
      }

      const message = error instanceof Error ? error.message : String(error);
      throw new Error(`Keenable API error: ${message}`, { cause: error });
    } finally {
      clearTimeout(timeout);
    }
  }
}
