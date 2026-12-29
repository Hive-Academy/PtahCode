import { test, expect } from '../../support/fixtures';
import type { UiDriver } from '../../support/ui-driver';

/** Home -> start screen -> "Advanced" -> "Use the classic form instead". */
async function openClassicForm(ui: UiDriver): Promise<void> {
  await ui.goto('onboarding');
  await ui.page.getByTestId('onboarding-path-link-new-project').click();
  await expect(ui.page.getByTestId('project-start')).toBeVisible();
  await ui.page.getByTestId('advanced').locator('summary').click();
  await ui.page
    .getByRole('button', { name: 'Use the classic form instead' })
    .click();
  await expect(ui.page.getByTestId('new-project-intake')).toBeVisible();
}

const EMPTY_WORKSPACE_INITIALIZE = {
  workspaceEffectivelyEmpty: true,
  workspaceContext: {
    projectName: 'ptah-e2e-ws',
    projectType: 'unknown',
    frameworks: [],
    languages: [],
  },
  availableAgents: [],
  availableSkills: [],
  existingPresets: [],
  workspaceRoot: 'C:\\ptah-e2e-ws',
};

const START_TEXT =
  'A paid community where creators run their own spaces. We want to launch in three months.';

/** The reply shape of `harness:extract-facts` (see EXTRACTED_FACTS in the design preview fixtures). */
const EXTRACTED = {
  success: true,
  facts: [
    {
      id: 'f-launch',
      label: 'When to launch',
      value: 'In about three months',
      source: 'text',
      quote: 'We want to launch in three months.',
    },
    {
      id: 'f-where',
      label: 'Where it runs',
      value: null,
      source: 'unknown',
      why: 'Your text does not say if this is a website, an app or both.',
    },
  ],
  groups: [
    {
      id: 'g-creators',
      label: 'Creators',
      description: 'Run a space and set the price',
      source: 'text',
    },
  ],
};

