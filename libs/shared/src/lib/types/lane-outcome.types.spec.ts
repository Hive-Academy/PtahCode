import {
  LANE_FAILURE_CLASSES,
  OUTCOME_EFFORT_SOURCES,
  OUTCOME_MODEL_SOURCES,
  STORED_LANE_FAILURE_CLASSES,
} from './lane-outcome.types';

describe('lane outcome failure classes', () => {
  it('offers infrastructure to classifiers and retains user-stop in storage', () => {
    expect(LANE_FAILURE_CLASSES).toContain('infrastructure');
    expect(STORED_LANE_FAILURE_CLASSES).toEqual([...LANE_FAILURE_CLASSES, 'user-stop']);
  });
});

describe('lane outcome source values', () => {
  it('appends route without shifting existing model and effort indices', () => {
    expect(OUTCOME_MODEL_SOURCES).toEqual(['request', 'setting', 'ptah-default', 'cli-default', 'route']);
    expect(OUTCOME_EFFORT_SOURCES).toEqual(['request', 'setting', 'chat', 'role-default', 'chat-fallback', 'none', 'route']);
  });
});
