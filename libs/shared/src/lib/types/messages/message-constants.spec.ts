import {
  BOTS_BOT_CHANGED_EVENT,
  BOTS_CONVERSATION_CHANGED_EVENT,
} from '../rpc-bots-conversation.schemas';
import { isDesktopOnlyMessageType, MESSAGE_TYPES } from './message-constants';

it.each([
  MESSAGE_TYPES.SPACE_NAVIGATE,
  MESSAGE_TYPES.SPACE_TEARDOWN,
  'space:future',
])('keeps %s out of remote pushes and replay', (type) => {
  expect(isDesktopOnlyMessageType(type)).toBe(true);
});

it.each([
  BOTS_CONVERSATION_CHANGED_EVENT,
  BOTS_BOT_CHANGED_EVENT,
  MESSAGE_TYPES.BOT_DRAFT_CHANGED,
  'bots:future',
])('keeps the bot push %s out of remote pushes and replay', (type) => {
  expect(isDesktopOnlyMessageType(type)).toBe(true);
});

it('does not classify ordinary push messages as desktop-only', () => {
  expect(isDesktopOnlyMessageType(MESSAGE_TYPES.BATCH)).toBe(false);
  expect(isDesktopOnlyMessageType(MESSAGE_TYPES.AUTOPILOT_CHANGED)).toBe(false);
  expect(isDesktopOnlyMessageType('chat:bots:future')).toBe(false);
  expect(isDesktopOnlyMessageType(undefined)).toBe(false);
});
