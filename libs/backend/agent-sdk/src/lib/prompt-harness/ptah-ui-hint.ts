/** The closing fence must end its line, so text after the sample starts a new one. */
const LINE_FORMAT_GUIDANCE = `ptah-ui is a line format, not JSON:
\`\`\`ptah-ui
title Checks
list $tests
\`\`\``;

/**
 * Compact, on-demand pointer for Electron coding sessions. The skill carries
 * the normative grammar and examples. This prompt names the `display [id]`
 * target, the id-update rule, every host source, and the report-versus-compact
 * choice. The report sentence does not fit the old 100-token cap
 * (TASK_2026_623 R8.1); the spec pins the new ceiling.
 *
 * Codex chat must not use {@link PTAH_UI_HINT}: it has no skill instruction
 * source, and a load sentence makes the model search the filesystem.
 * {@link PTAH_UI_HINT_CODEX} still states the HTML publish rule inline.
 */
const PTAH_UI_HINT_SHARED = `In Ptah Electron use \`\`\`ptah-ui for compact summaries, stats, changed files, tests or charts. \`\`\`ptah-ui display [id] opens the side panel. Reuse the id to update in place. Reference $diff $tests $usage $agents $limits. The host supplies values. Never type them. For reports, dashboards or visual views, publish one self-contained HTML page via ptah_artifact_publish and describe it in one sentence. Blocks alone never suffice for reports. Also publish a page for more than 3 sections, 20 rows, 6 phases or 3 options, or for images. ${LINE_FORMAT_GUIDANCE}`;

const PTAH_UI_HINT_SKILL_SENTENCE =
  'Before the first block or page load ptah-surface-authoring and any available design skill (frontend-design, dataviz).';

export const PTAH_UI_HINT = `${PTAH_UI_HINT_SHARED}\n${PTAH_UI_HINT_SKILL_SENTENCE}`;

/** Same sentences as {@link PTAH_UI_HINT}, without a skill-file lookup. */
export const PTAH_UI_HINT_CODEX = PTAH_UI_HINT_SHARED;

export type SurfaceRequestKind = 'report' | 'compact';

export interface SurfaceRoute {
  readonly kind: SurfaceRequestKind;
  readonly guidance: string;
}

export interface SurfaceRouteOptions {
  /**
   * True when the host can load a skill file. False for Codex and any other
   * host whose prompt must not name a skill path.
   */
  readonly skillLookup: boolean;
}

const COMPACT_SURFACE_GUIDANCE =
  'Compact summary: use a ptah-ui block. Reference $diff $tests $usage $agents $limits; the host supplies the values.';

const REPORT_SURFACE_GUIDANCE_WITH_SKILLS =
  'Report or visual view: load the ptah-surface-authoring skill and any available design or data-visualization skill (frontend-design, dataviz). Publish one attractive self-contained HTML artifact with ptah_artifact_publish, then one sentence in chat. Do not answer with ptah-ui blocks alone.';

const REPORT_SURFACE_GUIDANCE_WITHOUT_SKILLS =
  'Report or visual view: publish one attractive self-contained HTML artifact with ptah_artifact_publish, then one sentence in chat. Do not answer with ptah-ui blocks alone.';

const VISUAL_REQUEST =
  /\bvisualize\b|\bwith\s+charts?\b|\b(?:visual|representational)\s+(?:view|page|report|overview|summary|representation)\b|\b(?:make|build|create|give|show|draw|generate|produce|prepare|send|render|do)\b.{0,60}\b(?:dashboards?|infographics?|visualizations?|visual\s+(?:view|page|report|overview|summary|representation)|representational\s+(?:view|page|report|overview|summary|representation)|overview\s+page|charts?|graphs?|plots?|diagrams?|(?:ui|visual|html|page)\s+prototype|prototype\s+(?:page|dashboard|ui)|html\s+(?:artifact|dashboard|report|page))\b|\b(?:a|an|the)\s+(?:charts?|graphs?|plots?|diagrams?|infographics?)\s+of\b|\bvisualization\s+with\b/i;

