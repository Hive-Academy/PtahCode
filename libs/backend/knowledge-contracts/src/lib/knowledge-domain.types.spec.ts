/**
 * The vocabulary must match migration 0104's `CHECK` constraints (batch B4).
 *
 * This is not a formality. Writing the first draft of
 * `knowledge-domain.types.ts` by hand produced two wrong unions — the review
 * verdict was `include`/`exclude` where the column says `keep`/`exclude`, and
 * the link role was the TARGET kind where the column says
 * `explains`/`implements` — and both would have failed at runtime with a
 * SQLite constraint error instead of at compile time. This spec reads the
 * migration's SQL text and pins each union to the constraint it mirrors, so
 * the next edit to either side fails here.
 *
 * It reads the migration as a FILE rather than importing it: a contracts
 * library must not depend on `persistence-sqlite`, and the dependency rules of
 * the workspace would rightly reject the import. The path is checked, so a
 * moved migration fails loudly instead of silently skipping the comparison.
 */
import * as fs from 'node:fs';
import * as path from 'node:path';
import {
  KNOWLEDGE_AGREEMENTS,
  KNOWLEDGE_BINDINGS,
  KNOWLEDGE_LINK_CONFIRMATIONS,
  KNOWLEDGE_LINK_ROLES,
  KNOWLEDGE_ORIGINS,
  KNOWLEDGE_QUALITY_STATUSES,
  KNOWLEDGE_REVIEW_DECISIONS,
  KNOWLEDGE_SOURCE_KINDS,
  KNOWLEDGE_STAGE_STATES,
  KNOWLEDGE_SYNC_STATES,
} from './knowledge-domain.types';

const MIGRATION_PATH = path.join(
  __dirname,
  '../../../persistence-sqlite/src/lib/migrations/0104_knowledge_store.ts',
);

/**
 * The values of the `CHECK (<column> IN (...))` constraint of `column`.
 *
 * Fails the test when the constraint is absent, so a renamed column cannot
 * make a comparison vacuous.
 */
function checkValues(sql: string, column: string): string[] {
  const match = new RegExp(
    `CHECK\\s*\\(\\s*${column}\\s+IN\\s*\\(([^)]*)\\)`,
    'i',
  ).exec(sql);
  if (!match) {
    throw new Error(
      `No "CHECK (${column} IN (...))" in 0104_knowledge_store.ts. The migration and this ` +
        `vocabulary must be edited together.`,
    );
  }
  return match[1]
    .split(',')
    .map((value) => value.trim().replace(/^'|'$/g, ''))
    .filter((value) => value.length > 0);
}

describe('the knowledge vocabulary matches migration 0104', () => {
  let sql: string;

  beforeAll(() => {
    expect(fs.existsSync(MIGRATION_PATH)).toBe(true);
    sql = fs.readFileSync(MIGRATION_PATH, 'utf8');
  });

  it.each([
    ['kind', () => KNOWLEDGE_SOURCE_KINDS],
    ['sync_state', () => KNOWLEDGE_SYNC_STATES],
    ['origin', () => KNOWLEDGE_ORIGINS],
    ['quality_status', () => KNOWLEDGE_QUALITY_STATUSES],
    ['binding', () => KNOWLEDGE_BINDINGS],
    ['role', () => KNOWLEDGE_LINK_ROLES],
    ['confirmation_status', () => KNOWLEDGE_LINK_CONFIRMATIONS],
    ['agreement', () => KNOWLEDGE_AGREEMENTS],
    ['decision', () => KNOWLEDGE_REVIEW_DECISIONS],
    ['state', () => KNOWLEDGE_STAGE_STATES],
  ] as const)('%s', (column, union) => {
    // Order matters as documentation, so compare in order, not as sets.
    expect([...union()]).toEqual(checkValues(sql, column));
  });

  it('fails loudly when a constraint is missing rather than passing silently', () => {
    expect(() => checkValues(sql, 'no_such_column')).toThrow(
      /must be edited together/,
    );
  });
});
