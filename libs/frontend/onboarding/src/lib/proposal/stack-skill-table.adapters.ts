import type {
  SkillJudgeCandidate,
  SkillJudgeItem,
  SkillJudgeStageRecord,
  SkillRecommendation,
  SkillShEntry,
  StackSummaryItem,
} from '@ptah-extension/shared';
import {
  canonicalCandidateId,
  compareSkillsByInstallsDesc,
  skillSelectionKey,
  splitStackEvidence,
  type JudgeItemRowView,
  type StackCoverageItem,
  type StackCoverageVerdict,
} from './stack-coverage';

export interface SkillCandidateView {
  readonly candidateId: string;
  readonly selectionKey: string;
  readonly name: string;
  readonly repo: string;
  readonly skillId: string;
  readonly fullId: string;
  readonly installs: number | null;
  readonly outcome:
    'chosen' | 'rejected' | 'manual' | 'recommended' | 'none' | 'not-judged';
  readonly stage: SkillJudgeStageRecord['stage'] | null;
  readonly reason: string | null;
  readonly covers: readonly string[] | null;
  readonly rawEvidence: string | null;
  readonly url: string | null;
  readonly installed: boolean;
  readonly description: string;
  readonly matchedByName: boolean;
}

export interface StackSkillRowView {
  readonly itemId: string;
  readonly name: string;
  readonly kind: StackSummaryItem['kind'];
  readonly version: string | null;
  readonly evidence: string;
  readonly verdicts: readonly Exclude<
    StackCoverageVerdict,
    'install-and-build'
  >[];
  readonly primary: SkillCandidateView | null;
  readonly extraChosen: number;
  readonly coverage:
    | 'covered'
    | 'available'
    | 'unmatched'
    | 'search-failed'
    | 'build'
    | 'not-needed';
  readonly registry: SkillJudgeItem['registry'] | null;
  readonly selectedCount: number;
  readonly totalCount: number;
  readonly originalSearchFailed: boolean;
  readonly rationale: {
    readonly stage: SkillJudgeStageRecord['stage'];
    readonly text: string;
  } | null;
  readonly candidates: readonly SkillCandidateView[];
  readonly proposalIds: readonly string[];
  readonly searchFailed?: string;
  readonly notJudgedReason?: string;
}

export function safeSkillUrl(value: string | null | undefined): string | null {
  try {
    const url = new URL(value ?? '');
    return url.protocol === 'https:' ? url.href : null;
  } catch {
    // degradation-audit: optional-capability - a missing or malformed URL is
    // the normal state for a skill with no source link; null just means the
    // UI renders no link.
    return null;
  }
}

function modelReason(
  stage: SkillCandidateView['stage'],
  reason: string | null | undefined,
): string | null {
  const text = reason?.trim();
  if (!text) return null;
  if (!stage) return text;
  return `${stage === 'decision' ? 'Decision model' : 'Normal model'}: ${text}`;
}

/** Map a registry entry, including entries returned by a manual search. */
export function toRegistryCandidateView(
  skill: SkillShEntry,
  outcome: SkillCandidateView['outcome'] = 'manual',
  selectionKey = skillSelectionKey(skill),
): SkillCandidateView {
  return {
    candidateId: canonicalCandidateId(skill),
    selectionKey,
    name: skill.name,
    repo: skill.source,
    skillId: skill.skillId,
    fullId: skill.id?.trim() || skillSelectionKey(skill),
    installs:
      Number.isFinite(skill.installs) && skill.installs >= 0
        ? skill.installs
        : null,
    outcome,
    stage: null,
    reason: null,
    covers: null,
    rawEvidence: null,
    url: safeSkillUrl(skill.url),
    installed: skill.isInstalled,
    description: skill.description,
    matchedByName: false,
  };
}

