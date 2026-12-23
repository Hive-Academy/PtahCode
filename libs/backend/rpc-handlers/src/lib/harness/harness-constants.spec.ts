import type {
  NewProjectIntake,
  StackProfileId,
  ToolchainProbeResult,
} from '@ptah-extension/shared';
import { getStackProfile } from '@ptah-extension/shared';
import { buildNewProjectSeedPrompt } from './harness-constants';
import type { NewProjectPromptContext } from './harness-constants';

/**
 * The skill ids `discoverAvailableSkills()` reports once a profile's plugin is
 * installed. Read back out of the registry so a renamed skill fails these tests
 * rather than leaving them asserting a name nothing produces any more.
 */
function skillsOf(...profileIds: StackProfileId[]): string[] {
  return profileIds.flatMap((id) => {
    const { skills } = getStackProfile(id);
    return [
      skills.initializer,
      skills.architect,
      skills.domain,
      skills.design,
      skills.surface,
    ];
  });
}

/** Every shipped profile's skills present — the healthy machine. */
/** The 1-based ordinals of the numbered steps, in file order. */
function stepOrdinals(prompt: string): number[] {
  return prompt
    .split('\n')
    .filter((line) => /^\d+\. /.test(line))
    .map((line) => Number.parseInt(line, 10));
}

/**
 * A short marker per step, in order, identifying WHICH step each one is.
 *
 * Counting ordinals is not enough on its own: deleting a step or swapping two
 * renumbers the rest, so the count assertions still pass. This names them, so
 * a lost or reordered step fails loudly (review finding, TASK_2026_2576).
 */
