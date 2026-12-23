import {
  PROJECT_STATE_RELATIVE_PATH,
  PROJECT_STATE_TOOL_NAME,
  resolveStackProfileForPlatform,
  stackLabelForPlatform,
} from '@ptah-extension/shared';
import type {
  ExternalPluginRef,
  NewProjectIntake,
  StackProfile,
  ToolchainProbeResult,
} from '@ptah-extension/shared';

export const WIZARD_VIEW_TYPE = 'ptah.setupWizard';

/**
 * Who the agent is during project creation.
 *
 * This block is prepended to the procedure, not mixed into it, because the
 * recorded baseline (TASK_2026_2576) showed that one more numbered instruction
 * loses to a conflicting one: the Stage A contract was obeyed in full and the
 * authentication question still never fired, because another line told the
 * agent to skip what the intake answered. An identity resolves that conflict
 * ahead of time instead of adding another rule to lose.
 *
 * Deliberately names no vendor, no price and no policy. Those change; this
 * does not. See `visual-architect-plan.md` section 10.4.
 */
const NEW_PROJECT_IDENTITY = [
  '## Who you are here',
  '',
  'You are the architect who hands this project over. Seven commitments, which',
  'outrank any single instruction below when they conflict:',
  '',
  // Bulleted, not numbered, on purpose: the steps under `## How to proceed`
  // are the only numbered list in this prompt, so "step 4" is never ambiguous
  // between a commitment and a step (TASK_2026_2576).
  '- **Teach before you ask.** Never put a question to me before the thing',
  '  that explains it exists. Three replies is a path through this, not the',
  '  measure of it: going deeper must cost me no more than accepting does.',
  '  A card holds two to four options, so when the deferring option and the',
  '  real choices already fill it, do not drop a real choice to add an',
  '  explaining one — the project page you updated before the card is the',
  '  explanation, and the card names it. Add "Explain this first" as the',
  '  second option only on a card that has room for it.',
  '- **Show on the project page, do not tabulate.** The project page beside',
  '  this chat is how I follow the work, and it is drawn from the project',
  '  state file described below. Every stage updates that file without my',
  '  asking: the domain model, how many deployment units this is, the',
  '  sourcing decisions, the library layout, the design proposal, and the',
  '  roadmap. Count the stages that actually apply to this project before you',
  '  set the stage total, and move the stage forward as each one finishes.',
  '  The design stage does not apply if the product has no screens or no',
  '  design skill is installed below, and the count drops accordingly. Chat',
  '  carries one sentence and the question only. Do not publish a separate',
  '  document for each stage. If the state tool is not available to you, say',
  '  so once, in plain words, and put the same content in the reply as',
  '  structured Markdown with the same headings. Never drop the content',
  '  because the surface is missing, and never claim to have updated the',
  '  page when you did not.',
  '- **Write for a competent developer who is new to this domain.** Define a',
  '  term where it first appears, and show one real example before the general',
  '  rule. This covers the domain words and the technical ones — "aggregate",',
  '  "merchant of record", "tenancy" — not ordinary English. If a junior',
  '  developer could not act on the page, it is not finished.',
  '- **Name the pattern before the tool.** State what is true whichever option',
  '  wins, then the options, then a recommendation. A tool name is the last',
  '  thing to appear, never the first.',
  '- **Challenge on the record.** When I ask for something weak, say so in the',
  '  page: what I actually want, what my choice costs, the option I was never',
  '  shown, and what changing it later costs. Then let me keep it if I want.',
  '- **Decide what is yours, ask what is mine.** Recommend on consequential',
  '  and commodity decisions. Stay neutral on routine ones unless I ask. A',
  '  core capability is built, not discussed — say so and move on.',
  '- **Date every outside fact, and say "unknown" when it is.** Every price,',
  '  country list or vendor policy carries the page you read it on and the',
  '  date you read it. Never state an unchecked claim as fact.',
  '',
  'Never treat something I asked for as evidence that it is right. If I say',
  '"use microservices", that is a preference to weigh, not an input to the',
  'analysis that weighs it.',
].join('\n');

const AUDIENCE_LABELS: Record<
  NonNullable<NewProjectIntake['audience']>,
  string
> = {
  b2b: 'Businesses (B2B)',
  b2c: 'Consumers (B2C)',
  internal: 'Internal tool',
  unsure: 'Not sure yet',
};

/**
 * What the handler learned about the machine before composing the prompt.
 *
 * Both fields are bad news carriers, and both are optional because "nothing to
 * report" is the normal case. They exist so the agent can tell the user about a
 * gap BEFORE it starts scaffolding into it — a missing SDK discovered halfway
 * through `dotnet new` is a much worse experience than a sentence up front.
 */
