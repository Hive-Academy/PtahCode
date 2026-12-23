import type {
  ProjectDecision,
  ProjectFact,
  ProjectState,
} from '../types/project-state.types';

const PICK_PATH = 'Ptah does not suggest a path. Pick one of the three paths.';

type NamedPlatform = 'supabase' | 'convex';

function namedPlatform(
  facts: readonly ProjectFact[],
): NamedPlatform | undefined {
  const names = new Set<NamedPlatform>();
  for (const fact of facts) {
    if (fact.source !== 'user' || fact.id === 'name') continue;
    switch (fact.value?.trim().toLowerCase()) {
      case 'convex':
      case 'convex.dev':
        names.add('convex');
        break;
      case 'supabase':
      case 'supabase.com':
        names.add('supabase');
        break;
    }
  }
  return names.size === 1 ? [...names][0] : undefined;
}

function namedCopy(platform: NamedPlatform): string {
  const label = platform === 'supabase' ? 'Supabase' : 'Convex';
  return `You named ${label}. Pick a path to confirm your choice.`;
}

// Recognize persisted host wording without running the retired scoring rule.
function hostCopy(text: string): boolean {
  return (
    text === PICK_PATH ||
    text === namedCopy('supabase') ||
    text === namedCopy('convex') ||
    /^You named (?:Supabase|Convex)(?: and (?:Supabase|Convex))?\. Ptah does not suggest another build path next to that\. Check that this is what you want before you answer\.$/.test(
      text,
    ) ||
    /^Not enough facts yet to suggest a path\.(?: Pick one of the three paths\.)?(?: No clear leader among the three paths\.)?(?: Still missing: [^.]+\.)?$/.test(
      text,
    ) ||
    /^Ptah suggests (?:Supabase|Convex|a custom build), from your facts\. This is a suggestion and an estimate, not an answer\.(?: (?:You said|You expect|This kind of product has) [^.:]+: (?:Supabase|Convex|A custom build) fits\.)+(?: Still missing: [^.]+\.)?$/.test(
      text,
    )
  );
}

function refreshDecision(
  decision: ProjectDecision,
  name?: NamedPlatform,
  previous?: ProjectDecision,
): ProjectDecision {
  if (decision.kind !== 'build-path') return decision;
  const options = decision.options.some(
    (option) => option.recommended !== undefined,
  )
    ? decision.options.map(({ recommended: _mark, ...option }) => option)
    : decision.options;
  // A click records the answer. Clearing a legacy flag must never rewrite it.
  if (
    decision.status !== 'open' ||
    decision.answer !== undefined ||
    decision.source === 'user'
  ) {
    return options === decision.options ? decision : { ...decision, options };
  }
  const optionsChanged =
    previous &&
    (previous.options.length !== decision.options.length ||
      previous.options.some(
        (option, index) => option.id !== decision.options[index].id,
      ));
  const copy =
    name && decision.options.some((option) => option.id === name)
      ? namedCopy(name)
      : PICK_PATH;
  const refreshedText = (text?: string) =>
    optionsChanged || !text?.trim() || hostCopy(text.trim()) ? copy : text;
  const next = {
    ...decision,
    explain: refreshedText(decision.explain),
    options,
    simple: {
      what: decision.title,
      ...decision.simple,
      meaning: refreshedText(decision.simple?.meaning ?? decision.explain),
      why: refreshedText(decision.simple?.why),
    },
  };
  return JSON.stringify(next) === JSON.stringify(decision) ? decision : next;
}

/** Keep every unanswered build path open for a click, including on older states. */
export function refreshBuildPathSuggestionForState(
  state: ProjectState,
  previous?: ProjectState,
): ProjectState {
  const name = namedPlatform(state.facts);
  const decisions = state.decisions.map((decision) =>
    refreshDecision(
      decision,
      name,
      previous?.decisions.find(
        (item) => item.id === decision.id && item.kind === 'build-path',
      ),
    ),
  );
  return decisions.every((decision, i) => decision === state.decisions[i])
    ? state
    : { ...state, decisions };
}