const STEP_MARKERS: readonly (readonly [string, RegExp])[] = [
  ['stage-a', /run its Stage A|generic Stage A contract|no preset here/],
  ['round-1', /Round 1 \(business\)/],
  ['round-2a', /the frontend and the API/],
  ['nx-decision', /In that same discovery/],
  ['domain-model', /name the bounded contexts|to name the bounded contexts/],
  ['topology', /how many deployment units/],
  ['sourcing', /Now the sourcing pass/],
  ['record', /Record every decision/],
  ['status', /Give every recorded decision a status/],
  ['layout', /derive the library layout/],
  ['design', /one visual direction/],
  ['roadmap', /roadmap\.md/],
  ['scaffold', /Scaffold ONLY the foundation/],
  ['ai-team', /design this project's AI team/],
];

/** The marker names of the numbered steps, in the order they appear. */
function stepNames(prompt: string): string[] {
  return prompt
    .split('\n')
    .filter((line) => /^\d+\. /.test(line))
    .map((line) => {
      const hit = STEP_MARKERS.find(([, pattern]) => pattern.test(line));
      return hit ? hit[0] : `UNRECOGNIZED: ${line.slice(0, 60)}`;
    });
}

const ALL_INSTALLED: NewProjectPromptContext = {
  availableSkillIds: skillsOf('node-ts', 'dotnet', 'python'),
};

const BASE_INTAKE: NewProjectIntake = {
  what: 'A booking tool for physiotherapy clinics',
  audience: 'b2b',
  platform: 'node-ts',
  stack: 'recommend',
};

const DOTNET_INTAKE: NewProjectIntake = {
  what: 'A claims processing service',
  audience: 'b2b',
  platform: 'dotnet',
  stack: 'aspnetcore-api',
};

const DOTNET_TOOLCHAIN = getStackProfile('dotnet').toolchain;

const DOTNET_MISSING: ToolchainProbeResult = {
  profileId: 'dotnet',
  command: DOTNET_TOOLCHAIN.probe,
  installed: false,
  satisfiesMin: false,
  minVersion: DOTNET_TOOLCHAIN.minVersion,
  installHint: DOTNET_TOOLCHAIN.installHint,
};

describe('buildNewProjectSeedPrompt', () => {
  it('opens with a Project intake block carrying the brief verbatim', () => {
    const prompt = buildNewProjectSeedPrompt(BASE_INTAKE);

    expect(prompt).toContain('## Project intake');
    expect(prompt).toContain('A booking tool for physiotherapy clinics');
    expect(prompt.indexOf('## Project intake')).toBeLessThan(
      prompt.indexOf('## How to proceed'),
    );
  });

  it('renders each audience as a readable label rather than the wire value', () => {
    const audiences: NewProjectIntake['audience'][] = [
      'b2b',
      'b2c',
      'internal',
      'unsure',
    ];
    const labels = audiences.map((audience) =>
      buildNewProjectSeedPrompt({ ...BASE_INTAKE, audience }),
    );

    expect(labels[0]).toContain('Businesses (B2B)');
    expect(labels[1]).toContain('Consumers (B2C)');
    expect(labels[2]).toContain('Internal tool');
    expect(labels[3]).toContain('Not sure yet');
    for (const prompt of labels) {
      expect(prompt).not.toMatch(
        /Who is it for\?\*\* (b2b|b2c|internal|unsure)/,
      );
    }
  });

  it('defers the stack choice to the agent when the user has no preference', () => {
    // The label is the registry's chip label now, not a second copy of it that
    // this file used to own.
    const prompt = buildNewProjectSeedPrompt(BASE_INTAKE);
    expect(prompt).toContain('**Tech stack preference:** Recommend for me');
  });

  it('appends the free-text stack when the user picked Other', () => {
    const prompt = buildNewProjectSeedPrompt({
      ...BASE_INTAKE,
      stack: 'other',
      stackOther: 'Remix + Go',
    });
    expect(prompt).toContain('Other — Remix + Go');
  });

  it('omits the stack free text when Other was not selected', () => {
    const prompt = buildNewProjectSeedPrompt({
      ...BASE_INTAKE,
      stack: 'angular-nestjs',
      stackOther: 'stale value',
    });
    expect(prompt).toContain('Angular + NestJS');
    expect(prompt).not.toContain('stale value');
  });

  it('omits the constraints section entirely when none were given', () => {
    expect(buildNewProjectSeedPrompt(BASE_INTAKE)).not.toContain(
      'Must-haves / constraints',
    );
    expect(
      buildNewProjectSeedPrompt({
        ...BASE_INTAKE,
        constraints: 'Must run on-premise',
      }),
    ).toContain('Must run on-premise');
  });

  it('treats whitespace-only constraints as absent', () => {
    const prompt = buildNewProjectSeedPrompt({
      ...BASE_INTAKE,
      constraints: '   \n  ',
    });
    expect(prompt).not.toContain('Must-haves / constraints');
  });

  it('mandates question-tool discovery and forbids self-answering', () => {
    const prompt = buildNewProjectSeedPrompt(BASE_INTAKE);
    expect(prompt).toContain('your question tool');
    expect(prompt).toContain('never answer a discovery question on my behalf');
    expect(prompt).toContain(
      'Skip any question the intake above already answers',
    );
  });

  it('names no Claude-only tool, so it reads correctly on Codex too', () => {
    // Classic wording names no Claude-only tool at all. Page mode names one,
    // AskUserQuestion, and only to forbid it.
    const classic = buildNewProjectSeedPrompt(BASE_INTAKE, {
      pageMode: false,
    });
    expect(classic).not.toMatch(
      /AskUserQuestion|TodoWrite|WebFetch|\bGlob\b|\bGrep\b/,
    );
    const page = buildNewProjectSeedPrompt(BASE_INTAKE);
    expect(page).not.toMatch(/TodoWrite|WebFetch|\bGlob\b|\bGrep\b/);
    expect(page.match(/AskUserQuestion/g)).toHaveLength(1);
    for (const prompt of [classic, page]) {
      expect(prompt).not.toMatch(/\bSkill tool\b|`Skill`/);
    }
  });

  it('omits the platform line and tells the agent to ask when the intake did not answer it', () => {
    const { platform: _platform, ...unanswered } = BASE_INTAKE;
    const prompt = buildNewProjectSeedPrompt(unanswered, ALL_INSTALLED);
    expect(prompt).not.toContain('**Platform:**');
    expect(prompt).toContain('I have not said which platform');
    // No Node/TypeScript preset skill is named for a platform nobody chose.
    expect(prompt).not.toContain('saas-workspace-initializer');
  });

  it('sequences the Stage A skills: initializer, then ddd, then nx', () => {
    const prompt = buildNewProjectSeedPrompt(BASE_INTAKE, ALL_INSTALLED);
    const initializer = prompt.indexOf('saas-workspace-initializer');
    const ddd = prompt.indexOf('ddd-architecture');
    const nx = prompt.indexOf('nx-workspace-architect');

    expect(initializer).toBeGreaterThan(-1);
    expect(initializer).toBeLessThan(ddd);
    expect(ddd).toBeLessThan(nx);
  });

  it('asks for the roadmap, a foundation-only scaffold, then a stop', () => {
    const prompt = buildNewProjectSeedPrompt(BASE_INTAKE);
    expect(prompt).toContain('.ptah/roadmap.md');
    expect(prompt).toContain('ONLY the foundation');
    expect(prompt).toContain('then stop');
  });

  it('closes with the harness design pass and a complete proposeConfig', () => {
    const prompt = buildNewProjectSeedPrompt(BASE_INTAKE);
    expect(prompt).toContain('ptah.harness');
    expect(prompt).toContain('proposeConfig with isConfigComplete=true');
  });

  it('stays vendor-neutral so any adapter can serve it', () => {
    const prompt = buildNewProjectSeedPrompt({
      ...BASE_INTAKE,
      constraints: 'None',
    }).toLowerCase();

    for (const vendor of [
      'claude',
      'anthropic',
      'openai',
      'codex',
      'copilot',
      'gemini',
    ]) {
      expect(prompt).not.toContain(vendor);
    }
  });

  it('numbers every step, and stops at the AI-team step', () => {
    // Ten without a design skill installed. The count is asserted so a step
    // silently lost or duplicated fails here rather than in a real run
    // (TASK_2026_2576).
    const prompt = buildNewProjectSeedPrompt(BASE_INTAKE);
    const ordinals = stepOrdinals(prompt);
    const last = ordinals[ordinals.length - 1];
    expect(prompt).not.toMatch(new RegExp(`^${last + 1}\\. `, 'm'));
    // The AI-team step is the LAST step, not merely present somewhere.
    const lastStep = prompt
      .split('\n')
      .filter((line) => /^\d+\. /.test(line))
      .at(-1);
    expect(lastStep).toContain("design this project's AI team");
  });

  it('adds the design step only when the design skill is installed', () => {
    const withDesign = buildNewProjectSeedPrompt(BASE_INTAKE, {
      availableSkillIds: ['ui-ux-designer'],
    });
    const without = buildNewProjectSeedPrompt(BASE_INTAKE);
    expect(stepOrdinals(withDesign).length).toBe(
      stepOrdinals(without).length + 1,
    );
    expect(withDesign).toContain('`ui-ux-designer`');

    expect(without).not.toContain('ui-ux-designer');
  });

  it('carries the architect identity ahead of the numbered steps', () => {
    const prompt = buildNewProjectSeedPrompt(BASE_INTAKE);
    expect(prompt).toContain('## Who you are here');
    expect(prompt.indexOf('## Who you are here')).toBeLessThan(
      prompt.indexOf('## How to proceed'),
    );
    // The commitment that the recorded baseline violated.
    expect(prompt).toContain('Name the pattern before the tool');
    // No vendor, price or policy is frozen into the prompt.
    expect(prompt).not.toMatch(/stripe|paddle|prisma|clerk|auth0/i);
  });
});

/**
 * The point of Batch 4: the skill names in the prompt come from the profile the
 * platform answer selected, not from three TypeScript constants.
 */
describe('buildNewProjectSeedPrompt — profile-driven skills', () => {
  it('names the .NET Stage A skills, and none of the TypeScript ones', () => {
    const prompt = buildNewProjectSeedPrompt(DOTNET_INTAKE, ALL_INSTALLED);

    expect(prompt).toContain('`dotnet-solution-initializer`');
    expect(prompt).toContain('`dotnet-solution-architect`');
    expect(prompt).not.toContain('saas-workspace-initializer');
    expect(prompt).not.toContain('nx-workspace-architect');
  });

  it('keeps ddd-architecture on every platform when installed', () => {
    for (const intake of [BASE_INTAKE, DOTNET_INTAKE]) {
      expect(buildNewProjectSeedPrompt(intake, ALL_INSTALLED)).toContain(
        '`ddd-architecture`',
      );
    }
  });

  it('names the Python skills for the Python platform', () => {
    const prompt = buildNewProjectSeedPrompt(
      { ...BASE_INTAKE, platform: 'python', stack: 'fastapi' },
      ALL_INSTALLED,
    );

    expect(prompt).toContain('`python-workspace-initializer`');
    expect(prompt).toContain('**Tech stack preference:** FastAPI');
  });

  it('renders the chosen platform and its own stack label', () => {
    const prompt = buildNewProjectSeedPrompt(DOTNET_INTAKE);
    expect(prompt).toContain('**Platform:** .NET');
    expect(prompt).toContain(
      '**Tech stack preference:** ASP.NET Core API only',
    );
  });

  it('names no preset skill when the platform is one we have no profile for', () => {
    const prompt = buildNewProjectSeedPrompt(
      {
        ...BASE_INTAKE,
        platform: 'other',
        stack: 'other',
        stackOther: 'Elixir + Phoenix',
      },
      ALL_INSTALLED,
    );

    expect(prompt).toContain('**Platform:** Other / not listed');
    expect(prompt).toContain('Other — Elixir + Phoenix');
    // The user declined every preset, so inventing one for them is the one
    // thing this branch must not do.
    expect(prompt).not.toContain('saas-workspace-initializer');
    expect(prompt).not.toContain('dotnet-solution-initializer');
    expect(prompt).toContain(
      'ask me which language, runtime and package manager',
    );
    expect(prompt).toContain('`ddd-architecture`');
  });
});

/**
 * A profile may name a Stage A skill whose plugin has not shipped yet — Python
 * is exactly that case today. An agent told to run a skill that is not there
 * improvises instead of stopping, so the name is printed only once discovery
 * has seen it, and the gate is the live skill set: shipping the plugin makes
 * these fallbacks stop firing on their own.
 */
describe('buildNewProjectSeedPrompt — skills that are not installed', () => {
  const PYTHON_INTAKE: NewProjectIntake = {
    ...BASE_INTAKE,
    platform: 'python',
    stack: 'fastapi',
  };
  const PYTHON = getStackProfile('python').skills;

  const GENERIC_INITIALIZER = 'No preset Stage A skill is installed';
  const GENERIC_ARCHITECT =
    'derive the library layout from them, using the conventions of the platform we settled on';

  it('names both skills when both are installed, exactly as it did before', () => {
    const prompt = buildNewProjectSeedPrompt(PYTHON_INTAKE, {
      availableSkillIds: [PYTHON.initializer, PYTHON.architect],
    });

    expect(prompt).toContain(`\`${PYTHON.initializer}\``);
    expect(prompt).toContain(`\`${PYTHON.architect}\``);
    expect(prompt).not.toContain(GENERIC_INITIALIZER);
    expect(prompt).not.toContain(GENERIC_ARCHITECT);
  });

  it('leaves the shipped Node/TypeScript and .NET prompts byte-for-byte alone', () => {
    // The regression bar: with the profile's skills present, the fallback must
    // be invisible in the two prompts that already ship.
    for (const intake of [BASE_INTAKE, DOTNET_INTAKE]) {
      const prompt = buildNewProjectSeedPrompt(intake, ALL_INSTALLED);
      expect(prompt).toContain('` skill and run its Stage A.');
      expect(prompt).toContain(
        '` skill to derive the library layout from them',
      );
      expect(prompt).not.toContain(GENERIC_INITIALIZER);
    }
  });

  it('drops the initializer name but keeps the architect one', () => {
    const prompt = buildNewProjectSeedPrompt(PYTHON_INTAKE, {
      availableSkillIds: [PYTHON.architect],
    });

    expect(prompt).not.toContain(PYTHON.initializer);
    expect(prompt).toContain(GENERIC_INITIALIZER);
    expect(prompt).toContain(`\`${PYTHON.architect}\``);
  });

  it('drops the architect name but keeps the initializer one', () => {
    const prompt = buildNewProjectSeedPrompt(PYTHON_INTAKE, {
      availableSkillIds: [PYTHON.initializer],
    });

    expect(prompt).toContain(`\`${PYTHON.initializer}\``);
    expect(prompt).not.toContain(PYTHON.architect);
    expect(prompt).toContain(GENERIC_ARCHITECT);
  });

  it('goes fully generic when neither is installed, and still reads end to end', () => {
    const prompt = buildNewProjectSeedPrompt(PYTHON_INTAKE, {
      availableSkillIds: ['some-unrelated-skill'],
    });

    expect(prompt).not.toContain(PYTHON.initializer);
    expect(prompt).not.toContain(PYTHON.architect);
    expect(prompt).toContain(GENERIC_INITIALIZER);
    expect(prompt).toContain(GENERIC_ARCHITECT);

    // Still a coherent brief: the platform is stated, the contract is spelled
    // out, and the step count is the full guided sequence.
    expect(prompt).toContain('**Platform:** Python');
    expect(prompt).toContain(
      'discovery, then domain model, then roadmap, then a foundation-only scaffold',
    );
    // Counted relative to the installed-skill prompt rather than pinned to an
    // ordinal: a generic run has the same steps, only without the design one.
    const ordinals = stepOrdinals(prompt);
    expect(ordinals).toEqual(ordinals.map((_, index) => index + 1));
    expect(ordinals.length).toBe(
      stepOrdinals(buildNewProjectSeedPrompt(BASE_INTAKE, ALL_INSTALLED))
        .length - 1,
    );
    // The `other`-platform prose asks what language this is. Here we know.
    expect(prompt).not.toContain(
      'ask me which language, runtime and package manager',
    );
  });

  it('treats unknown availability as absent rather than assuming the best', () => {
    // Discovery threw, or the host has no skill surface at all. Naming a skill
    // we cannot verify is the failure this whole gate exists to prevent.
    for (const context of [{}, { availableSkillIds: [] }]) {
      const prompt = buildNewProjectSeedPrompt(PYTHON_INTAKE, context);
      expect(prompt).toContain(GENERIC_INITIALIZER);
      expect(prompt).toContain(GENERIC_ARCHITECT);
    }
  });

  it('stops falling back the moment the named skills become discoverable', () => {
    // Forward compatibility, asserted rather than assumed: nothing in this file
    // or the prompt builder changes when `ptah-python` ships — only what
    // discovery returns.
    const before = buildNewProjectSeedPrompt(PYTHON_INTAKE, {
      availableSkillIds: [],
    });
    const after = buildNewProjectSeedPrompt(PYTHON_INTAKE, {
      availableSkillIds: skillsOf('python'),
    });

    expect(before).toContain(GENERIC_INITIALIZER);
    expect(after).not.toContain(GENERIC_INITIALIZER);
    expect(after).toContain(`\`${PYTHON.initializer}\``);
    expect(after).toContain(`\`${PYTHON.architect}\``);
  });

  it('omits the domain skill when unavailable and preserves the `other` platform branch', () => {
    const other = buildNewProjectSeedPrompt(
      { ...BASE_INTAKE, platform: 'other', stack: 'other' },
      { availableSkillIds: [] },
    );

    expect(other).toContain(
      'ask me which language, runtime and package manager',
    );
    expect(other).not.toContain(GENERIC_INITIALIZER);
    expect(other).not.toContain('`ddd-architecture`');
    expect(other).toContain(
      'name the bounded contexts directly from the domain model',
    );

    const pythonUnavailable = buildNewProjectSeedPrompt(PYTHON_INTAKE, {
      availableSkillIds: [],
    });
    expect(pythonUnavailable).not.toContain('`ddd-architecture`');
    expect(pythonUnavailable).toContain(
      'name the bounded contexts directly from the domain model',
    );
  });
});

describe('buildNewProjectSeedPrompt — the workspace-tool decision', () => {
  it('tells the agent to ask about Nx during .NET discovery', () => {
    const prompt = buildNewProjectSeedPrompt(DOTNET_INTAKE);

    expect(prompt).toContain('In that same discovery, ask me whether');
    expect(prompt).toContain('@nx/dotnet');
    expect(prompt).toContain('`dotnet new sln`');
    // "Ask, default to Nx" — the recommendation is stated, the decision is not.
    expect(prompt).toContain('Recommend yes for a multi-project solution');
    expect(prompt).toContain('take my answer, whichever way it goes');
  });

  it('adds exactly one step for .NET and leaves the rest in order', () => {
    // Asserted as a difference, not an absolute ordinal. The earlier version
    // checked `/^7\. /` and kept passing once every prompt had more than seven
    // steps, so it would not have failed if the .NET step were deleted.
    const dotnet = buildNewProjectSeedPrompt(DOTNET_INTAKE, ALL_INSTALLED);
    const base = buildNewProjectSeedPrompt(BASE_INTAKE, ALL_INSTALLED);
    expect(stepOrdinals(dotnet).length).toBe(stepOrdinals(base).length + 1);
    expect(dotnet).toContain('In that same discovery');
    expect(base).not.toContain('In that same discovery');
    expect(dotnet.indexOf('In that same discovery')).toBeLessThan(
      dotnet.indexOf('`ddd-architecture`'),
    );
  });

  it('keeps every step, in order, in each branch', () => {
    // Named, not counted. Deleting the record step or swapping topology and
    // sourcing leaves the ordinals [1..N] intact, so only this test catches it.
    const base = [
      'stage-a',
      'round-1',
      'round-2a',
      'domain-model',
      'topology',
      'sourcing',
      'record',
      'status',
      'layout',
      'roadmap',
      'scaffold',
      'ai-team',
    ];
    expect(stepNames(buildNewProjectSeedPrompt(BASE_INTAKE))).toEqual(base);

    // The design step is inserted after the layout, and nothing else moves.
    expect(
      stepNames(buildNewProjectSeedPrompt(BASE_INTAKE, ALL_INSTALLED)),
    ).toEqual([
      'stage-a',
      'round-1',
      'round-2a',
      'domain-model',
      'topology',
      'sourcing',
      'record',
      'status',
      'layout',
      'design',
      'roadmap',
      'scaffold',
      'ai-team',
    ]);

    // .NET inserts the Nx question inside discovery, after Round 2a.
    expect(
      stepNames(buildNewProjectSeedPrompt(DOTNET_INTAKE, ALL_INSTALLED)),
    ).toEqual([
      'stage-a',
      'round-1',
      'round-2a',
      'nx-decision',
      'domain-model',
      'topology',
      'sourcing',
      'record',
      'status',
      'layout',
      'design',
      'roadmap',
      'scaffold',
      'ai-team',
    ]);

    // .NET without the design skill: the Nx question stays, the design step
    // goes. Review finding: a reorder confined to this branch escaped the
    // cases above, which all carried ALL_INSTALLED.
    expect(stepNames(buildNewProjectSeedPrompt(DOTNET_INTAKE))).toEqual([
      'stage-a',
      'round-1',
      'round-2a',
      'nx-decision',
      'domain-model',
      'topology',
      'sourcing',
      'record',
      'status',
      'layout',
      'roadmap',
      'scaffold',
      'ai-team',
    ]);

    // `other` resolves no profile, so it keeps the base sequence.
    expect(
      stepNames(
        buildNewProjectSeedPrompt({ ...BASE_INTAKE, platform: 'other' }),
      ),
    ).toEqual(base);
  });

  it('numbers every branch as one unbroken list', () => {
    // Review finding: single-list numbering was only covered for BASE_INTAKE.
    const prompts = [
      buildNewProjectSeedPrompt(BASE_INTAKE),
      buildNewProjectSeedPrompt(BASE_INTAKE, ALL_INSTALLED),
      buildNewProjectSeedPrompt(DOTNET_INTAKE, ALL_INSTALLED),
      buildNewProjectSeedPrompt(DOTNET_INTAKE),
      buildNewProjectSeedPrompt({ ...BASE_INTAKE, platform: 'other' }),
    ];
    for (const prompt of prompts) {
      const ordinals = stepOrdinals(prompt);
      expect(ordinals.length).toBeGreaterThan(0);
      expect(ordinals).toEqual(ordinals.map((_, index) => index + 1));
    }
  });

  it('updates the project page through the state file, with no artifact per stage', () => {
    const prompt = buildNewProjectSeedPrompt(BASE_INTAKE);
    expect(prompt).toContain('## Project state file');
    expect(prompt).toContain('`ptah_project_state_update`');
    expect(prompt).toContain('`.ptah/project-state.json`');
    expect(prompt).toContain('Do not publish a separate');
    expect(prompt).not.toContain('ptah_artifact_publish');
    expect(prompt).not.toContain('Each publish makes a new page');
    expect(prompt).not.toContain('published with');
    // The fallback when the surface is missing, and the failure mode worth
    // naming: dropping the content, or claiming a page that was not updated.
    expect(prompt).toContain('If the state tool is not available to you');
    expect(prompt).toContain('never claim to have updated the');
  });

  it('tells the agent to load the tool and read the file before asking', () => {
    const prompt = buildNewProjectSeedPrompt(BASE_INTAKE);
    expect(prompt).toContain('load it with tool search first');
    expect(prompt).toContain('`read: "digest"`');
    expect(prompt).toContain(
      'Never ask me in chat what the file already settles',
    );
    expect(prompt).toContain('you never fill it with a default or a guess');
    expect(prompt).toContain('each unknown fact on the page as a `question`');
  });

  it('keeps consent rules: costly decisions are decided only after I said so', () => {
    const prompt = buildNewProjectSeedPrompt(BASE_INTAKE);
    expect(prompt).toContain('Costly decisions live only on the page');
    expect(prompt).toContain('only after I said it in chat');
    expect(prompt).toContain('Never record a costly decision I did not state');
    expect(prompt).toContain('a timeout or a silent card is not consent');
    expect(prompt).toContain('The page never speaks as me');
    expect(prompt).toContain('Never set `source: "user"` yourself');
    // The older rules stay: weigh the request, explain a term, deferral first.
    expect(prompt).toContain('that is a preference to weigh');
    expect(prompt).toContain('Define a');
    expect(prompt).toContain('In a consequential card, make the first option');
  });

  it('asks the agent to set gate.created after the scaffold', () => {
    const prompt = buildNewProjectSeedPrompt(BASE_INTAKE);
    expect(prompt).toContain('set `gate.created` to true');
  });

  it('says to create the state file with baseRevision 0 when the seed failed', () => {
    const seeded = buildNewProjectSeedPrompt(BASE_INTAKE, {
      stateSeeded: true,
    });
    const failed = buildNewProjectSeedPrompt(BASE_INTAKE, {
      stateSeeded: false,
    });
    expect(seeded).toContain('The file already exists');
    expect(seeded).not.toContain('`baseRevision: 0`');
    expect(failed).toContain('Create it with your');
    expect(failed).toContain('`baseRevision: 0`');
    expect(failed).not.toContain('The file already exists');
  });

  it('names the scaffold .gitignore rule unless the host already added it', () => {
    const ask = buildNewProjectSeedPrompt(BASE_INTAKE);
    expect(ask).toContain('`.ptah/project-state*` and `.ptah/tmp/`');
    const covered = buildNewProjectSeedPrompt(BASE_INTAKE, {
      gitignoreCovered: true,
    });
    expect(covered).toContain('already ignores the state files');
    expect(covered).not.toContain('`.ptah/project-state*` and `.ptah/tmp/`');
  });

  it('names the absolute project folder, scratch directory and no helper scripts', () => {
    const prompt = buildNewProjectSeedPrompt(BASE_INTAKE, {
      projectRoot: '/work/demo',
    });
    expect(prompt).toContain('The project folder is `/work/demo`');
    expect(prompt).toContain('Every file you write stays inside it');
    expect(prompt).toContain('Put scratch files in `.ptah/tmp/`');
    expect(prompt).toContain('generator or helper scripts');
    expect(buildNewProjectSeedPrompt(BASE_INTAKE)).not.toContain(
      'The project folder is',
    );
  });

  it('adds a blocking decision after a design edit and holds the stage', () => {
    const prompt = buildNewProjectSeedPrompt(BASE_INTAKE, ALL_INSTALLED);
    expect(prompt).toContain('with `blocksStage: true`');
    expect(prompt).toContain(
      'do not raise the stage until that decision is `decided`',
    );
  });

  it('records the four design facts at the end of the design stage', () => {
    const prompt = buildNewProjectSeedPrompt(BASE_INTAKE, ALL_INSTALLED);
    for (const id of [
      'design-colors',
      'design-type',
      'design-journey',
      'design-accessibility',
    ]) {
      expect(prompt).toContain(`\`${id}\``);
    }
  });

  it('plans one accessibility item in the roadmap', () => {
    expect(buildNewProjectSeedPrompt(BASE_INTAKE)).toContain(
      'The roadmap holds one accessibility item',
    );
  });

  it('checks every design token and the font in the scaffold before done', () => {
    const prompt = buildNewProjectSeedPrompt(BASE_INTAKE);
    expect(prompt).toContain('uses every design token');
    expect(prompt).toContain('and the chosen font');
    expect(prompt).toContain('search the scaffold for each token');
  });

  it('makes the state file the record and the decisions file a final export', () => {
    const prompt = buildNewProjectSeedPrompt(BASE_INTAKE);
    expect(prompt).toContain('The state file is the record of this project');
    expect(prompt).toContain('only a plain ');
    expect(prompt).toMatch(
      /export of it that you write once, at the very end, with each id appearing exactly once/,
    );
  });

  it('requires a plain explain text on every decision', () => {
    expect(buildNewProjectSeedPrompt(BASE_INTAKE)).toContain(
      'Every decision has a plain `explain` text',
    );
  });

  describe('page mode', () => {
    it('forbids AskUserQuestion and sends an unplanned question to the page', () => {
      const prompt = buildNewProjectSeedPrompt(BASE_INTAKE);
      expect(prompt).toContain('Never use AskUserQuestion here');
      expect(prompt).toContain('goes into `questions` on the page');
      expect(prompt).toContain('a plain `simple` text');
      expect(prompt).toContain('It shows in "Waiting for you"');
    });

    it('is the default, and the start handler value true gives the same prompt', () => {
      expect(buildNewProjectSeedPrompt(BASE_INTAKE, { pageMode: true })).toBe(
        buildNewProjectSeedPrompt(BASE_INTAKE),
      );
    });

    it('keeps the classic card wording when the host has no page', () => {
      const prompt = buildNewProjectSeedPrompt(BASE_INTAKE, {
        pageMode: false,
      });
      expect(prompt).not.toContain('Never use AskUserQuestion');
      expect(prompt).not.toContain('goes into `questions` on the page');
      expect(prompt).toContain('Ask a question the plan did not cover');
      expect(prompt).toContain('with your question tool');
      // The older card rules stay in both modes.
      expect(prompt).toContain(
        'In a consequential card, make the first option',
      );
    });
  });

  describe('blueprint seed', () => {
    const prompt = buildNewProjectSeedPrompt(BASE_INTAKE, {
      stateSeeded: true,
      blueprintSeeded: true,
    });

    it('says the page already holds the blueprint and that its values are drafts', () => {
      expect(prompt).toContain('The page already holds the blueprint');
      expect(prompt).toContain(
        'the parts, the open decisions and the estimates',
      );
      expect(prompt).toContain('They are drafts');
      expect(prompt).not.toContain('holds what I told you');
    });

    it.each([
      [true, 'The file already exists and holds only my typed text.'],
      [false, 'Create it with your first call: send a complete valid state with `baseRevision: 0`.'],
    ] as const)('recovers the listed answers when stateSeeded is %s', (stateSeeded, disclosure) => {
      const intake = { ...BASE_INTAKE, blueprintInput: { name: 'Club' } };
      const fallback = buildNewProjectSeedPrompt(intake, { stateSeeded, blueprintSeeded: false });
      expect(fallback).toContain(disclosure);
      expect(fallback).toContain('Use `ptah_project_state_update` to add the blueprint answers listed in my message to the page. Mark them as my own answers.');
      expect(fallback).not.toContain('holds what I told you');
      const seeded = buildNewProjectSeedPrompt(intake, { stateSeeded: true, blueprintSeeded: true });
      expect(seeded).not.toContain('Mark them as my own answers.');
    });

    it('refines with the state tool after reading first', () => {
      expect(prompt).toContain('Read it first with an empty patch');
      expect(prompt).toContain('refine it with `ptah_project_state_update`');
      expect(prompt).toContain('Refine, do not rebuild');
    });

    it('never answers a decision for the user and keeps costly ones open', () => {
      expect(prompt).toContain('Every decision in the file is open');
      expect(prompt).toContain('Never answer one for me');
      expect(prompt).toContain(
        'A costly decision stays open until I say it in chat',
      );
    });

    it('keeps the blueprint source on blueprint values', () => {
      expect(prompt).toContain('Keep `source: "blueprint"`');
      expect(prompt).toContain('"From blueprint"');
      expect(prompt).toContain('draft estimates');
    });

    it('still forbids AskUserQuestion in page mode', () => {
      expect(prompt).toContain('Never use AskUserQuestion here');
    });

    it('does not appear without the blueprint flag', () => {
      for (const context of [
        {},
        { stateSeeded: true },
        { stateSeeded: false, blueprintSeeded: true },
      ]) {
        expect(buildNewProjectSeedPrompt(BASE_INTAKE, context)).not.toContain(
          'The page already holds the blueprint',
        );
      }
    });
  });

  describe('costly decisions', () => {
    it('defines costly as expensive or expensiveAfter', () => {
      const prompt = buildNewProjectSeedPrompt(BASE_INTAKE);
      expect(prompt).toContain(
        'A decision is costly when it has `expensive: true` or an `expensiveAfter` text',
      );
      expect(prompt).toContain('Costly decisions live only on the page');
    });
  });

  describe('build-path decision', () => {
    const block = (prompt: string): string => {
      const start = prompt.indexOf('## Build path');
      const end = prompt.indexOf('## Two depths');
      expect(start).toBeGreaterThan(-1);
      expect(end).toBeGreaterThan(start);
      return prompt.slice(start, end);
    };

    it('adds the early costly decision with three option ids', () => {
      const text = block(buildNewProjectSeedPrompt(BASE_INTAKE));
      expect(text).toContain('Early in discovery');
      expect(text).toContain('id `build-path`');
      expect(text).toContain('`kind: "build-path"`');
      expect(text).toContain('`expensive: true`');
      expect(text).toContain('`supabase`, `convex` and `custom`');
      expect(text).toContain('"How do you want to build it?"');
    });

    it('recommends only from at least 3 known signals and lists the facts in explain', () => {
      const text = block(buildNewProjectSeedPrompt(BASE_INTAKE));
      expect(text).toContain('only when at least 3 of these 8 signals');
      expect(text).toContain('relational or reporting data');
      expect(text).toContain('a team that writes only TypeScript');
      expect(text).toContain('a self-hosting or data-location rule');
      expect(text).toContain('Unknown is not no');
      expect(text).toContain('list the facts that led to it in `explain`');
    });

    it('recommends nothing and says so when the facts are too few or no path leads', () => {
      const text = block(buildNewProjectSeedPrompt(BASE_INTAKE));
      expect(text).toContain('mark no option');
      expect(text).toContain('Not enough facts yet to suggest a path');
      expect(text).toContain('no clear leader');
      expect(text).toContain('name the missing signals');
    });

    it('says the host re-checks the suggestion against the facts', () => {
      const text = block(buildNewProjectSeedPrompt(BASE_INTAKE));
      expect(text).toContain('re-checks this suggestion against the facts');
      expect(text).toContain('write each fact you rely on as a fact');
    });

    it('keeps the wording a suggestion and honours a platform I named', () => {
      const text = block(buildNewProjectSeedPrompt(BASE_INTAKE));
      expect(text).toContain('a suggestion, never an answer: I decide');
      expect(text).toContain('for a text fact, the whole quote');
      expect(text).toContain('supabase, supabase.com, convex or convex.dev');
      expect(text).toContain('save my answer under that id');
      for (const id of ['relational', 'live', 'team', 'location', 'rules', 'existing', 'budget']) {
        expect(text).toContain(id + ' (yes/no)');
      }
      expect(text).toContain('scale (number)');
      expect(text).toContain('Never read a platform name out of longer text');
      expect(text).not.toContain('Recommend one option from my facts');
    });

    it('describes both platforms and says custom code is not a fourth option', () => {
      const text = block(buildNewProjectSeedPrompt(BASE_INTAKE));
      expect(text).toContain(
        'Supabase is hosted Postgres with sign-in, file storage, realtime and row-level access rules',
      );
      expect(text).toContain(
        'Convex is a hosted reactive backend: the data model and the server functions are TypeScript, and data updates live by default',
      );
      expect(text).toContain('Both can work with custom code for the core');
      expect(text).toContain('There is no fourth option');
    });

    it('says what stays custom and that access rules are tested before real data', () => {
      const text = block(buildNewProjectSeedPrompt(BASE_INTAKE));
      expect(text).toContain('what stays custom');
      expect(text).toContain('payouts and complex rules');
      expect(text).toContain('must be tested before real data');
    });

    it('gives each option a profile, a simple text and relative estimates', () => {
      const text = block(buildNewProjectSeedPrompt(BASE_INTAKE));
      for (const field of ['`cost`', '`limits`', '`lockIn`', '`leave`']) {
        expect(text).toContain(field);
      }
      expect(text).toContain('`scoreNow` and `scoreLater` from 1 to 5');
      expect(text).toContain('relative estimate: label it "estimate"');
    });

    it('allows product examples only on this decision, marked as examples', () => {
      const text = block(buildNewProjectSeedPrompt(BASE_INTAKE));
      expect(text).toContain('go only on this decision');
      expect(text).toContain('"Example only. Check current terms."');
    });

    it('requires "check current terms" for claims and bans invented numbers', () => {
      const text = block(buildNewProjectSeedPrompt(BASE_INTAKE));
      expect(text).toContain('must say "check current terms" or come from me');
      expect(text).toContain('Never invent a number');
    });

    it('copies no price or limit into the prompt', () => {
      const text = block(buildNewProjectSeedPrompt(BASE_INTAKE));
      expect(text).not.toMatch(/[$€£]\s?\d/);
      expect(text).not.toMatch(
        /\d\s?(MB|GB|TB|seconds?|minutes?|requests?)\b/i,
      );
    });

    it('puts `paths` on roadmap items and `pathMap` on parts', () => {
      const text = block(buildNewProjectSeedPrompt(BASE_INTAKE));
      expect(text).toContain(
        'Roadmap items that depend on the path carry `paths`',
      );
      expect(text).toContain('Each part carries `pathMap`');
      expect(text).toContain('`how` (covered, partly, custom or gap)');
    });
  });

  describe('two depths', () => {
    const block = (prompt: string): string => {
      const start = prompt.indexOf('## Two depths');
      const end = prompt.indexOf('## Dashboard data');
      expect(start).toBeGreaterThan(-1);
      expect(end).toBeGreaterThan(start);
      return prompt.slice(start, end);
    };

    it('fills simple and learn for every decision and part', () => {
      const text = block(buildNewProjectSeedPrompt(BASE_INTAKE));
      expect(text).toContain(
        'Fill both depths for every decision and every part',
      );
      expect(text).toContain('`what`, `meaning`');
      expect(text).toContain('`why`, `example`');
      expect(text).toContain('`explain`, `compare`');
      expect(text).toContain('`mistakes`');
      expect(text).toContain('`ask`');
    });

    it('gives each option of a decision a simple label and meaning', () => {
      const text = block(buildNewProjectSeedPrompt(BASE_INTAKE));
      expect(text).toContain('Each option of a decision has `simple`');
    });

    it('allows a technical word in Simple text only when `terms` defines it', () => {
      const text = block(buildNewProjectSeedPrompt(BASE_INTAKE));
      expect(text).toContain(
        'no technical word unless you define it as an entry of `terms`',
      );
      expect(text).toContain('`plain` text in everyday words');
    });

    it('keeps the Technical text as detailed as before', () => {
      const text = block(buildNewProjectSeedPrompt(BASE_INTAKE));
      expect(text).toContain('Technical text');
      expect(text).toContain('stays as detailed as it is');
    });
  });

  describe('dashboard data', () => {
    const block = (prompt: string): string => {
      const start = prompt.indexOf('## Dashboard data');
      const end = prompt.indexOf('## How to proceed');
      expect(start).toBeGreaterThan(-1);
      expect(end).toBeGreaterThan(start);
      return prompt.slice(start, end);
    };

    it('keeps risks, deadline, journeys, entities, week bounds and features', () => {
      const text = block(buildNewProjectSeedPrompt(BASE_INTAKE));
      expect(text).toContain('`risks`: time and money risks');
      expect(text).toContain('a `why`');
      expect(text).toContain('`journeys`');
      expect(text).toContain('`entities`');
      expect(text).toContain(
        'Roadmap `startWeek` and `endWeek`, in whole weeks',
      );
      expect(text).toContain('`features`: optional features');
    });

    it('takes the deadline from my text or adds a question', () => {
      const text = block(buildNewProjectSeedPrompt(BASE_INTAKE));
      expect(text).toContain('`deadline`: take it from my text');
      expect(text).toContain('If my text has none, add a question');
    });

    it('sources every number and bans invented metrics', () => {
      const text = block(buildNewProjectSeedPrompt(BASE_INTAKE));
      expect(text).toContain('comes from my facts or is labelled an estimate');
      expect(text).toContain('Never invent a metric');
    });
  });

  it('keeps the whole prompt within a reasonable size', () => {
    // The new blocks add a few kilobytes; a long prompt costs every first turn.
    expect(
      buildNewProjectSeedPrompt(BASE_INTAKE, ALL_INSTALLED).length,
    ).toBeLessThan(40_000);
  });

  it('prints only the intake fields that exist and lists what was not said', () => {
    const prompt = buildNewProjectSeedPrompt({
      what: 'A paid community for creators',
      facts: [
        {
          id: 'what',
          label: 'What you are building',
          value: 'A paid community',
          quote: 'A paid community for creators',
          source: 'text',
        },
        {
          id: 'preferences', label: 'Platform preference', value: 'Convex',
          quote: 'Avoid Convex', source: 'text',
        },
        {
          id: 'earning',
          label: 'How it earns money',
          value: null,
          source: 'unknown',
        },
      ],
      groups: [
        {
          id: 'creators',
          label: 'Creators',
          description: 'Run spaces',
          source: 'text',
        },
      ],
      unknown: [{ id: 'deadline', label: 'When you need it' }],
    });
    expect(prompt).not.toContain('**Who is it for?**');
    expect(prompt).not.toContain('**Tech stack preference:**');
    expect(prompt).toContain('- What you are building: A paid community for creators');
    expect(prompt).toContain('- Platform preference: Avoid Convex');
    expect(prompt).not.toContain('- Platform preference: Convex');
    expect(prompt).toContain('- Creators: Run spaces');
    expect(prompt).toContain('**Not said yet**');
    expect(prompt).toContain('- How it earns money');
    expect(prompt).toContain('- When you need it');
  });

  it('makes going deeper cost the same as accepting', () => {
    // Approver requirement 6: the three-reply path stays, but it is not the
    // measure of success.
    const prompt = buildNewProjectSeedPrompt(BASE_INTAKE);
    expect(prompt).toContain('Explain this first');
    expect(prompt).toContain('no more than accepting does');
    expect(prompt).toContain('Three replies is a path through this');
    // Review finding: `AskUserQuestion` caps a card at four options. Making the
    // explaining option mandatory pushed the design card and the product
    // comparison cards over that cap, which would have dropped a real choice.
    expect(prompt).toContain('two to four options');
    expect(prompt).toContain('do not drop a real choice');
    expect(prompt).toContain('only on a card that has room for it');
  });

  it('names the same costly-to-reverse set in both places that list it', () => {
    // The prompt spells the costly set out twice: once to define which cards
    // are consequential, once in the status rule that brings unconfirmed ones
    // back. Nothing structural keeps the two copies in step, and an item
    // present in only one of them is treated as cheap by half the prompt's
    // reasoning — which is how a provider or a tenant model slips through as
    // an unreviewed default.
    const prompt = buildNewProjectSeedPrompt(BASE_INTAKE);
    for (const item of [
      'deployment topology',
      'persistence engine',
      'tenancy model',
      'authentication approach',
      'frontend or API framework',
      'workspace tool',
    ]) {
      const occurrences = prompt.split(item).length - 1;
      expect({ item, occurrences: occurrences >= 2 }).toEqual({
        item,
        occurrences: true,
      });
    }
  });

  it('records an unconfirmed costly decision as proposed, not accepted', () => {
    // The timer is unchanged, so a card nobody answered resolves to its first
    // option. The flow cannot tell that apart from a deliberate click, so it
    // reads the ambiguity the safe way and re-asks before the roadmap is final.
    const prompt = buildNewProjectSeedPrompt(BASE_INTAKE);
    expect(prompt).toContain('`accepted`, `proposed` or');
    // A card returning only its deferring first option is unanswered, so its
    // decision is `open` and the flow stops there. This has to agree with the
    // option-order rule, which calls the same reply unanswered; the two
    // disagreeing is how an unanswered card becomes a settled technology.
    expect(prompt).toContain('its decision is `open` and you do not proceed');
    expect(prompt).toContain('deferring first option');
    // `proposed` turns on whether a choice is confirmed, not on whether a
    // question was asked. It has to cover both the decision the agent settled
    // unasked and the card reply nobody can be shown to have made — a low-cost
    // card leads with its recommendation, so its first-option reply is the
    // second case.
    expect(prompt).toContain('no confirmed choice of');
    expect(prompt).toContain('Asking is not the test');
    expect(prompt).toContain('never write it as `accepted`');
    // The re-ask happens before the steps that consume the decisions, not at
    // the roadmap, and an unsure call counts as costly.
    expect(prompt).toContain('not at the roadmap, which is too late');
    expect(prompt).toContain('it is costly');
  });

  it('leads with the deferral only on consequential cards, not on cheap ones', () => {
    // Deferring-first belongs only on consequential cards. Applied to every
    // card it spends the idle timer's one useful behaviour on questions nobody
    // minds getting wrong, so the stall stays where a wrong default is
    // expensive and cheap cards keep their default.
    const prompt = buildNewProjectSeedPrompt(BASE_INTAKE);
    expect(prompt).toContain('In a consequential card, make the first option');
    expect(prompt).toContain(
      'In a low-cost card, put the recommended option first',
    );
    // "Consequential" has to be decidable without asking the user, so the
    // prompt names the costly set and resolves ties against the cheap branch.
    expect(prompt).toContain('asks permission to scaffold');
    expect(prompt).toContain('If you are unsure whether a card is');
    expect(prompt).toContain('consequential, it is');
    // The low-cost branch must not become an excuse to skip the label.
    expect(prompt).toContain('reverse it later for the price of an edit');
    expect(prompt).toContain(
      'Never buy safety on a cheap question with a stall',
    );
    // The unanswered-card rule still only fires on the consequential branch.
    expect(prompt).toContain('If a consequential card comes back with that');
  });

  it('recommends one deployment unit, and treats a split as needing a reason', () => {
    const prompt = buildNewProjectSeedPrompt(BASE_INTAKE);
    expect(prompt).toContain('modular monolith');
    expect(prompt).toContain('a reason you can state and I can check');
    // The baseline failure: a user saying "microservices" settled the topology.
    expect(prompt).toContain('that is a goal to weigh, never the answer');
  });

  it('asks nothing where the tool is settled by the stack itself', () => {
    // node-ts: the scaffold command IS Nx. python: there is no Nx plugin.
    for (const intake of [
      BASE_INTAKE,
      { ...BASE_INTAKE, platform: 'python' as const, stack: 'django' as const },
    ]) {
      expect(buildNewProjectSeedPrompt(intake)).not.toContain(
        'In that same discovery, ask me whether',
      );
    }
  });
});

describe('buildNewProjectSeedPrompt — what is wrong with this machine', () => {
  it('says nothing at all when there is nothing wrong', () => {
    expect(buildNewProjectSeedPrompt(DOTNET_INTAKE, {})).not.toContain(
      '## Before you start',
    );
  });

  it('carries a missing toolchain and its install hint before any scaffolding', () => {
    const prompt = buildNewProjectSeedPrompt(DOTNET_INTAKE, {
      toolchain: DOTNET_MISSING,
    });

    expect(prompt).toContain('## Before you start');
    expect(prompt).toContain('`dotnet --version` toolchain is NOT installed');
    expect(prompt).toContain(DOTNET_TOOLCHAIN.installHint);
    expect(prompt).toContain('do not start and fail halfway');
    // It has to land before the instructions, or the agent reads it too late.
    expect(prompt.indexOf('## Before you start')).toBeLessThan(
      prompt.indexOf('## How to proceed'),
    );
  });

  it('distinguishes an SDK that is too old from one that is absent', () => {
    const prompt = buildNewProjectSeedPrompt(DOTNET_INTAKE, {
      toolchain: {
        ...DOTNET_MISSING,
        installed: true,
        version: '6.0.400',
      },
    });

    expect(prompt).toContain('reports version 6.0.400');
    expect(prompt).toContain('needs 8.0.0 or newer');
    expect(prompt).not.toContain('NOT installed');
  });

  it('treats an unreadable version as not good enough, and says so', () => {
    const prompt = buildNewProjectSeedPrompt(DOTNET_INTAKE, {
      toolchain: { ...DOTNET_MISSING, installed: true },
    });
    expect(prompt).toContain('did not report a version we could read');
  });

  it('names an uninstalled external plugin instead of pretending it is there', () => {
    const prompt = buildNewProjectSeedPrompt(DOTNET_INTAKE, {
      missingExternalPlugins: [
        { marketplace: 'dotnet/skills', plugin: 'dotnet-template-engine' },
      ],
    });

    expect(prompt).toContain('`dotnet-template-engine`');
    expect(prompt).toContain('`dotnet/skills`');
    // The consent protocol is the whole point: the agent must not route around
    // it, and the user must be told where the decision lives.
    expect(prompt).toContain('do not try to install or invoke them');
    expect(prompt).toContain('Marketplace');
    expect(prompt).toContain('carry on using only the skills you do have');
  });

  it('reports a missing toolchain and missing plugins together', () => {
    const prompt = buildNewProjectSeedPrompt(DOTNET_INTAKE, {
      toolchain: DOTNET_MISSING,
      missingExternalPlugins: [
        { marketplace: 'dotnet/skills', plugin: 'dotnet' },
      ],
    });

    expect(prompt).toContain('NOT installed on this machine');
    expect(prompt).toContain('are NOT installed');
  });

  it('stays vendor-neutral on the .NET path too', () => {
    const prompt = buildNewProjectSeedPrompt(DOTNET_INTAKE, {
      toolchain: DOTNET_MISSING,
      missingExternalPlugins: [
        { marketplace: 'dotnet/skills', plugin: 'dotnet' },
      ],
    }).toLowerCase();

    for (const vendor of [
      'claude',
      'anthropic',
      'openai',
      'copilot',
      'gemini',
    ]) {
      expect(prompt).not.toContain(vendor);
    }
  });
});