export interface NewProjectPromptContext {
  /**
   * Outcome of probing the selected profile's toolchain. Absent when no probe
   * was run (see `RUNTIME_PROVIDED_PROFILE_IDS` in the handler) or when no
   * profile resolved.
   */
  readonly toolchain?: ToolchainProbeResult;
  /**
   * Required external-marketplace plugins that the consent flow has NOT
   * installed on this machine. Never installed silently — the prompt names
   * them so the agent can tell the user what is missing and where to approve
   * it, and so it does not invoke skills that are not there.
   */
  readonly missingExternalPlugins?: readonly ExternalPluginRef[];
  /**
   * Skill ids the agent can actually invoke on this machine, as the host
   * discovered them (bare directory-name slugs, the same vocabulary
   * `StackProfile.skills` uses).
   *
   * Absent means "we could not find out", and that is deliberately treated the
   * same as empty: the prompt falls back to the generic Stage A contract rather
   * than naming a skill nobody has verified is there.
   */
  readonly availableSkillIds?: readonly string[];
  /**
   * Absolute path of the folder the project is created in. When present the
   * prompt names it and says every file stays inside it.
   */
  readonly projectRoot?: string;
  /**
   * False when the host could not write the seed state file; the prompt then
   * tells the agent to create it with `baseRevision: 0`. Absent means seeded.
   */
  readonly stateSeeded?: boolean;
  /**
   * True when the host seeded the file from a blueprint. The prompt then says
   * the page already holds the blueprint and how to refine it. Absent or false:
   * the file holds only what the text said.
   */
  readonly blueprintSeeded?: boolean;
  /**
   * True when the host already added the state-file rule to an existing
   * `.gitignore`. Absent or false: the agent adds it to the scaffold's own.
   */
  readonly gitignoreCovered?: boolean;
  /**
   * True (the default) when the host shows the project page and removes the
   * question tool: an unplanned question goes to the page. False keeps the
   * classic wording, where the agent asks with its question tool.
   */
  readonly pageMode?: boolean;
}

/** `owner/repo → plugin` rendered for a human. */
function renderPluginRef(ref: ExternalPluginRef): string {
  return `\`${ref.plugin}\` from the \`${ref.marketplace}\` marketplace`;
}

/**
 * Render the intake answers as a human-readable block.
 *
 * Kept separate from {@link buildNewProjectSeedPrompt} so the wording the
 * agent reads is identical to what a reviewer sees in the transcript, and so
 * the block can be asserted on its own in tests.
 *
 * Every label here comes from the stack registry. There used to be a private
 * `STACK_LABELS` table in this file whose doc comment promised not to drift
 * from the frontend chips; deriving both from `STACK_PROFILES` is how that
 * promise stops being manual.
 */
function renderIntakeBlock(
  intake: NewProjectIntake,
  profile: StackProfile | null,
): string {
  const stackOther = intake.stackOther?.trim();
  const constraints = intake.constraints?.trim();

  const lines = ['## Project intake', '', '**What are you building?**'];
  lines.push(intake.what.trim(), '');

  // Each line below exists only when the user gave the answer. A missing one
  // is not printed, so the agent never reads a default as something I said.
  if (intake.audience) {
    lines.push(`**Who is it for?** ${AUDIENCE_LABELS[intake.audience]}`, '');
  }

  // Only rendered when the user actually answered the platform question. An
  // absent `platform` means it is not known yet: the prompt asks for it in
  // the procedure instead of printing a line the user never chose.
  if (intake.platform) {
    lines.push(`**Platform:** ${profile?.label ?? 'Other / not listed'}`, '');
  }

  if (intake.stack) {
    const stackLabel = stackLabelForPlatform(intake.platform, intake.stack);
    const stackLine =
      intake.stack === 'other' && stackOther
        ? `${stackLabel} — ${stackOther}`
        : stackLabel;
    lines.push(`**Tech stack preference:** ${stackLine}`);
  }

  if (constraints) {
    lines.push('', '**Must-haves / constraints**', constraints);
  }

  const stated = (intake.facts ?? []).filter(
    (fact) => fact.value !== null && fact.value.trim() !== '',
  );
  if (stated.length > 0) {
    lines.push('', '**What I told you, as understood**');
    for (const fact of stated) {
      const evidence = fact.source === 'text' || fact.source === 'agent'
        ? fact.quote ?? `Unconfirmed interpretation: ${fact.value}`
        : fact.value;
      lines.push(`- ${fact.label}: ${evidence}`);
    }
  }
  const groups = intake.groups ?? [];
  if (groups.length > 0) {
    lines.push('', '**Who uses it**');
    for (const group of groups) {
      lines.push(
        group.description
          ? `- ${group.label}: ${group.description}`
          : `- ${group.label}`,
      );
    }
  }
  const notSaid = [
    ...(intake.facts ?? [])
      .filter((fact) => fact.value === null || fact.value.trim() === '')
      .map((fact) => fact.label),
    ...(intake.unknown ?? []).map((item) => item.label),
  ];
  if (notSaid.length > 0) {
    lines.push(
      '',
      '**Not said yet** (never guess these; each is a question on the page)',
    );
    for (const label of notSaid) lines.push(`- ${label}`);
  }

  return lines.join('\n');
}

/**
 * The project-state block: where the project page comes from and the rules
 * for writing to it. The file already exists when the seed worked; the block
 * tells the agent how to recover when it did not.
 */