export function toRecommendationCandidateViews(
  recommendations: readonly SkillRecommendation[],
  detectedItems: readonly Pick<
    StackSummaryItem,
    'name' | 'kind' | 'evidence'
  >[] = [],
): SkillCandidateView[] {
  // splitStackEvidence only reads the name, but accepts complete stack items.
  const items = detectedItems.map((item) => ({
    ...item,
    sourcePhase: '',
  }));
  const byId = new Map<string, SkillCandidateView>();
  const ranked = [...recommendations].sort((a, b) =>
    compareSkillsByInstallsDesc(a.skill, b.skill),
  );
  for (const recommendation of ranked) {
    const candidate = toRegistryCandidateView(
      recommendation.skill,
      'recommended',
    );
    const { coveredItems, rawEvidence } = splitStackEvidence(
      recommendation.evidence,
      items,
    );
    const existing = byId.get(candidate.candidateId);
    const covers = [...new Set([...(existing?.covers ?? []), ...coveredItems])];
    const stage =
      recommendation.rankedBy === 'decision-model'
        ? 'decision'
        : recommendation.rankedBy === 'session-model'
          ? 'normal'
          : null;
    const reason = modelReason(stage, recommendation.reason);
    byId.set(candidate.candidateId, {
      ...(existing ?? candidate),
      stage: existing?.reason
        ? existing.stage
        : reason
          ? stage
          : (existing?.stage ?? stage),
      reason: existing?.reason ?? reason,
      covers: covers.length ? covers : null,
      rawEvidence: existing?.rawEvidence ?? rawEvidence,
    });
  }
  return [...byId.values()];
}

export function compareSkillCandidates(
  a: SkillCandidateView,
  b: SkillCandidateView,
): number {
  return (
    Number(b.outcome === 'chosen') - Number(a.outcome === 'chosen') ||
    (b.installs ?? 0) - (a.installs ?? 0) ||
    a.skillId.localeCompare(b.skillId) ||
    a.repo.localeCompare(b.repo) ||
    a.name.localeCompare(b.name) ||
    a.candidateId.localeCompare(b.candidateId)
  );
}

function coverageState(
  state: StackCoverageItem['state'],
  verdict?: StackCoverageVerdict,
): StackSkillRowView['coverage'] {
  if (state === 'failed') return 'search-failed';
  if (state !== 'none') return state;
  if (verdict === 'build') return 'build';
  if (verdict === 'no-skill') return 'not-needed';
  return 'unmatched';
}

