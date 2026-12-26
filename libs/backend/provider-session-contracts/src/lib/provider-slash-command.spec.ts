import {
  ANTIGRAVITY_COLD_START_CHAT_COMMANDS,
  expandSlashCommandTemplate,
  isProviderSlashTraversal,
  isValidProviderSlashCommandName,
  parseProviderSlashCommand,
  resolveAntigravitySlashCommand,
  type AntigravitySlashTemplateRef,
} from './provider-slash-command';

describe('provider-slash-command', () => {
  describe('isValidProviderSlashCommandName', () => {
    it('accepts valid names including dotted, underscored, colon, and hyphenated forms', () => {
      expect(isValidProviderSlashCommandName('compact')).toBe(true);
      expect(isValidProviderSlashCommandName('review.v2')).toBe(true);
      expect(isValidProviderSlashCommandName('ns:cmd_1-a')).toBe(true);
      expect(isValidProviderSlashCommandName('CLEAR')).toBe(true);
    });

    it('rejects empty, non-alpha-prefixed, path separators, over-long, and .. sequences', () => {
      expect(isValidProviderSlashCommandName('')).toBe(false);
      expect(isValidProviderSlashCommandName('1cmd')).toBe(false);
      expect(isValidProviderSlashCommandName('.hidden')).toBe(false);
      expect(isValidProviderSlashCommandName('foo..bar')).toBe(false);
      expect(isValidProviderSlashCommandName('../secret')).toBe(false);
      expect(isValidProviderSlashCommandName('foo/bar')).toBe(false);
      expect(isValidProviderSlashCommandName('foo\\bar')).toBe(false);
      expect(isValidProviderSlashCommandName(`a${'b'.repeat(128)}`)).toBe(false);
    });
  });

  describe('isProviderSlashTraversal', () => {
    it('returns true only when the first word starts with /.. or /\\..', () => {
      expect(isProviderSlashTraversal('/../secret')).toBe(true);
      expect(isProviderSlashTraversal('  /../secret arg')).toBe(true);
      expect(isProviderSlashTraversal('/..\\secret')).toBe(true);
      expect(isProviderSlashTraversal('/..')).toBe(true);
    });

    it('treats leading file paths and ordinary slash commands as non-traversal', () => {
      expect(isProviderSlashTraversal('/home/me/a.ts explain this')).toBe(false);
      expect(isProviderSlashTraversal('/src/../x.ts why')).toBe(false);
      expect(isProviderSlashTraversal('/review.v2 arg')).toBe(false);
      expect(isProviderSlashTraversal('/review.v2 ../other-arg')).toBe(false);
      expect(isProviderSlashTraversal('/clear')).toBe(false);
      expect(isProviderSlashTraversal('plain text ../path')).toBe(false);
      expect(isProviderSlashTraversal('/')).toBe(false);
    });
  });

  describe('parseProviderSlashCommand', () => {
    it('parses dotted names and preserves multiline arguments and literal $ sequences', () => {
      expect(parseProviderSlashCommand('/review.v2 arg')).toEqual({
        name: 'review.v2',
        folded: 'review.v2',
        args: 'arg',
      });
      const parsed = parseProviderSlashCommand(
        '  /Review.v2  line 1 $& $$ $1\n  indented line 2\n',
      );
      expect(parsed).toEqual({
        name: 'Review.v2',
        folded: 'review.v2',
        args: 'line 1 $& $$ $1\n  indented line 2',
      });
    });

    it('returns undefined for non-slash text, leading file paths, or invalid command names', () => {
      expect(parseProviderSlashCommand('hello /review')).toBeUndefined();
      expect(parseProviderSlashCommand('/')).toBeUndefined();
      expect(parseProviderSlashCommand('/../secret')).toBeUndefined();
      expect(parseProviderSlashCommand('/home/me/a.ts explain this')).toBeUndefined();
      expect(parseProviderSlashCommand('/src/../x.ts why')).toBeUndefined();
      expect(parseProviderSlashCommand('/foo/bar')).toBeUndefined();
    });
  });

  describe('expandSlashCommandTemplate', () => {
    it('replaces $ARGUMENTS via callback preserving literal $&, $$, $1 and multiline text', () => {
      const body = 'Check:\n$ARGUMENTS\nAnd again: $ARGUMENTS';
      const args = 'cost $& $$ $1\nsecond line';
      expect(expandSlashCommandTemplate(body, args)).toBe(
        'Check:\ncost $& $$ $1\nsecond line\nAnd again: cost $& $$ $1\nsecond line',
      );
    });

    it('does not recursively expand slash commands or skills inside arguments', () => {
      expect(expandSlashCommandTemplate('Run: $ARGUMENTS', '/clear && $ARGUMENTS')).toBe(
        'Run: /clear && $ARGUMENTS',
      );
    });

    it('appends args once separated by a blank line when $ARGUMENTS is absent', () => {
      expect(expandSlashCommandTemplate('Review this diff', 'src/a.ts\nsrc/b.ts')).toBe(
        'Review this diff\n\nsrc/a.ts\nsrc/b.ts',
      );
      expect(expandSlashCommandTemplate('Review this diff', '')).toBe(
        'Review this diff',
      );
    });

    it('returns undefined when the body or resulting expansion is blank', () => {
      expect(expandSlashCommandTemplate('   \n\t ', 'args')).toBeUndefined();
      expect(expandSlashCommandTemplate('$ARGUMENTS', '   ')).toBeUndefined();
      expect(expandSlashCommandTemplate('$ARGUMENTS', '')).toBeUndefined();
    });
  });

  describe('resolveAntigravitySlashCommand', () => {
    const projectCompact: AntigravitySlashTemplateRef = {
      name: 'compact',
      folded: 'compact',
      scope: 'project',
      description: 'Project compact',
    };
    const projectClear: AntigravitySlashTemplateRef = {
      name: 'clear',
      folded: 'clear',
      scope: 'project',
      description: 'Project clear',
    };
    const projectReview: AntigravitySlashTemplateRef = {
      name: 'review.v2',
      folded: 'review.v2',
      scope: 'project',
      description: 'Project review',
    };
    const templates = new Map<string, AntigravitySlashTemplateRef>([
      ['compact', projectCompact],
      ['clear', projectClear],
      ['review.v2', projectReview],
    ]);

    it('resolves /clear case-insensitively as local-clear ahead of native and template entries', () => {
      const res = resolveAntigravitySlashCommand({
        text: '/ClEaR now',
        snapshot: [{ name: 'clear', description: 'Native clear' }],
        seeds: ANTIGRAVITY_COLD_START_CHAT_COMMANDS,
        templates,
      });
      expect(res).toEqual({ kind: 'local-clear', name: 'ClEaR', args: 'now' });
    });

    it('protects cold-start seeds when snapshot is undefined', () => {
      const res = resolveAntigravitySlashCommand({
        text: '/compact focus',
        snapshot: undefined,
        seeds: ANTIGRAVITY_COLD_START_CHAT_COMMANDS,
        templates,
      });
      expect(res).toEqual({
        kind: 'native-compact',
        name: 'compact',
        args: 'focus',
      });
    });

    it('lets project compact.md win when snapshot is authoritative empty []', () => {
      const res = resolveAntigravitySlashCommand({
        text: '/compact focus',
        snapshot: [],
        seeds: ANTIGRAVITY_COLD_START_CHAT_COMMANDS,
        templates,
      });
      expect(res).toEqual({
        kind: 'template',
        name: 'compact',
        args: 'focus',
        template: projectCompact,
      });
    });

    it('resolves dotted template names and returns unknown for unadvertised/missing commands', () => {
      expect(
        resolveAntigravitySlashCommand({
          text: '/review.v2 diff',
          snapshot: [{ name: 'usage' }],
          seeds: ANTIGRAVITY_COLD_START_CHAT_COMMANDS,
          templates,
        }),
      ).toEqual({
        kind: 'template',
        name: 'review.v2',
        args: 'diff',
        template: projectReview,
      });

      expect(
        resolveAntigravitySlashCommand({
          text: '/nosuch arg',
          snapshot: [{ name: 'usage' }],
          seeds: ANTIGRAVITY_COLD_START_CHAT_COMMANDS,
          templates,
        }),
      ).toEqual({
        kind: 'unknown',
        name: 'nosuch',
        args: 'arg',
      });
    });
  });
});
