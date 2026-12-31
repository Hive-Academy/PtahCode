import type {
  KnowledgeCitation,
  KnowledgeConceptCard,
  KnowledgeDecisionState,
  KnowledgeInjectedPayload,
} from '@ptah-extension/knowledge-contracts';
import {
  redactLocalPaths,
  redactPath,
  redactUrl,
} from '@ptah-extension/knowledge-ingestion';
import type {
  KnowledgeCitationWire,
  KnowledgeConceptCardWire,
  KnowledgeDecisionStateWire,
  KnowledgeInjectedEventPayload,
} from '@ptah-extension/shared';

// Free text can include local paths even when the row's root field is omitted.
// The matcher lives in knowledge-ingestion so the export file uses the same rule.
export const display = redactLocalPaths;

export function relativePath(path: string): string {
  const normalized = path.trim().replaceAll('\\', '/');
  const relative =
    /^(?:\/|[a-z]+:)/i.test(normalized) || normalized.split('/').includes('..')
      ? (normalized
          .split('/')
          .filter((part) => part !== '..')
          .pop() ?? '')
      : normalized;
  // The store keeps the raw path as its key, so a credential in a file name is
  // removed here.
  return redactPath(relative);
}

export function publicUrl(url: string | null): string | null {
  if (!url || !URL.canParse(url)) return null;
  const parsed = new URL(url);
  return /^https?:$/.test(parsed.protocol) &&
    !parsed.username &&
    !parsed.password
    ? // Source rows keep the URL the user typed, query string included.
      redactUrl(url)
    : null;
}

export function toWireCitation(c: KnowledgeCitation): KnowledgeCitationWire {
  return {
    kind: c.kind,
    chunkId: c.chunkId,
    relativePath: relativePath(c.relativePath),
    title: display(c.kind === 'document' ? c.title : c.repository),
    url: c.kind === 'document' ? publicUrl(c.url) : null,
    anchor: c.kind === 'document' ? display(c.anchor) : null,
    origin: c.kind === 'document' ? c.origin : 'unknown',
    startLine: c.kind === 'code' ? c.startLine : null,
    endLine: c.kind === 'code' ? c.endLine : null,
    commitSha: c.kind === 'code' ? c.commitSha : null,
    language: c.kind === 'code' ? display(c.language) : null,
    extractedAt: c.extractedAt,
  };
}

export function toWireCard(
  card: KnowledgeConceptCard,
): KnowledgeConceptCardWire {
  return {
    conceptId: card.conceptId,
    slug: display(card.slug),
    concept: display(card.concept),
    summary: display(card.summary),
    coverage: card.coverage,
    binding: card.binding,
    passages: card.passages.map((p) => ({
      chunkId: p.chunkId,
      heading: display(p.heading),
      excerpt: display(p.excerpt),
      score: p.score,
      binding: p.binding,
      citation: toWireCitation(p.citation),
    })),
  };
}

/**
 * The `knowledge:injected` push, redacted like every other knowledge payload:
 * the citation goes through the same path and URL rules as a search result,
 * and the free text through the same path masking.
 */
export function toWireInjectedPayload(
  payload: KnowledgeInjectedPayload,
): KnowledgeInjectedEventPayload {
  return {
    sessionId: payload.sessionId,
    baseId: payload.baseId,
    decisionArea: payload.decisionArea,
    toolName: payload.toolName,
    tokenCount: payload.tokenCount,
    injectedAt: payload.injectedAt,
    passages: payload.passages.map((p) => ({
      chunkId: p.chunkId,
      conceptSlug: display(p.conceptSlug),
      heading: display(p.heading),
      excerpt: display(p.excerpt),
      score: p.score,
      vendors: p.vendors.map(display),
      classes: p.classes.map(display),
      citation: toWireCitation(p.citation),
    })),
  };
}

export function toWireDecisionState(
  state: KnowledgeDecisionState,
): KnowledgeDecisionStateWire {
  return {
    area: state.area,
    branch: state.branch,
    choice: state.choice,
    className: state.className,
    updatedAt: state.updatedAt,
  };
}
