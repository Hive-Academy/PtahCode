import type { TASK_TYPES } from '@ptah-extension/shared';
import type { DEPTHS } from '../contracts/route-decide-args.schema';

/**
 * Deterministic host classifier (R30). Ports the keyword precedence and depth table of
 * `.claude/skills/orchestration/SKILL.md:14-44` so the host can answer task type and depth
 * when the decision model gives no confident answer. Pure: no I/O, no clock, no randomness.
 */
export type RuleTaskType = (typeof TASK_TYPES)[number];
export type RuleDepth = (typeof DEPTHS)[number];

export interface RuleMentionCounts {
  readonly files?: number | null;
  readonly libraries?: number | null;
}

export interface RuleClassification {
  readonly engineering: 'yes' | 'no';
  /** null exactly when engineering === 'no'. */
  readonly taskType: RuleTaskType | null;
  /** null exactly when engineering === 'no'. */
  readonly depth: RuleDepth | null;
  /** null = no row matched (broader-flow fallback or non-engineering text). */
  readonly matchedKeyword: string | null;
  readonly source: 'rules';
}

interface TypeRule {
  readonly type: RuleTaskType;
  readonly words: readonly string[];
}

/** Keyword rows in skill precedence order: the first row with a match wins. */
export const TYPE_RULES = [
  { type: 'SAAS_INIT', words: ['new saas', 'multi-tenant', 'multitenant', 'scaffold workspace'] },
  {
    type: 'DEVOPS',
    words: ['ci/cd', 'pipeline', 'pipelines', 'docker', 'kubernetes', 'k8s', 'deploy', 'deploys', 'deployed', 'deploying', 'deployment'],
  },
  { type: 'CREATIVE', words: ['landing page', 'marketing', 'brand', 'branding', 'visual', 'visuals'] },
  {
    type: 'FEATURE',
    words: ['implement', 'implements', 'implementing', 'implementation', 'add', 'adds', 'added', 'adding', 'create', 'creates', 'creating', 'build', 'builds', 'building'],
  },
  { type: 'BUGFIX', words: ['fix', 'fixes', 'fixed', 'fixing', 'bug', 'bugs', 'error', 'errors', 'issue', 'issues', 'crash', 'crashes'] },
  { type: 'REFACTORING', words: ['refactor', 'refactors', 'refactoring', 'improve', 'improves', 'improving', 'optimize', 'optimise', 'optimizing'] },
  { type: 'DOCUMENTATION', words: ['document', 'documents', 'documented', 'documentation', 'readme', 'guide', 'guides'] },
  { type: 'RESEARCH', words: ['research', 'investigate', 'investigating', 'analyze', 'analyse', 'analysis'] },
] as const satisfies readonly TypeRule[];

/** No row matched on an engineering turn: SKILL.md:28-29 "none fits -> pick the broader flow". */
export const FALLBACK_TYPE: RuleTaskType = 'FEATURE';

/**
 * Depth when no file/library count decides (SKILL.md:31-35: new features/unclear -> Full,
 * refactoring/known -> Partial, simple fixes -> Minimal).
 */
export const DEFAULT_DEPTH: Readonly<Record<RuleTaskType, RuleDepth>> = {
  SAAS_INIT: 'Full',
  CREATIVE: 'Full',
  FEATURE: 'Full',
  DEVOPS: 'Partial',
  REFACTORING: 'Partial',
  DOCUMENTATION: 'Partial',
  RESEARCH: 'Partial',
  BUGFIX: 'Minimal',
};

const ENGINEERING_NOUNS = [
  'code', 'repo', 'host', 'api', 'rpc', 'test', 'tests', 'spec', 'component', 'service', 'library',
  'module', 'function', 'endpoint', 'config', 'schema', 'routing', 'lane', 'lanes', 'model', 'ui',
] as const;

