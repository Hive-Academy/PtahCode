/**
 * The per-area decision state on a real migrated database (batch B8).
 *
 * The resolver tests use a fake port, so this is the only place that proves
 * migration 0104's `knowledge_decision_state` table exists, that the store
 * round-trips a state through it, and that the reader the host wires actually
 * reaches it. A fake-only suite would pass against a table that was never
 * created.
 */
import 'reflect-metadata';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import {
  MIGRATIONS,
  SqliteMigrationRunner,
  type SqliteDatabase,
} from '@ptah-extension/persistence-sqlite';
import { KnowledgeStore } from './knowledge.store';
import { KnowledgeStoreDecisionReader } from '../retrieval/store-decision-reader';

let Database:
  | (new (file: string) => SqliteDatabase & {
      loadExtension?: (p: string) => void;
    })
  | undefined;

/** better-sqlite3 is a native module; skip rather than fail where it is absent. */
function probeSqlite(): boolean {
  try {
    Database = require('better-sqlite3');
    const probe = new (Database as NonNullable<typeof Database>)(':memory:');
    probe.close();
    return true;
  } catch {
    return false;
  }
}
const maybe = probeSqlite() ? describe : describe.skip;

const logger = {
  info: jest.fn(),
  warn: jest.fn(),
  debug: jest.fn(),
  error: jest.fn(),
};

const SCOPE = '/workspace/project';

maybe('the decision state the user sets', () => {
  let root: string;
  let db: SqliteDatabase;
  let store: KnowledgeStore;

  beforeEach(async () => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'knowledge-decision-'));
    db = new (Database as NonNullable<typeof Database>)(
      path.join(root, 'ptah.db'),
    );
    db.pragma('foreign_keys = ON');
    await new SqliteMigrationRunner(
      db,
      logger as never,
      undefined,
      root,
    ).applyAll(MIGRATIONS, { vecExtensionLoaded: false });
    store = new KnowledgeStore({ db });
  });

  afterEach(() => {
    db.close();
    fs.rmSync(root, { recursive: true, force: true });
  });

  it('starts with nothing set, which is not the same as open', () => {
    expect(store.decisionStates(SCOPE)).toEqual([]);
    expect(store.decisionState(SCOPE, 'authentication')).toBeNull();
  });

  it('round-trips a product-accepted state with its product', () => {
    store.setDecisionState(
      SCOPE,
      'authentication',
      { branch: 'product-accepted', choice: 'Auth0' },
      1700,
    );

    expect(store.decisionState(SCOPE, 'authentication')).toEqual({
      area: 'authentication',
      branch: 'product-accepted',
      choice: 'Auth0',
      className: null,
      updatedAt: 1700,
    });
  });

  it('round-trips a class-accepted state with its class', () => {
    store.setDecisionState(
      SCOPE,
      'billing-model',
      { branch: 'class-accepted', className: 'payment processor' },
      1700,
    );

    expect(store.decisionState(SCOPE, 'billing-model')).toMatchObject({
      branch: 'class-accepted',
      choice: null,
      className: 'payment processor',
    });
  });

  it('drops a field the branch cannot use', () => {
    // A product left behind by an earlier `product-accepted` must not keep
    // licensing a vendor once the user moves the area back to `open`. The
    // store clears it on the way in rather than trusting every reader to.
    store.setDecisionState(
      SCOPE,
      'authentication',
      { branch: 'open', choice: 'Auth0', className: 'managed auth' },
      1700,
    );

    expect(store.decisionState(SCOPE, 'authentication')).toMatchObject({
      branch: 'open',
      choice: null,
      className: null,
    });
  });

  it('stores an empty product name as nothing, never as an empty string', () => {
    // `vendorAllowList` lower-cases whatever it gets, so `['']` would be an
    // allow list that matches a vendor whose stored name is also empty.
    store.setDecisionState(
      SCOPE,
      'authentication',
      { branch: 'product-accepted', choice: '   ' },
      1700,
    );

    expect(store.decisionState(SCOPE, 'authentication')?.choice).toBeNull();
  });

  it('replaces a state rather than accumulating rows', () => {
    store.setDecisionState(
      SCOPE,
      'authentication',
      { branch: 'proposed' },
      1700,
    );
    store.setDecisionState(
      SCOPE,
      'authentication',
      { branch: 'product-accepted', choice: 'Okta' },
      1800,
    );

    expect(store.decisionStates(SCOPE)).toHaveLength(1);
    expect(store.decisionState(SCOPE, 'authentication')).toMatchObject({
      branch: 'product-accepted',
      choice: 'Okta',
      updatedAt: 1800,
    });
  });

  it('clears a state back to absent, which is not open', () => {
    store.setDecisionState(
      SCOPE,
      'authentication',
      { branch: 'product-accepted', choice: 'Okta' },
      1700,
    );

    expect(store.setDecisionState(SCOPE, 'authentication', null)).toBeNull();
    // Absent, not `{ branch: 'open' }`: cleared means "fall back to the
    // decision record", and the search reports a different provenance for it.
    expect(store.decisionState(SCOPE, 'authentication')).toBeNull();
  });

  it('keeps the areas and the scopes apart', () => {
    store.setDecisionState(SCOPE, 'authentication', { branch: 'proposed' });
    store.setDecisionState(SCOPE, 'billing-model', {
      branch: 'product-accepted',
      choice: 'Stripe',
    });
    store.setDecisionState('/workspace/other', 'authentication', {
      branch: 'class-accepted',
      className: 'self-hosted auth',
    });

    expect(store.decisionStates(SCOPE).map((s) => s.area)).toEqual([
      'authentication',
      'billing-model',
    ]);
    expect(
      store.decisionState('/workspace/other', 'authentication')?.className,
    ).toBe('self-hosted auth');
  });

  it('is reachable through the reader the host wires', () => {
    // Without this the control writes a row nothing reads, which is exactly
    // the failure the whole batch exists to fix.
    const reader = new KnowledgeStoreDecisionReader(store);
    store.setDecisionState(SCOPE, 'authentication', {
      branch: 'product-accepted',
      choice: 'Auth0',
    });

    expect(reader.decisionStateFor(SCOPE, 'authentication')).toMatchObject({
      branch: 'product-accepted',
      choice: 'Auth0',
    });
    // No enabled binding in this database, so the coarse branch is absent.
    expect(reader.decisionBranchFor(SCOPE)).toBeNull();
  });

  it('refuses an unknown branch at the schema, not at the reader', () => {
    // The CHECK constraint is the real guard: a branch the gate cannot read
    // must never reach the table at all.
    store.setDecisionState(SCOPE, 'authentication', { branch: 'proposed' });

    expect(() =>
      db
        .prepare(
          `UPDATE knowledge_decision_state SET branch = 'retired' WHERE area = ?`,
        )
        .run('authentication'),
    ).toThrow(/CHECK constraint failed/);
  });

  it('drops a row whose area is not one the gate knows', () => {
    // `area` carries no CHECK, because the decision areas are a TypeScript
    // constant rather than a SQL one. A row written by an older or newer build
    // is dropped on read: an area nothing matches would otherwise look to the
    // user like a setting that silently does nothing.
    db.prepare(
      `INSERT INTO knowledge_decision_state
         (scope_key, area, branch, choice, class_name, updated_at)
       VALUES (?, ?, ?, NULL, NULL, ?)`,
    ).run(SCOPE, 'deployment-target', 'product-accepted', 1700);

    expect(store.decisionStates(SCOPE)).toEqual([]);
  });
});