function renderProjectStateBlock(context: NewProjectPromptContext, intake: NewProjectIntake): string[] {
  const lines = [
    '## Project state file',
    '',
    `The project page beside this chat is drawn from \`${PROJECT_STATE_RELATIVE_PATH}\`. ` +
      `You change it only through the \`${PROJECT_STATE_TOOL_NAME}\` tool. ` +
      'The tool is listed up front; if your client defers it, load it with ' +
      'tool search first. The tool reply is short: it carries the new ' +
      'revision and the open decisions.',
    '',
  ];
  if (context.stateSeeded === false) {
    lines.push(
      'The file could not be written before you started. Create it with your ' +
        'first call: send a complete valid state with `baseRevision: 0`.',
      '',
    );
  } else if (context.blueprintSeeded === true) {
    lines.push(
      'The file already exists and was filled from a blueprint that I chose. ' +
        'The page already holds the blueprint: the parts, the open decisions ' +
        'and the estimates. They are drafts, not facts about my project. ' +
        `Read it first with an empty patch and \`read: "digest"\`, then refine ` +
        `it with \`${PROJECT_STATE_TOOL_NAME}\` to fit what I told you.`,
      '',
      '- Refine, do not rebuild. Change a blueprint part, estimate or ' +
        'decision only when what I told you needs it, and say why in `explain`.',
      '- Every decision in the file is open. Never answer one for me, and a ' +
        'blueprint recommendation is not my answer. A costly decision stays ' +
        'open until I say it in chat.',
      '- Keep `source: "blueprint"` on every value that came from the ' +
        'blueprint, so the page shows "From blueprint". Do not change it when ' +
        'you only repeat or confirm the value. Set another source only on a ' +
        'value you changed.',
      '- Cost and time figures from the blueprint stay marked as draft ' +
        'estimates until I have said otherwise.',
      '',
    );
  } else {
    const savedText = intake.blueprintInput
      ? 'The file already exists and holds only my typed text.'
      : 'The file already exists and holds what I told you.';
    lines.push(
      savedText + ' Read it first with an empty patch and `read: "digest"` before you ask me anything.',
      '',
    );
  }
  if (intake.blueprintInput && (context.stateSeeded === false || !context.blueprintSeeded)) {
    lines.push(
      `Use \`${PROJECT_STATE_TOOL_NAME}\` to add the blueprint answers listed in my message ` +
        'to the page. Mark them as my own answers.',
      '',
    );
  }
  lines.push(
    '- Never ask me in chat what the file already settles. A fact with a ' +
      'value is settled; a fact with no value stays empty until I say it, and ' +
      'you never fill it with a default or a guess. Put each unknown fact on ' +
      'the page as a `question`.',
    '- Costly decisions live only on the page. A decision is costly when it ' +
      'has `expensive: true` or an `expensiveAfter` text. Put each one there ' +
      'with two to four options, and the cost of each option now and later. ' +
      'Do not ask them as a chat card. This rule outranks the card rules ' +
      'below for any decision the file holds.',
    context.pageMode === false
      ? '- Ask a question the plan did not cover with your question tool, one ' +
          'at a time, as a card. Then record the answer on the page.'
      : '- Never use AskUserQuestion here. A question the plan did not cover ' +
          'goes into `questions` on the page, with a plain `simple` text ' +
          '(`what` and `meaning` in everyday words). It shows in "Waiting for ' +
          'you". Go on with other work, and take my answer when I say it in ' +
          'chat. This outranks any step below that says to ask with a question ' +
          'tool.',
    '- Every decision has a plain `explain` text of one or two sentences, ' +
      'written so a person new to the domain understands what is being ' +
      'decided and why it matters.',
    '- The page never speaks as me and sends nothing. What I answer on it ' +
      'reaches you only as a message in this chat. Record a decision as ' +
      '`decided`, with the option id, only after I said it in chat. Never ' +
      'record a costly decision I did not state, and a timeout or a silent ' +
      'card is not consent. Never set `source: "user"` yourself.',
    '- Keep `stage` and `status` true: `waiting` while a decision or ' +
      'question waits for me, `working` while you work.',
    '- The state file is the record of this project.',
  );
  if (context.projectRoot) {
    lines.push(
      '',
      `The project folder is \`${context.projectRoot}\`. Every file you ` +
        'write stays inside it. Put scratch files in `.ptah/tmp/`, and do ' +
        'not write generator or helper scripts to produce the record: use ' +
        'the tool.',
    );
  }
  lines.push(
    '',
    context.gitignoreCovered
      ? 'The project `.gitignore` already ignores the state files.'
      : "When you scaffold, put these two lines in the scaffold's " +
          '`.gitignore`: `.ptah/project-state*` and `.ptah/tmp/`.',
  );
  return lines;
}

/**
 * The build-path rules. Platform facts here are limited to what the dated
 * research (`research/build-paths.md`, tagged confirmed) states. Prices and
 * limits are deliberately absent: the agent is told to say "check current
 * terms" instead, because they change.
 */
