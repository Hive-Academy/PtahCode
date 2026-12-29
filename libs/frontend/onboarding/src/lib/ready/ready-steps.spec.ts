import { READY_STEP_ORDER, STEP_URL } from './ready-steps';

it('offers the three setup routes in order', () => {
  expect(READY_STEP_ORDER.map((step) => STEP_URL[step])).toEqual([
    '/onboarding/ready',
    '/onboarding/ready/project',
    '/onboarding/ready/settings?area=cli',
  ]);
});
