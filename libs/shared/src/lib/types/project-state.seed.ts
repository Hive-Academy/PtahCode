/**
 * Seed state for a new project: what the user already said, written to
 * `.ptah/project-state.json` before the agent's first turn. Pure; the caller
 * passes `now` and `newId`. Exported through `@ptah-extension/shared/schemas`
 * only.
 */

import {
  ProjectStateSchema,
  toProjectStateIssues,
} from './project-state.schemas';
import {
  PROJECT_STATE_LIMITS,
  PROJECT_STATE_SCHEMA_VERSION,
} from './project-state.types';
import type {
  ProjectFact,
  ProjectState,
  ProjectStateIssue,
} from './project-state.types';
import type {
  NewProjectAudience,
  NewProjectIntake,
} from './rpc/rpc-harness.types';

export type ProjectStateSeedResult =
  | { kind: 'ok'; state: ProjectState }
  | { kind: 'invalid'; issues: ProjectStateIssue[] };

/** First stage shown on the page; the agent moves it on. */
export const PROJECT_STATE_SEED_STAGE = {
  index: 1,
  total: 4,
  label: 'Understanding your idea',
} as const;

const AUDIENCE_LABELS: Record<Exclude<NewProjectAudience, 'unsure'>, string> = {
  b2b: 'Businesses',
  b2c: 'Consumers',
  internal: 'An internal team',
};

function clamp(text: string): string {
  const { maxText } = PROJECT_STATE_LIMITS;
  return text.length <= maxText ? text : `${text.slice(0, maxText - 1)}…`;
}

function userFact(id: string, label: string, value: string): ProjectFact {
  return { id, label, value: clamp(value), source: 'user' };
}

function unknownFact(id: string, label: string, why?: string): ProjectFact {
  return {
    id,
    label,
    value: null,
    source: 'unknown',
    ...(why === undefined ? {} : { why }),
  };
}

/** Facts for an intake that did not come from the text screen: the classic form. */
function classicFacts(intake: NewProjectIntake): ProjectFact[] {
  const facts = [userFact('what', 'What you are building', intake.what)];
  const audience = intake.audience;
  facts.push(
    audience === undefined || audience === 'unsure'
      ? unknownFact('audience', 'Who it is for')
      : userFact('audience', 'Who it is for', AUDIENCE_LABELS[audience]),
  );
  if (intake.constraints !== undefined && intake.constraints !== '') {
    facts.push(
      userFact('constraints', 'Must-haves and limits', intake.constraints),
    );
  }
  if (intake.platform !== undefined) {
    facts.push(userFact('platform', 'Platform', intake.platform));
  }
  if (intake.stack !== undefined) {
    facts.push(
      userFact(
        'stack',
        'Tech stack',
        intake.stack === 'other'
          ? (intake.stackOther ?? 'Other')
          : intake.stack === 'recommend'
            ? 'Let Ptah recommend'
            : intake.stack,
      ),
    );
  }
  return facts;
}

/**
 * Build the first `ProjectState`. A new `stateId` is minted on every call.
 * `gate.briefConfirmed` is true: the user pressed "Looks right, start".
 * Unknown facts stay `null`; nothing is filled in on the user's behalf.
 */
export function buildSeedProjectState(
  intake: NewProjectIntake,
  now: string,
  newId: () => string,
): ProjectStateSeedResult {
  const stated: ProjectFact[] = intake.facts ?? classicFacts(intake);
  const seen = new Set(stated.map((fact) => fact.id));
  const facts = [...stated];
  for (const item of intake.unknown ?? []) {
    if (seen.has(item.id)) continue;
    seen.add(item.id);
    facts.push(unknownFact(item.id, item.label, item.why));
  }
  const candidate: ProjectState = {
    schemaVersion: PROJECT_STATE_SCHEMA_VERSION,
    stateId: newId(),
    revision: 1,
    updatedAt: now,
    stage: { ...PROJECT_STATE_SEED_STAGE },
    status: 'working',
    ...(intake.blueprint === undefined ? {} : { blueprint: intake.blueprint }),
    facts,
    groups: intake.groups ?? [],
    parts: [],
    decisions: [],
    questions: [],
    roadmap: [],
    gate: { briefConfirmed: true, created: false },
  };
  const checked = ProjectStateSchema.safeParse(candidate);
  return checked.success
    ? { kind: 'ok', state: checked.data }
    : { kind: 'invalid', issues: toProjectStateIssues(checked.error) };
}