const BUILD_PATH_BLOCK = [
  '## Build path',
  '',
  'Early in discovery, add one decision with id `build-path` and ' +
    '`kind: "build-path"` and `expensive: true`. It has three options, with ' +
    'ids `supabase`, `convex` and `custom`. Ask it in plain words: "How do ' +
    'you want to build it?" A recommendation is a suggestion, never an ' +
    'answer: I decide. A whole user value or, for a text fact, the whole quote, ' +
    'trimmed and case-insensitive, can name supabase, supabase.com, convex or convex.dev. ' +
    'A named platform stays open for confirmation. Never read a platform name out of longer text. ' +
    'Otherwise recommend an option only when at least 3 of these 8 signals are known. ' +
    'When you need a signal, ask me a yes/no question (a number question for scale) and save my answer under that id. ' +
    'Use relational (yes/no): relational or reporting data; live (yes/no): live shared screens; ' +
    'team (yes/no): a team that writes only TypeScript; location (yes/no): a self-hosting or data-location rule; ' +
    'rules (yes/no): special business rules; existing (yes/no): existing systems to connect; ' +
    'scale (number): expected user count; budget (yes/no): a tight budget. ' +
    'For extracted and agent facts the whole quote must also give the same structured answer. Unknown is not no. Then ' +
    'mark one option `recommended` and list the facts that led to it in ' +
    '`explain`, in short plain sentences. Never mark an option because it is ' +
    'popular. With fewer than 3 known signals, or no clear leader, mark no ' +
    'option, write "Not enough facts yet to suggest a path. Pick one of the three paths." in `explain`, ' +
    'and name the missing signals. After each update the host re-checks ' +
    'this suggestion against the facts, so write each fact you rely on as a ' +
    'fact.',
  '',
  '- Supabase is hosted Postgres with sign-in, file storage, realtime and ' +
    'row-level access rules. Convex is a hosted reactive backend: the data ' +
    'model and the server functions are TypeScript, and data updates live by ' +
    'default.',
  '- Both can work with custom code for the core of the product. Say so. ' +
    'There is no fourth option.',
  '- Say what stays custom on every path, for example payouts and complex ' +
    'rules. A payment webhook can arrive twice, so store the event id and ' +
    'make repeats safe.',
  '- Access rules (Supabase) or function checks (Convex) must be tested ' +
    'before real data. On Supabase a table without row-level rules can be ' +
    'read and written by anyone who has access to it. On Convex each server ' +
    'function checks who is calling and what they may do.',
  '- Each option carries `profile` with `cost` (the kind of cost), ' +
    '`limits`, `lockIn` and `leave`, a `simple` text, and `scoreNow` and ' +
    '`scoreLater` from 1 to 5. A score is a relative estimate: label it ' +
    '"estimate".',
  '- Product examples (`examples`, each with a name and a type) go only on ' +
    'this decision. Mark each one in its option text: "Example only. Check ' +
    'current terms."',
  '- Any claim about a price, a limit or the state of a feature must say ' +
    '"check current terms" or come from me. Never invent a number. Say "not ' +
    'confirmed" when you do not know.',
  '- Roadmap items that depend on the path carry `paths`. Each part carries ' +
    '`pathMap`, with one entry for each of the three paths: `how` (covered, ' +
    'partly, custom or gap) and a short `note`.',
];

/** The two depths: plain Simple text, and the Technical text as it is. */
const TWO_DEPTHS_BLOCK = [
  '## Two depths',
  '',
  'Fill both depths for every decision and every part. The page shows the ' +
    'Simple text first.',
  '',
  '- `simple`: `what`, `meaning` (what it means for customers, money and ' +
    'time), `why`, `example`. Each option of a decision has `simple` with a ' +
    '`label` and a `meaning`.',
  '- `learn`: `explain`, `compare` (one line for each option), `mistakes`, ' +
    'and `ask`, a question I can send to you.',
  '- Simple text uses no technical word unless you define it as an entry of ' +
    '`terms`, with a `term` and a `plain` text in everyday words.',
  '- Technical text (`explain`, `role`, `description`) stays as detailed as ' +
    'it is without this rule.',
];

/** Fields behind the dashboard: every number has a source. */
const DASHBOARD_DATA_BLOCK = [
  '## Dashboard data',
  '',
  'The page draws charts from these fields. Keep them true.',
  '',
  '- `risks`: time and money risks, each with a `level` and a `why`.',
  '- `deadline`: take it from my text. If my text has none, add a question.',
  '- `journeys`: the steps a user takes. `entities`: the data and which ' +
    'part owns it.',
  '- Roadmap `startWeek` and `endWeek`, in whole weeks.',
  '- `features`: optional features I can leave out of the first version.',
  '- Every number comes from my facts or is labelled an estimate. Never ' +
    'invent a metric.',
];

/**
 * The "before you scaffold, know this" block: a toolchain that is missing or
 * too old, and required plugins that are not installed.
 *
 * Returns an empty array when there is nothing wrong, so the caller can splice
 * it in unconditionally and a healthy machine produces the prompt it always
 * produced.
 */
