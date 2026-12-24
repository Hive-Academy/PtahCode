import { test, expect } from '../../support/fixtures';

test('a new-project wizard chat tells the host to send questions to the project page', async ({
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
      seedPrompt: 'Plan a route-planning app.',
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
  await expect(ui.page.getByTestId('project-start')).toBeVisible();
  await ui.page.getByTestId('advanced').locator('summary').click();
  await ui.page
    .getByRole('button', { name: 'Use the classic form instead' })
    .click();
  await ui.page.locator('#project-what').fill('A route-planning app');
  await ui.page.getByRole('button', { name: 'Continue', exact: true }).click();
  await expect(ui.page.locator('ptah-onboarding-shell')).toHaveCount(0);
  // A narrow pane can hide the chat beside the project page, so the chat only
  // has to be mounted.
  await expect(ui.page.locator('ptah-chat-view')).toBeAttached();

  // The wizard tab does not render question cards. The rule lives on the
  // wire: the start asks the host to send this session's questions to the
  // project page, where the host removes the question tool from the session.
  const call = await ui.waitForObservedCall('chat:start');
  expect(call.params).toEqual(
    expect.objectContaining({
      tabId: expect.any(String),
      questionCards: 'page',
    }),
  );
});
