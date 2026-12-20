import { endsInOpenClause } from './open-clause';
import { isEchoOfSpeech } from './speech-echo';

describe('endsInOpenClause', () => {
  it.each([
    'check the build and',
    'I want to fix it, but',
    'check the build,',
    'there are two things:',
    'then I want you to run it so',
    'Then... ',
    'move it to the',
  ])('holds %j', (text) => expect(endsInOpenClause(text)).toBe(true));

  it.each([
    '',
    'check the build',
    'Check the build.',
    'Is it done?',
    'I think so.',
    'run the tests now',
    'yes, do that',
    'fine, then',
  ])('does not hold %j', (text) => expect(endsInOpenClause(text)).toBe(false));
});

describe('isEchoOfSpeech', () => {
  const spoken = [
    'The build finished and all tests passed.',
    'Two lanes are still running.',
  ];

  it('recognizes a run of the agent words, ignoring case and punctuation', () => {
    expect(isEchoOfSpeech('build finished, and all tests', spoken)).toBe(true);
    expect(isEchoOfSpeech('Two lanes are still running', spoken)).toBe(true);
  });

  it('does not call a short repeat of the agent words an echo', () => {
    expect(
      isEchoOfSpeech('run the tests', ['Should I run the tests now?']),
    ).toBe(false);
  });

  it('recognizes an echo that spans two neighbour sentences', () => {
    expect(isEchoOfSpeech('all tests passed two lanes are still', spoken)).toBe(
      true,
    );
  });

  it('does not call real speech or a short word an echo', () => {
    expect(isEchoOfSpeech('stop the build please', spoken)).toBe(false);
    expect(isEchoOfSpeech('tests passed', spoken)).toBe(false);
    expect(isEchoOfSpeech('', spoken)).toBe(false);
  });
});