test.describe('New project onboarding', () => {
  test('Home opens the classic form and requires a brief', async ({ ui }) => {
    await openClassicForm(ui);
    await ui.page.getByRole('button', { name: 'Continue' }).click();
    await expect(
      ui.page.getByTestId('new-project-intake').getByRole('alert'),
    ).toContainText('What are you building is required.');
  });

  test('submits the classic intake and opens a chat tab', async ({ ui }) => {
    await ui.mockRpc({
      'harness:initialize': {
        workspaceEffectivelyEmpty: true,
        workspaceContext: {
          projectName: 'ptah-e2e-ws',
          projectType: 'unknown',
          frameworks: [],
          languages: [],
        },
        availableAgents: [],
        availableSkills: [],
        existingPresets: [],
        workspaceRoot: 'C:\\ptah-e2e-ws',
      },
      'harness:start-new-project': {
        success: true,
        seedPrompt: 'Plan a scheduling tool.',
        plugins: {
          enabledBundled: [],
          missingExternal: [],
          availableSkillIds: [],
        },
      },
      'chat:start': { success: true },
    });
    await openClassicForm(ui);
    await ui.page
      .locator('#project-what')
      .fill('A scheduling tool for clinics');
    await ui.page.getByRole('button', { name: 'Continue' }).click();

    const call = await ui.waitForObservedCall('harness:start-new-project');
    expect(call.params).toEqual(
      expect.objectContaining({
        intake: expect.objectContaining({
          what: 'A scheduling tool for clinics',
          platform: 'node-ts',
          stack: 'recommend',
        }),
      }),
    );
    await expect(ui.page.locator('ptah-onboarding-shell')).toHaveCount(0);
    // A wizard tab shows its project page beside the chat, and a narrow pane
    // can hide the chat, so the chat only has to be mounted.
    await expect(ui.page.locator('ptah-chat-view')).toBeAttached();
  });

  test('submits the .NET platform and stack in the wire payload', async ({
    ui,
  }) => {
    await ui.mockRpc({
      'harness:initialize': {
        workspaceEffectivelyEmpty: true,
        workspaceContext: {
          projectName: 'ptah-e2e-ws',
          projectType: 'unknown',
          frameworks: [],
          languages: [],
        },
        availableAgents: [],
        availableSkills: [],
        existingPresets: [],
        workspaceRoot: 'C:\\ptah-e2e-ws',
      },
      'harness:start-new-project': {
        success: true,
        seedPrompt: 'Plan it',
        plugins: {
          enabledBundled: [],
          missingExternal: [],
          availableSkillIds: [],
        },
      },
      'chat:start': { success: true },
    });
    await openClassicForm(ui);
    const intake = ui.page.getByTestId('new-project-intake');
    await intake.locator('#project-what').fill('A clinic portal');
    await intake
      .getByRole('group', { name: 'Platform' })
      .getByRole('button', { name: '.NET' })
      .click();
    await intake
      .getByRole('group', { name: 'Stack' })
      .getByRole('button', { name: 'ASP.NET Core API only' })
      .click();
    await intake.getByRole('button', { name: 'Continue' }).click();
    const call = await ui.waitForObservedCall('harness:start-new-project');
    expect(call.params).toEqual(
      expect.objectContaining({
        intake: expect.objectContaining({
          platform: 'dotnet',
          stack: 'aspnetcore-api',
        }),
      }),
    );
    await expect(ui.page.locator('ptah-onboarding-shell')).toHaveCount(0);
    // A wizard tab shows its project page beside the chat, and a narrow pane
    // can hide the chat, so the chat only has to be mounted.
    await expect(ui.page.locator('ptah-chat-view')).toBeAttached();
  });

  test('requires free text when Other stack is chosen', async ({ ui }) => {
    await openClassicForm(ui);
    const intake = ui.page.getByTestId('new-project-intake');
    await intake.locator('#project-what').fill('An inventory tracker');
    await intake
      .getByRole('group', { name: 'Stack' })
      .getByRole('button', { name: 'Other' })
      .click();
    await intake.getByRole('button', { name: 'Continue' }).click();
    await expect(intake.getByRole('alert')).toContainText('Enter your stack.');
    await intake.locator('#project-stack-other').fill('Ruby on Rails');
    await expect(intake.locator('#project-stack-other-error')).toHaveCount(0);
  });

  test('the start screen reads the text, shows the facts and starts the project', async ({
    ui,
  }) => {
    await ui.mockRpc({
      'harness:initialize': EMPTY_WORKSPACE_INITIALIZE,
      'harness:extract-facts': EXTRACTED,
      'harness:start-new-project': {
        success: true,
        seedPrompt: 'Start the project from the confirmed facts.',
        plugins: {
          enabledBundled: [],
          missingExternal: [],
          availableSkillIds: [],
        },
      },
      'chat:start': { success: true },
    });
    await ui.goto('onboarding');
    await ui.page.getByTestId('onboarding-path-link-new-project').click();
    const start = ui.page.getByTestId('project-start');
    await expect(start).toBeVisible();
    await start.locator('#project-start-what').fill(START_TEXT);
    const continueButton = start.getByRole('button', {
      name: 'Continue with my text',
    });
    await expect(continueButton).toBeEnabled();
    await continueButton.click();

    const extract = await ui.waitForObservedCall('harness:extract-facts');
    expect(extract.params).toEqual(
      expect.objectContaining({ text: START_TEXT }),
    );
    const facts = ui.page.getByTestId('understood-facts');
    await expect(facts).toBeVisible();
    await expect(facts.getByTestId('fact-f-launch')).toContainText(
      'When to launch',
    );
    await expect(facts.getByTestId('unknown-count')).toHaveText(
      '1 fact is unknown.',
    );
    expect(await ui.getObservedCalls('harness:start-new-project')).toHaveLength(
      0,
    );

    await facts.getByRole('button', { name: 'Looks right, start' }).click();
    const call = await ui.waitForObservedCall('harness:start-new-project');
    const intake = (call.params as { intake: Record<string, unknown> }).intake;
    expect(intake).toEqual(
      expect.objectContaining({
        what: START_TEXT,
        facts: expect.arrayContaining([
          expect.objectContaining({
            id: 'what',
            value: START_TEXT,
            source: 'text',
          }),
          expect.objectContaining({
            id: 'f-launch',
            value: 'In about three months',
            source: 'text',
          }),
        ]),
        unknown: [expect.objectContaining({ id: 'f-where' })],
        groups: [expect.objectContaining({ id: 'g-creators' })],
      }),
    );
    // The start screen does not ask for these, so they stay absent.
    expect(intake).not.toHaveProperty('platform');
    expect(intake).not.toHaveProperty('stack');
    expect(intake).not.toHaveProperty('audience');
    await expect(ui.page.locator('ptah-onboarding-shell')).toHaveCount(0);
    await expect(ui.page.locator('ptah-chat-view')).toBeAttached();
    await expect(ui.page.locator('ptah-project-page-host')).toBeAttached();
  });

  test('the start screen asks for a description and reads nothing when it is empty', async ({
    ui,
  }) => {
    await ui.mockRpc({
      'harness:initialize': EMPTY_WORKSPACE_INITIALIZE,
      'harness:extract-facts': EXTRACTED,
      'harness:start-new-project': { success: true, seedPrompt: 'Plan it' },
    });
    await ui.goto('onboarding');
    await ui.page.getByTestId('onboarding-path-link-new-project').click();
    const start = ui.page.getByTestId('project-start');
    const continueButton = start.getByRole('button', {
      name: 'Continue with my text',
    });
    await expect(continueButton).toBeEnabled();
    await continueButton.click();
    await expect(
      start.getByRole('alert').filter({ hasText: 'Describe your project' }),
    ).toContainText('Describe your project to continue.');
    expect(await ui.getObservedCalls('harness:extract-facts')).toHaveLength(0);
    expect(await ui.getObservedCalls('harness:start-new-project')).toHaveLength(
      0,
    );
    await expect(start).toBeVisible();
  });
});
