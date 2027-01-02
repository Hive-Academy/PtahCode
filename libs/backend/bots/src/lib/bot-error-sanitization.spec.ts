import { describePublicFailureCode } from './bot-error-sanitization';

describe('describePublicFailureCode', () => {
  it('explains why bots cannot act during desktop control', () => {
    expect(describePublicFailureCode('DESKTOP_GRANT_ACTIVE')).toBe(
      'DESKTOP_GRANT_ACTIVE: Desktop control is active. Bots cannot act until it ends.',
    );
  });
});