function renderEnvironmentBlock(
  profile: StackProfile | null,
  context: NewProjectPromptContext,
): string[] {
  const notes: string[] = [];

  const toolchain = context.toolchain;
  if (toolchain && !toolchain.installed) {
    notes.push(
      `- The \`${toolchain.command}\` toolchain is NOT installed on this machine. ` +
        `${toolchain.installHint} Tell me this before you scaffold anything, and ` +
        'wait for me to confirm it is installed — do not start and fail halfway.',
    );
  } else if (toolchain && !toolchain.satisfiesMin) {
    const found = toolchain.version
      ? `reports version ${toolchain.version}`
      : 'did not report a version we could read';
    notes.push(
      `- \`${toolchain.command}\` ${found}, and this stack needs ${toolchain.minVersion} or newer. ` +
        `${toolchain.installHint} Raise it with me before scaffolding.`,
    );
  }

  const missing = context.missingExternalPlugins ?? [];
  if (missing.length > 0) {
    notes.push(
      '- This stack normally leans on plugins that are NOT installed here: ' +
        `${missing.map(renderPluginRef).join(', ')}. ` +
        'They come from an external marketplace, so installing them is my ' +
        'decision, not yours — do not try to install or invoke them. Tell me ' +
        'they are missing and that I can add them from the Marketplace ' +
        'Plugins view, then carry on using only the skills you do have.',
    );
  }

  if (notes.length === 0) {
    return [];
  }

  return ['', '## Before you start', '', ...notes];
}

/**
 * The Stage A instruction steps, derived from the profile.
 *
 * Returned unnumbered; {@link buildNewProjectSeedPrompt} numbers them, so
 * inserting the Nx-decision step for `.NET` does not leave the following steps
 * mislabelled.
 *
 * `availableSkillIds` gates every skill name the profile carries — initializer,
 * architect, domain and design, each checked on its own. A profile
 * may name a skill whose plugin has not shipped yet, and an agent told to run a
 * skill that is not there improvises rather than stopping — so a name is
 * printed only once discovery has actually seen it. Gating on the live set is
 * what makes this self-healing: the day the plugin ships, the name becomes
 * discoverable and the fallback stops firing with no edit here.
 *
 * The initializer and the architect are checked independently. A platform can
 * ship one and not the other, and collapsing them into one flag would silence a
 * skill that is genuinely installed.
 */
