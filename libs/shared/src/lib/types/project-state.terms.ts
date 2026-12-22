/**
 * Term check for the Simple view: which technical words appear in the plain
 * text of a state, and does the glossary (`state.terms`) define each one.
 * Pure and zod-free.
 */

import type { ProjectSimpleText, ProjectState } from './project-state.types';

/** Plain technical words and phrases a non-technical reader may not know. Lower case. */
export const TECHNICAL_TERM_LIST: readonly string[] = [
  'api',
  'sdk',
  'database',
  'schema',
  'query',
  'sql',
  'nosql',
  'orm',
  'json',
  'rest',
  'graphql',
  'webhook',
  'websocket',
  'endpoint',
  'backend',
  'frontend',
  'server',
  'serverless',
  'tenant',
  'multi-tenant',
  'row-level access',
  'authentication',
  'authorization',
  'oauth',
  'sso',
  'jwt',
  'token',
  'encryption',
  'ssl',
  'tls',
  'dns',
  'cdn',
  'cache',
  'queue',
  'cron job',
  'rate limit',
  'latency',
  'throughput',
  'scalability',
  'load balancer',
  'microservice',
  'monolith',
  'container',
  'docker',
  'kubernetes',
  'ci/cd',
  'pipeline',
  'repository',
  'deployment',
  'staging',
  'rollback',
  'migration',
  'sandbox',
  'environment variable',
  'open source',
  'vendor lock-in',
  'uptime',
  'backup',
  'refactor',
  'technical debt',
];

export interface SimpleViewTermRow {
  term: string;
  /** `glossary`: the state defines it in `terms`. `missing`: a reader meets it undefined. */
  where: 'glossary' | 'missing';
  /** Ids of the items whose Simple text uses the term. An option is `decisionId/optionId`. */
  usedIn: string[];
}

interface SimpleSource {
  id: string;
  texts: string[];
}

function textsOf(simple: ProjectSimpleText | undefined): string[] {
  return simple === undefined
    ? []
    : [simple.what, simple.meaning, simple.why ?? '', simple.example ?? ''];
}

function simpleSources(state: ProjectState): SimpleSource[] {
  const sources: SimpleSource[] = [];
  for (const fact of state.facts) {
    sources.push({
      id: fact.id,
      texts: [fact.label, ...textsOf(fact.simple)],
    });
  }
  for (const part of state.parts) {
    sources.push({
      id: part.id,
      texts: [part.name, ...textsOf(part.simple)],
    });
  }
  for (const question of state.questions) {
    sources.push({
      id: question.id,
      texts: [question.label, ...textsOf(question.simple)],
    });
  }
  for (const decision of state.decisions) {
    // The title shows in both views. Without plain text the row shows the
    // technical `explain` in Simple view too, so it counts as Simple text.
    sources.push({
      id: decision.id,
      texts: [
        decision.title,
        ...(decision.simple === undefined
          ? [decision.explain]
          : textsOf(decision.simple)),
      ],
    });
    for (const option of decision.options) {
      sources.push({
        id: `${decision.id}/${option.id}`,
        texts: [
          option.simple?.label ?? option.label,
          option.simple?.meaning ?? option.description,
        ],
      });
    }
  }
  return sources;
}

/** Whole word or phrase, any case; a plural `s` or `es` still counts. */
function termPattern(term: string): RegExp {
  const body = term
    .trim()
    .split(/\s+/)
    .map((word) => word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
    .join('\\s+');
  return new RegExp(
    `(?<![\\p{L}\\p{N}])${body}(?:e?s)?(?![\\p{L}\\p{N}])`,
    'iu',
  );
}

/**
 * One row per term of `termList` that a Simple text uses, in list order.
 * A term is `glossary` when `state.terms` has an entry with the same text
 * (case-insensitive), else `missing`.
 */
export function listSimpleViewTerms(
  state: ProjectState,
  termList: readonly string[] = TECHNICAL_TERM_LIST,
): SimpleViewTermRow[] {
  const glossary = new Set(
    (state.terms ?? []).map((entry) => entry.term.trim().toLowerCase()),
  );
  const sources = simpleSources(state);
  const rows: SimpleViewTermRow[] = [];
  for (const term of termList) {
    const pattern = termPattern(term);
    const usedIn = sources
      .filter((source) => source.texts.some((text) => pattern.test(text)))
      .map((source) => source.id);
    if (usedIn.length === 0) continue;
    rows.push({
      term,
      where: glossary.has(term.trim().toLowerCase()) ? 'glossary' : 'missing',
      usedIn,
    });
  }
  return rows;
}
