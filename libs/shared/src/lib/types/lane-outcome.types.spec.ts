import { OUTCOME_EFFORT_SOURCES, OUTCOME_MODEL_SOURCES } from './lane-outcome.types';

describe('lane outcome source values', () => {
  it('appends route without shifting existing model and effort indices', () => {
    expect(OUTCOME_MODEL_SOURCES).toEqual(['request', 'setting', 'ptah-default', 'cli-default', 'route']);
    expect(OUTCOME_EFFORT_SOURCES).toEqual(['request', 'setting', 'chat', 'role-default', 'chat-fallback', 'none', 'route']);
  });
});
