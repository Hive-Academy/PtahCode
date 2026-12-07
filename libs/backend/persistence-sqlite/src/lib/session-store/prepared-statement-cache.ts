import type { SqliteDatabase, SqliteStatement } from '../sqlite-connection.service';

/**
 * Prepared statements of the usage write path, cached per connection. The
 * replay demotion's provider CASE compiles to thousands of opcodes, so
 * preparing it per event cost more than running it. A connection object that
 * is closed and dropped takes its statements with it (WeakMap key).
 *
 * The write path builds its SQL from fixed fragments only; the one variable
 * shape is the model-row `NOT IN` list (at most 256 placeholders). The cap
 * clears a connection's statements if a caller ever exceeds that bound.
 */
const MAX_STATEMENTS_PER_CONNECTION = 512;
const statementsByConnection = new WeakMap<object, Map<string, SqliteStatement>>();

export function preparedStatement(db: Pick<SqliteDatabase, 'prepare'>, sql: string): SqliteStatement {
  let statements = statementsByConnection.get(db);
  if (statements === undefined) {
    statements = new Map();
    statementsByConnection.set(db, statements);
  }
  const cached = statements.get(sql);
  if (cached !== undefined) return cached;
  if (statements.size >= MAX_STATEMENTS_PER_CONNECTION) statements.clear();
  const statement = db.prepare(sql);
  statements.set(sql, statement);
  return statement;
}
