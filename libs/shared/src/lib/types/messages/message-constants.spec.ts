import { isDesktopOnlyMessageType, MESSAGE_TYPES } from './message-constants';

it.each([
  MESSAGE_TYPES.SPACE_NAVIGATE,
  MESSAGE_TYPES.SPACE_TEARDOWN,
  'space:future',
])('keeps %s out of remote pushes and replay', (type) => {
  expect(isDesktopOnlyMessageType(type)).toBe(true);
});

it('does not classify ordinary push messages as desktop-only', () => {
  expect(isDesktopOnlyMessageType(MESSAGE_TYPES.BATCH)).toBe(false);
  expect(isDesktopOnlyMessageType(undefined)).toBe(false);
});