export function toJudgedRowViews(
  itemRows: readonly JudgeItemRowView[],
  visibleItemRows: readonly JudgeItemRowView[],
  stackCoverage: readonly StackCoverageItem[],
  candidatesById: ReadonlyMap<string, SkillJudgeCandidate>,
  selectionKeys?: ReadonlyMap<string, string>,
): StackSkillRowView[] {
  const coverageById = new Map(
    stackCoverage.map((item) => [item.itemId, item]),
  );
  const visibleIds = new Set(visibleItemRows.map((row) => row.itemId));
  const coversByCandidate = new Map<string, Set<string>>();

  for (const row of itemRows) {
    for (const outcome of row.installOutcomes) {
      const id = canonicalCandidateId(outcome.candidateId);
      const covers = coversByCandidate.get(id) ?? new Set<string>();
      covers.add(row.item.name);
      coversByCandidate.set(id, covers);
    }
  }

  return itemRows
    .filter((row) => visibleIds.has(row.itemId))
    .map((row) => {
      const facts = coverageById.get(row.itemId);
      const verdict = facts?.verdict ?? row.verdict;
      const installs = new Map(
        row.installOutcomes.map((entry) => [
          canonicalCandidateId(entry.candidateId),
          entry,
        ]),
      );
      const candidates = new Map<string, SkillCandidateView>();
      for (const entry of row.candidates) {
        const { skill, selectionKey } = entry.candidate;
        const candidateId = canonicalCandidateId(entry.candidate.candidateId);
        const install = installs.get(candidateId);
        const outcome = install
          ? 'chosen'
          : entry.rejection
            ? 'rejected'
            : verdict === 'not-judged'
              ? 'not-judged'
              : 'none';
        const stage = install?.stage ?? entry.rejection?.stage ?? null;
        const covers = coversByCandidate.get(candidateId);
        candidates.set(candidateId, {
          ...toRegistryCandidateView(skill, outcome, selectionKey),
          candidateId,
          stage,
          reason: modelReason(
            stage,
            install?.reason ?? entry.rejection?.reason,
          ),
          covers: covers?.size ? [...covers] : null,
        });
      }
      for (const [candidateId, install] of installs) {
        if (candidates.has(candidateId)) continue;
        const candidate = candidatesById.get(candidateId);
        if (!candidate) continue;
        const covers = coversByCandidate.get(candidateId);
        candidates.set(candidateId, {
          ...toRegistryCandidateView(
            candidate.skill,
            'chosen',
            candidate.selectionKey,
          ),
          candidateId,
          stage: install.stage,
          reason: modelReason(install.stage, install.reason),
          covers: covers ? [...covers] : null,
        });
      }
      for (const skill of row.manualCandidates) {
        const id = canonicalCandidateId(skill);
        if (!candidates.has(id)) {
          candidates.set(
            id,
            toRegistryCandidateView(skill, 'manual', selectionKeys?.get(id)),
          );
        }
      }

      const sorted = [...candidates.values()].sort(compareSkillCandidates);
      const chosen = sorted.filter(
        (candidate) => candidate.outcome === 'chosen',
      );
      const firstOutcome =
        installs.get(chosen[0]?.candidateId) ?? row.outcomes[0];
      const originalSearchFailed =
        facts?.originalSearchFailed ?? row.originalSearchFailed;
      const state =
        facts?.state ??
        (row.covered
          ? 'covered'
          : originalSearchFailed
            ? 'failed'
            : sorted.length
              ? 'available'
              : 'none');

      return {
        itemId: row.itemId,
        name: row.item.name,
        kind: row.item.kind,
        version: null,
        evidence: facts?.evidence ?? row.item.evidence,
        verdicts:
          verdict === 'install-and-build' ? ['install', 'build'] : [verdict],
        primary:
          chosen[0] ?? (verdict === 'not-judged' ? (sorted[0] ?? null) : null),
        extraChosen: Math.max(0, chosen.length - 1),
        coverage: coverageState(state, verdict),
        registry: facts?.registry ?? row.registry,
        selectedCount: facts?.selectedCount ?? row.selectedCandidateIds.size,
        totalCount: facts?.totalCount ?? sorted.length,
        originalSearchFailed,
        rationale: firstOutcome
          ? { stage: firstOutcome.stage, text: firstOutcome.reason }
          : null,
        candidates: sorted,
        proposalIds: row.buildOutcomes.map((entry) => entry.proposalId),
        ...(originalSearchFailed
          ? {
              searchFailed:
                row.registryFailure?.reason ??
                'Registry search failed for this item.',
            }
          : {}),
        ...(verdict === 'not-judged'
          ? { notJudgedReason: 'The AI did not judge this item.' }
          : {}),
      };
    });
}

export function toUnjudgedRowViews(
  coverage: readonly StackCoverageItem[],
  recommendations: readonly SkillRecommendation[] = [],
  failures: readonly { item: string; reason: string }[] = [],
): StackSkillRowView[] {
  const byName = new Map<string, SkillCandidateView[]>();
  for (const candidate of toRecommendationCandidateViews(
    recommendations,
    coverage,
  )) {
    const matched = { ...candidate, matchedByName: true };
    for (const name of candidate.covers ?? []) {
      const entries = byName.get(name) ?? [];
      entries.push(matched);
      byName.set(name, entries);
    }
  }
  const failuresByName = new Map(
    failures.map(({ item, reason }) => [item.trim().toLowerCase(), reason]),
  );
  return coverage.map((item) => {
    const originalSearchFailed =
      item.originalSearchFailed ?? item.state === 'failed';
    return {
      itemId: `${item.kind}:${item.name}`,
      name: item.name,
      kind: item.kind,
      version: null,
      evidence: item.evidence,
      verdicts: [],
      primary: null,
      extraChosen: 0,
      coverage: coverageState(item.state),
      registry: null,
      selectedCount: item.selectedCount,
      totalCount: item.totalCount,
      originalSearchFailed,
      rationale: null,
      candidates: byName.get(item.name) ?? [],
      proposalIds: [],
      ...(originalSearchFailed
        ? {
            searchFailed:
              failuresByName.get(item.name.trim().toLowerCase()) ??
              'Registry search failed for this item.',
          }
        : {}),
    };
  });
}