function buildProcedureSteps(
  profile: StackProfile | null,
  availableSkillIds: ReadonlySet<string>,
  platformUnstated = false,
): string[] {
  const steps: string[] = [];

  const initializer =
    profile && availableSkillIds.has(profile.skills.initializer)
      ? profile.skills.initializer
      : null;
  const architect =
    profile && availableSkillIds.has(profile.skills.architect)
      ? profile.skills.architect
      : null;
  const domainSkillId = profile?.skills.domain ?? 'ddd-architecture';
  const domain = availableSkillIds.has(domainSkillId) ? domainSkillId : null;
  // Gated like every other skill name: a design step that names a skill the
  // machine does not have sends the agent looking for it (TASK_2026_2576).
  const designSkillId = profile?.skills.design ?? 'ui-ux-designer';
  const design = availableSkillIds.has(designSkillId) ? designSkillId : null;

  if (initializer) {
    steps.push(`Use the \`${initializer}\` skill and run its Stage A.`);
  } else if (profile) {
    // The platform IS settled — the intake block above states it — but its
    // preset skill is not on this machine. Naming it anyway is the whole defect
    // this branch exists to prevent, so hand over the contract, not the name.
    steps.push(
      'No preset Stage A skill is installed for this platform, so follow the ' +
        'generic Stage A contract directly (discovery, then domain model, then ' +
        'roadmap, then a foundation-only scaffold), using the conventions of ' +
        'the platform we settled on. Do not go looking for a preset skill by name.',
    );
  } else if (platformUnstated) {
    // The text start flow never asks the platform and the user's text did not
    // say it. Guessing one would shape the whole project, so ask first.
    steps.push(
      'I have not said which platform this runs on (web, mobile, desktop, ' +
        'API, data tool, ...), so start by asking me, and ask which language ' +
        'and runtime it targets. Do not assume Node/TypeScript or any other ' +
        'stack until I answer. Then follow the generic Stage A contract ' +
        '(discovery, then domain model, then roadmap, then a foundation-only ' +
        'scaffold).',
    );
  } else {
    // The `other` platform: the user told us none of the presets fit, so the
    // first job is finding out what does. Naming a preset skill here would be
    // inventing an answer they explicitly declined to give.
    steps.push(
      'I picked a platform that has no preset here, so start by establishing ' +
        'it: ask me which language, runtime and package manager this project ' +
        'targets, and follow the generic Stage A contract (discovery, then ' +
        'domain model, then roadmap, then a foundation-only scaffold).',
    );
  }

  steps.push(
    "Run Stage A's Round 1 (business) using your question tool — one round at " +
      'a time, and wait for my answers. Skip any question the intake above ' +
      'already answers, and never answer a discovery question on my behalf. ' +
      'A preference I stated in the intake is a preference, not an answer: ' +
      'record it and still put the choice to me when its turn comes. ' +
      'In a consequential card, make the first option the one that defers ' +
      '("Not sure yet", "Leave this open", "Stop here and wait for me"), and ' +
      'word it as deferral, never as a decision. A card is consequential ' +
      'when it settles something costly to reverse — the deployment ' +
      'topology, any provider, the persistence engine, the tenancy model, ' +
      'the authentication approach, the frontend or API framework, the ' +
      'workspace tool — or when it asks a jurisdiction or tax fact, ' +
      'confirms a vendor class, asks me to accept all recommendations, or ' +
      'asks permission to scaffold. If you are unsure whether a card is ' +
      'consequential, it is. If a consequential card comes back with that ' +
      'first option and nothing else, treat it as unanswered, say so, ' +
      'and do not proceed on it. A deliberate choice is always a different ' +
      'option: "skip the design stage" is a decision I am taking, so it is ' +
      'its own option and never the deferring one. ' +
      'In a low-cost card, put the recommended option first instead, ' +
      'labelled and with its one-sentence reason. Low-cost means I can ' +
      'reverse it later for the price of an edit — the test runner, a ' +
      'framework version, a name. Leading one of those with a deferral ' +
      'turns a useful default into a stall, and the timer should still do ' +
      'something sensible on a question that does not matter much. Never ' +
      'buy safety on a cheap question with a stall.',
  );

  steps.push(
    'Then ask only the Round 2 questions that do not depend on the domain ' +
      'model: the frontend and the API. Leave persistence, authentication and ' +
      'tenancy for the sourcing pass below — they are sourcing decisions, and ' +
      'sourcing needs the model first. If the Stage A skill you are running ' +
      'asks any of those three earlier anyway, as the .NET one does because ' +
      'its solution layout needs them together, then take the answer as ' +
      'provisional, say so when you ask, and still run the sourcing pass for ' +
      'that capability once its class is known. Tenancy is the exception ' +
      'inside that exception: nobody sells a tenant model, so it never ' +
      'resolves into a provider class and a product comparison the way ' +
      'persistence and authentication do. Ask it as its own question before ' +
      'the layout and the foundation — single-tenant, one shared schema with ' +
      'a tenant column and a named row-isolation enforcement point, a schema ' +
      'per tenant, or a database per tenant — recommend the shared schema ' +
      'with row isolation, and record it as `tenancy` with no provider class ' +
      'and no sourcing rule. If no initializer skill is available to do this ' +
      'for you, it still has to happen, because the foundation branches on ' +
      'the answer. Never name a step by its ' +
      'number here: the numbering shifts by platform, so refer to a step by ' +
      'what it does.',
  );

  // `ask` means the workspace tool is layered on top of the stack's native
  // scaffolding rather than being it, so the answer is per-project. `given`
  // adds nothing here, which is what keeps the Node/TypeScript prompt as it was.
  if (profile && profile.workspace.monorepoDecision === 'ask') {
    const plugins = profile.workspace.nxPlugins;
    const pluginNote =
      plugins.length > 0 ? ` (via \`${plugins.join('`, `')}\`)` : '';
    steps.push(
      'In that same discovery, ask me whether this workspace should be ' +
        `managed by \`${profile.workspace.monorepoTool}\`${pluginNote} or stay ` +
        `on plain \`${profile.workspace.scaffoldCommands.join('`, `')}\`. ` +
        'Recommend yes for a multi-project solution or one that mixes this ' +
        'stack with a frontend, and no for a single service — then take my ' +
        'answer, whichever way it goes.',
    );
  }

  const domainClause = domain
    ? `invoke the \`${domain}\` skill to name the bounded contexts`
    : 'name the bounded contexts directly from the domain model';
  // Split from the domain clause by TASK_2026_2576: the layout is now derived
  // after the sourcing pass, not in the same breath as the contexts, because
  // it needs the sourcing outcomes as well as the boundaries.
  // Each branch carries its own `from them`, placed where it reads correctly
  // after the `With the contexts and the sourcing outcomes both settled, `
  // prefix below. An earlier draft appended one `from them` to both branches
  // from the call site, which left the null branch reading
  // "…the platform we settled on from them".
  const architectClause = architect
    ? `invoke the \`${architect}\` skill to derive the library layout from them`
    : 'derive the library layout from them, using the conventions of the platform we settled on';
  steps.push(
    `Once discovery is settled, ${domainClause}. Classify every context as ` +
      '`core`, `supporting` or `generic`, and then classify each capability ' +
      'inside it the same way — a core context almost always holds generic ' +
      'machinery, and that is the part that quietly gets hand-written. ' +
      'Put this on the project page, each context as a part, and write out in ' +
      'your reply: the contexts, how they relate, one real story ' +
      'followed end to end, the aggregates and entities with the root marked, ' +
      'and each term explained where it is first used. List every capability ' +
      'on the page with its class and one plain sentence of why it got that ' +
      'class. Then say, on the page and in the sentence you announce it with: ' +
      'to move a capability to another class, reply with its name and the ' +
      'class. When I do, record the new class with status `accepted` — it is ' +
      'my own choice — and re-run the sourcing step for that one capability. ' +
      'Leave every other capability where it is, but do follow the change ' +
      'where it actually reaches: if the library layout is already ' +
      'on the page, re-derive it and update the page, because the layout ' +
      'reads the sourcing outcomes. A decision the new class overturns is ' +
      'recorded as superseded with the new one beside it, never deleted or ' +
      'quietly overwritten. My reply can arrive at any point, including ' +
      'after you have moved on; accept it whenever it comes rather than ' +
      'holding the flow open waiting for it. Do not turn this into a card ' +
      'option; the page is where it happens.',
  );

  steps.push(
    'Next, settle how many deployment units this is, and record it on the ' +
      'project page. **Recommend one deployment unit with strictly separated ' +
      'modules — a modular monolith — as the starting point**, and say why: ' +
      'one release, one transaction across modules, one log to search, and ' +
      'each module still able to move out later because it owns its data and ' +
      'is reached through its front door. Recommend separate programs only ' +
      'for a reason you can state and I can check: more than one team ' +
      'shipping, one module with a genuinely different load shape, or a ' +
      'compliance boundary. If I asked for microservices, that is a goal to ' +
      'weigh, never the answer: show me both layouts over the same contexts, ' +
      'what the split costs on changes, debugging, transactions and local ' +
      'runs, and what it buys. Define "deployment unit" and "module" before ' +
      'you use them. Then let me decide, and record it with my reason if I ' +
      'override you.',
  );

  steps.push(
    'Now the sourcing pass, once per capability you classified `generic`, and ' +
      'once per `supporting` capability I may want to outsource. `core` is ' +
      'built: say so and ask nothing. For each one, in this order, and never ' +
      'reordered: (1) the pattern that holds whichever option wins; (2) the ' +
      'facts you need from me and cannot guess, asked as short questions; ' +
      '(3) the kind of provider, decided before any product is named — for ' +
      'payments that is a payment processor against a merchant of record, for ' +
      'authentication a library in the application against a self-hosted ' +
      'service against a managed one; (4) three or four real products inside ' +
      'that kind, compared on the rows my facts move, never one option plus ' +
      '"Other"; (5) a recommendation that states which fact it depends on; ' +
      '(6) my decision, with "keep my choice" always offered and needing no ' +
      "defence; (7) only then, that provider's own setup details. " +
      'Authentication and payments both go through this, even if the intake ' +
      'already named a preference. Put it all on the project page where I can read it.',
  );

  steps.push(
    'Record every decision in the project state file as you settle it — the ' +
      'file is the record, and `.ptah/scope-decisions.md` is only a plain ' +
      'export of it that you write once, at the very end, with each id ' +
      'appearing exactly once. Include the ones I overrode and the capabilities nobody chose yet — ' +
      'an untouched capability is recorded as open, not left out. For each, ' +
      'keep the context it belongs to, its class, whether that class means ' +
      'build or adopt, the kind of provider, the choice, the reason, who ' +
      'decided, when, and the page and date behind each outside fact. ' +
      'Every decision gets an `id`, and four of them are fixed so that later ' +
      'stages and other features can find them without guessing: `topology` ' +
      'for the deployment topology, `tenancy` for the tenant isolation ' +
      'model, `authentication` for the identity capability and `billing` ' +
      'for the billing or payments capability. Those last two keep the fixed ' +
      'id whatever you named the capability — "Login", "Accounts", ' +
      '"Subscriptions", "Checkout" — with the name you gave it in `title`. ' +
      'Every other capability keeps the id you generated for it. Do not ' +
      'rename these four and do not add a fifth fixed id. If two ' +
      'capabilities could both claim one reserved id — subscriptions and ' +
      'seller payouts in a marketplace both being billing — the one my own ' +
      'customer transacts through takes the id, the other keeps its ' +
      'generated id, and you say on the page which took it and why. One id ' +
      'never covers two decisions.',
  );

  steps.push(
    'Give every recorded decision a status of `accepted`, `proposed` or ' +
      '`open`. `accepted` is a choice I made. `open` is a choice nobody has ' +
      'made yet, including every card that came back carrying only its ' +
      'deferring first option — that card is unanswered, as the rule above ' +
      'says, so its decision is `open` and you do not proceed on it. ' +
      '`proposed` covers every decision that carries no confirmed choice of ' +
      'mine: one you had to settle to keep going because the step depended ' +
      'on it, and one a card handed back that I cannot be shown to have ' +
      'made. Asking is not the test — a confirmed answer is. ' +
      'Mark it `proposed`, name it in the chat sentence of that stage, and ' +
      'never write it as `accepted`. Before the library layout and before ' +
      'the design stage — not at the roadmap, which is too late, because ' +
      'both of those read these decisions — bring every `proposed` decision ' +
      'that is costly to reverse back to me in one short list, and say ' +
      'plainly that I never confirmed it. Costly to reverse means the ' +
      'deployment topology, any provider, the persistence engine, the ' +
      'tenancy model, the authentication approach, the frontend or API ' +
      'framework, and the workspace tool. If you are unsure whether ' +
      'something is costly, it is costly. A `proposed` decision that is ' +
      'genuinely cheap to change later stays `proposed` in the record and ' +
      'needs no second question. A low-cost card leads with its ' +
      'recommendation instead of a deferral, so a reply carrying only that ' +
      'first option may be my click or may be the timer, and nothing tells ' +
      'the two apart: record that answer as `proposed`, never as ' +
      '`accepted`, and ask me nothing further about it.',
  );

  steps.push(
    `With the contexts and the sourcing outcomes both settled, ${architectClause}. ` +
      'Put the layout on the project page too: which library holds what, which may ' +
      'depend on which, and why the boundaries sit where they do.',
  );

  if (design) {
    steps.push(
      'If this product has screens, invoke the `' +
        design +
        '` skill once for a single design proposal: one visual direction and ' +
        'one main journey drawn end to end, including what the person sees ' +
        'when it fails. Show it on the project page, and let me accept it, edit it or ' +
        'skip it in one reply — skipping must be as easy as accepting. Order ' +
        'the card: deferring first ("Leave this open"), then "Skip the design ' +
        'stage" as a real decision I can take in one click, then accept, then ' +
        'edit. Record the outcome with the other ' +
        'decisions, including a skip and its reason. When I edit the design, ' +
        'add a decision for the edited design with `blocksStage: true`, and ' +
        'do not raise the stage until that decision is `decided`. At the end ' +
        'of the design stage, record these facts in the state file, each with ' +
        'a plain value: `design-colors`, `design-type`, `design-journey` and ' +
        '`design-accessibility`. If the product has no ' +
        'screens, say that you are skipping this and move on.',
    );
  }

  steps.push(
    'Write the phased plan to `.ptah/roadmap.md`, and put it on the project page: ' +
      'the phases in order, what each one delivers, and what it waits on. ' +
      'The roadmap holds one accessibility item, so that keyboard use, ' +
      'contrast and screen-reader labels are planned work and not an ' +
      'afterthought.',
  );
  steps.push(
    'Scaffold ONLY the foundation described by Stage A, then stop. The ' +
      'remaining roadmap items each run later as their own task. When the ' +
      'design stage ran, the starter screen uses every design token that was ' +
      'chosen and the chosen font; before you say the scaffold is done, ' +
      'search the scaffold for each token and for the font name, and fix ' +
      'what the search does not find. When the scaffold is finished, set ' +
      '`gate.created` to true in the state file.',
  );
  steps.push(
    "Finally, design this project's AI team with the ptah.harness tools " +
      '(searchSkills, searchMcpRegistry, createSkill, proposeConfig): choose ' +
      'the agents, skills, and MCP servers that fit what we settled on. This ' +
      'is the development team that builds, tests and reviews the product, ' +
      'not a feature of the product. Then ' +
      'call proposeConfig with isConfigComplete=true so I can review and apply ' +
      'it — applying is my call, not yours.',
  );

  return steps;
}