const QUESTION_START = /^(?:what|why|how|who|when|where|which|is|are|does|do|can|could|should)\b/i;
const FILE_TOKEN = /(?<![\w./-])[\w./-]+\.(?:ts|tsx|js|mjs|json|md|html|scss|css|py|yml|yaml)\b/gi;
const LIBRARY_PREFIX = /(?<![\w./-])(?:libs\/[\w-]+\/[\w-]+|apps\/[\w-]+)/gi;
const SNAKE_CASE = /\b[a-z0-9]+(?:_[a-z0-9]+)+\b/i;
const CAMEL_CASE = /\b[a-z]+[A-Z][A-Za-z0-9]*\b/;
const BACKTICK_SPAN = /`[^`]+`/;
const NESTED_PATH = /(?<![\w./-])[\w.-]+(?:\/[\w.-]+){2,}/;

/** Whole-word, case-insensitive matcher; spaces inside a phrase match any whitespace run. */
function wordPattern(word: string): RegExp {
  const escaped = word
    .split(/\s+/)
    .map((part) => part.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&'))
    .join('\\s+');
  return new RegExp(`(?<![\\w])${escaped}(?![\\w])`, 'i');
}

const COMPILED_TYPE_RULES: ReadonlyArray<{ readonly type: RuleTaskType; readonly words: ReadonlyArray<{ readonly word: string; readonly pattern: RegExp }> }> =
  TYPE_RULES.map((rule) => ({ type: rule.type, words: rule.words.map((word) => ({ word, pattern: wordPattern(word) })) }));

const COMPILED_NOUNS: readonly RegExp[] = ENGINEERING_NOUNS.map(wordPattern);

function matchType(text: string): { readonly type: RuleTaskType; readonly keyword: string } | null {
  for (const rule of COMPILED_TYPE_RULES) {
    const hit = rule.words.find((entry) => entry.pattern.test(text));
    if (hit) return { type: rule.type, keyword: hit.word };
  }
  return null;
}

function distinctMatches(text: string, pattern: RegExp): number {
  const found = new Set<string>();
  for (const match of text.matchAll(pattern)) found.add(match[0].toLowerCase());
  return found.size;
}

/** A supplied finite, non-negative count wins; otherwise the count derived from the text. */
function resolveCount(supplied: number | null | undefined, derived: () => number): number {
  return typeof supplied === 'number' && Number.isFinite(supplied) && supplied >= 0 ? supplied : derived();
}

function isQuestion(trimmed: string): boolean {
  return trimmed.endsWith('?') || QUESTION_START.test(trimmed);
}

function hasCodeToken(text: string): boolean {
  return SNAKE_CASE.test(text) || CAMEL_CASE.test(text) || BACKTICK_SPAN.test(text) || NESTED_PATH.test(text);
}

function hasEngineeringNoun(text: string): boolean {
  return COMPILED_NOUNS.some((pattern) => pattern.test(text));
}

function pickDepth(type: RuleTaskType, files: number, libraries: number): RuleDepth {
  if (libraries >= 2 || files >= 5) return 'Full';
  if (files >= 2) return 'Partial';
  if (files === 1) return 'Minimal';
  return DEFAULT_DEPTH[type];
}

/** Classifies turn text by the ported skill rules. The same input always gives the same output. */
export function classifyByRules(text: string, counts?: RuleMentionCounts): RuleClassification {
  const trimmed = text.trim();
  const matched = matchType(trimmed);
  const files = resolveCount(counts?.files, () => distinctMatches(trimmed, FILE_TOKEN));
  const libraries = resolveCount(counts?.libraries, () => distinctMatches(trimmed, LIBRARY_PREFIX));

  const engineering =
    matched !== null ||
    files > 0 ||
    libraries > 0 ||
    (trimmed.length > 0 && !isQuestion(trimmed) && (hasCodeToken(trimmed) || hasEngineeringNoun(trimmed)));

  if (!engineering) {
    return { engineering: 'no', taskType: null, depth: null, matchedKeyword: null, source: 'rules' };
  }

  const taskType = matched?.type ?? FALLBACK_TYPE;
  return {
    engineering: 'yes',
    taskType,
    depth: pickDepth(taskType, files, libraries),
    matchedKeyword: matched?.keyword ?? null,
    source: 'rules',
  };
}
