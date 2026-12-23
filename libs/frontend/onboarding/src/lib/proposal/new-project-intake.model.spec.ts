import { formatIntakeSummary } from './new-project-intake.model';

describe('formatIntakeSummary', () => {
  it.each([true, false])(
    'prefers the explicit deadline for fallback stateSeeded=%s',
    (stateSeeded) => {
      const summary = formatIntakeSummary(
        {
          what: 'A community',
          blueprintInput: {
            name: 'Club',
            gapAnswers: { deadline: '12 weeks', countries: 'Germany' },
            deadlineWeeks: 1,
          },
        },
        { stateSeeded },
      );

      expect(summary).toContain('Deadline: 1 weeks');
      expect(summary).not.toContain('12 weeks');
      expect(summary).toContain('countries: Germany');
    },
  );

  it.each([true, false])(
    'retains the deadline gap without explicit weeks for fallback stateSeeded=%s',
    (stateSeeded) => {
      const summary = formatIntakeSummary(
        {
          what: 'A community',
          blueprintInput: {
            name: 'Club',
            gapAnswers: { deadline: '12 weeks' },
          },
        },
        { stateSeeded },
      );

      expect(summary).toContain('deadline: 12 weeks');
    },
  );
});
