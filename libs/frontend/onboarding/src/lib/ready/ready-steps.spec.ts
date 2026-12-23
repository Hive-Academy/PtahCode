import { READY_STEP_ORDER, STEP_URL } from './ready-steps';

it('offers only existing setup routes before the Project cutover', () => {
  expect(READY_STEP_ORDER.map((step) => STEP_URL[step])).toEqual([
    '/onboarding/ready',
    '/onboarding/ready/settings?area=cli',
  ]);
});