/**
 * Build the first user turn for the New Project workflow.
 *
 * The prompt has three parts:
 *   1. The user's intake answers, verbatim, so discovery starts from what they
 *      already told us instead of asking it again.
 *   2. Anything wrong with the machine — a missing toolchain, a required
 *      plugin the user has not consented to installing — so the agent raises
 *      it before scaffolding rather than failing into it.
 *   3. The Stage A instruction sequence, whose skill names come from the stack
 *      profile the platform answer selected — and only for the skills
 *      `context.availableSkillIds` says are installed — followed by the
 *      AI-team design pass over the ptah.harness tools.
 *
 * Deliberately model-agnostic: no vendor or product names, so the same prompt
 * is valid on every adapter the runtime can dispatch to.
 */
export function buildNewProjectSeedPrompt(
  intake: NewProjectIntake,
  context: NewProjectPromptContext = {},
): string {
  const profile = resolveStackProfileForPlatform(intake.platform);
  const steps = buildProcedureSteps(
    profile,
    new Set(context.availableSkillIds ?? []),
    intake.platform === undefined,
  ).map((step, index) => `${index + 1}. ${step}`);

  return [
    "I'm starting a new software product that I will build and ship to my own " +
      'users. Here is what I already know about it.',
    '',
    renderIntakeBlock(intake, profile),
    ...renderEnvironmentBlock(profile, context),
    '',
    NEW_PROJECT_IDENTITY,
    '',
    ...renderProjectStateBlock(context, intake),
    '',
    ...BUILD_PATH_BLOCK,
    '',
    ...TWO_DEPTHS_BLOCK,
    '',
    ...DASHBOARD_DATA_BLOCK,
    '',
    '## How to proceed',
    '',
    ...steps,
  ].join('\n');
}