const REPORT_REQUEST =
  /\b(?:status|progress|task|tasks|work|activity|weekly|daily)\s+report\b|\breport\s+(?:of|on)\b|\b(?:send|give|show|make|build|publish|write|prepare|create)\s+(?:me\s+)?(?:a|an|the)\s+report\b|\ba\s+report\b/i;

const NOT_A_VISUAL_REPORT =
  /\b(?:bug|error|crash|incident|sentry)\s+report\b|\breport\s+(?:a|an|the|this)\s+(?:bug|error|issue|problem|crash)\b|\breport\s+on\s+(?:this\s+|the\s+|a\s+|an\s+)?(?:bug|error|issue|problem|crash)\b/i;

const REQUEST_TOKENS = /\b[\w-]+(?:\.[\w-]+)*\b/gi;
const VISUAL_NOUN =
  /^(?:charts?|graphs?|plots?|diagrams?|infographics?|dashboards?)$/i;
const CODE_WORD =
  /^(?:components?|source|files?|function|class|variable|module|test|spec|bug|types?|props?|hook|[\w-]+\.(?:tsx?|jsx?|html|css|scss))$/i;
const VISUAL_CODE_TOKEN =
  /\b(?:charts?|graphs?|plots?|diagrams?|infographics?|dashboards?)\.(?:[\w-]+\.)*(?:tsx?|jsx?|html|css|scss)\b/i;
const VISUAL_SUBJECT_LINK = /^(?:of|for|showing|about|on|with)$/i;
const VISUAL_SUBJECT_REQUEST =
  /\b(?:charts?|graphs?|plots?|diagrams?|infographics?|dashboards?)\s+(?:of|for|showing|about|on|with)\b/i;
const CODE_VERB =
  /^(?:(?:please|can you|could you|would you|will you|i want you to|i'd like you to)\s+)*(?:fix|refactor|rename|debug|test|lint|typecheck|implement|add\s+a\s+test|write\s+a\s+test|review\s+the\s+code)\b/i;

function hasCodeVisualNoun(text: string): boolean {
  if (VISUAL_CODE_TOKEN.test(text)) return true;
  const tokens = Array.from(text.matchAll(REQUEST_TOKENS), (match) => match[0]);
  return tokens.some(
    (token, index) =>
      VISUAL_NOUN.test(token) &&
      (CODE_WORD.test(tokens[index + 1] ?? '') ||
        (index + 2 < tokens.length &&
          !VISUAL_SUBJECT_LINK.test(tokens[index + 1]) &&
          CODE_WORD.test(tokens[index + 2]))),
  );
}

/**
 * Report and visual requests publish an HTML artifact. Compact recaps stay
 * on ptah-ui. A host without skill-file lookup gets the publish rule and
 * no skill name.
 */
export function routeSurfaceRequest(
  text: string,
  options: SurfaceRouteOptions,
): SurfaceRoute {
  const kind = classifySurfaceRequest(text);
  if (kind === 'compact') {
    return { kind, guidance: COMPACT_SURFACE_GUIDANCE };
  }
  return {
    kind,
    guidance: options.skillLookup
      ? REPORT_SURFACE_GUIDANCE_WITH_SKILLS
      : REPORT_SURFACE_GUIDANCE_WITHOUT_SKILLS,
  };
}

/**
 * Current-turn guidance for the Claude UserPromptSubmit hook. Compact
 * prompts add nothing. This host can load skill files.
 */
export function surfaceHookGuidance(prompt: string): string | null {
  const route = routeSurfaceRequest(prompt, { skillLookup: true });
  return route.kind === 'report' ? route.guidance : null;
}

function classifySurfaceRequest(text: string): SurfaceRequestKind {
  const value = text.trim();
  if (value.length === 0) return 'compact';
  if (CODE_VERB.test(value)) return 'compact';
  const visual =
    (VISUAL_REQUEST.test(value) || VISUAL_SUBJECT_REQUEST.test(value)) &&
    !hasCodeVisualNoun(value);
  if (NOT_A_VISUAL_REPORT.test(value) && !visual) return 'compact';
  if (visual || REPORT_REQUEST.test(value)) return 'report';
  return 'compact';
}
