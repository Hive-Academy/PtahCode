import { embedderThreadBudget } from './inference-budget';

describe('embedderThreadBudget', () => {
  it.each([
    [1, 1],
    [2, 1],
    [4, 1],
    [8, 2],
    [12, 3],
    [15, 3],
    [16, 4],
    [28, 4],
    [64, 4],
    [NaN, 1],
    [Infinity, 1],
    [0, 1],
    [-1, 1],
  ])('allocates a bounded share of %d CPUs', (cpus, expected) => {
    expect(embedderThreadBudget(cpus)).toBe(expected);
  });
});
