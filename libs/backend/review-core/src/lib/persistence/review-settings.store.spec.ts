import 'reflect-metadata';
import {
  MIGRATIONS,
  SqliteConnectionService,
  type SqliteDatabase,
} from '@ptah-extension/persistence-sqlite';
import { Logger } from '@ptah-extension/vscode-core';
import { createMockStateStorage } from '@ptah-extension/platform-core/testing';
import { OperatorSettingsSchema } from '@ptah-extension/review-contracts';
import {
  ReviewSettingsStore,
  type LiveGateRecord,
} from './review-settings.store';
import { ReviewLaneSettingsStore } from './review-lane-settings.store';

function setup() {
  const Database = require('better-sqlite3') as new (path: string) => SqliteDatabase;
  const db = new Database(':memory:');
  db.pragma('foreign_keys = ON');
  for (const version of [65, 102]) {
    const migration = MIGRATIONS.find((entry) => entry.version === version);
    if (!migration?.sql) throw new Error(`Review migration ${version} missing`);
    db.exec(migration.sql);
  }
  const logger = Object.create(Logger.prototype) as Logger;
  const connection = new SqliteConnectionService(':memory:', logger);
  Object.defineProperty(connection, 'db', { value: db });
  return { db, store: new ReviewSettingsStore(connection) };
}

describe('ReviewSettingsStore', () => {
  it('round trips validated operator and repository settings', async () => {
    const { db, store } = setup();
    try {
      const settings = {
        repositories: [
          {
            owner: 'Hive-Academy',
            name: 'PtahCode',
            enabled: true,
            dryRun: true,
            publicationPaused: false,
          },
        ],
        maintainerLogins: ['maintainer'],
        pollMinutes: 30,
        globalPublicationPaused: false,
        laneCapPerPr: 6,
        confidenceFloor: 0.8,
        maxNewInline: 10,
        fallbackFamilies: [],
      } as const;
      await store.updateSettings({
        ...settings,
        repositories: [...settings.repositories],
        maintainerLogins: [...settings.maintainerLogins],
        fallbackFamilies: [],
      });
      expect(await store.getSettings()).toEqual(settings);
      const gate: LiveGateRecord = {
        repo: { owner: 'Hive-Academy', name: 'PtahCode' },
        login: 'ptah-bot',
        connectedAt: '2026-11-04T00:00:00.000Z',
        verifiedAt: '2026-11-04T00:00:00.000Z',
        attestation: {
          who: 'maintainer',
          when: '2026-11-04T00:01:00.000Z',
          permissions: [
            'Pull requests: Read and write',
            'Contents: Read',
            'Metadata: Read',
          ],
        },
      };
      await store.setLiveGate(gate);
      expect(await store.getLiveGate()).toEqual(gate);
      await store.updateSettings({
        ...settings,
        repositories: [...settings.repositories],
        maintainerLogins: [...settings.maintainerLogins],
        fallbackFamilies: [],
      });
      expect(await store.getLiveGate()).toEqual(gate);
      await store.setLiveGate(null);
      expect(await store.getLiveGate()).toBeNull();
      expect(await store.listRepositories()).toEqual(settings.repositories);
      await store.setPublicationPause(true, {
        owner: 'Hive-Academy',
        name: 'PtahCode',
      });
      expect(
        (await store.getSettings())?.repositories[0].publicationPaused,
      ).toBe(true);
      expect(await store.listRepositories()).toMatchObject([
        { publicationPaused: true },
      ]);
      await store.updateSettings({
        ...settings,
        repositories: [
          ...settings.repositories,
          {
            owner: 'Acme',
            name: 'Widget',
            enabled: false,
            dryRun: true,
            publicationPaused: false,
          },
        ],
        maintainerLogins: [],
        fallbackFamilies: [],
      });
      expect(await store.listRepositories()).toHaveLength(2);
      await store.updateSettings({
        ...settings,
        repositories: [
          {
            owner: 'Acme',
            name: 'Widget',
            enabled: true,
            dryRun: true,
            publicationPaused: false,
          },
        ],
        maintainerLogins: [],
        fallbackFamilies: [],
      });
      expect(
        db
          .prepare('SELECT repo_id, enabled, paused FROM review_repositories ORDER BY repo_id')
          .all(),
      ).toEqual([
        { repo_id: 'acme/widget', enabled: 1, paused: 0 },
        { repo_id: 'hive-academy/ptahcode', enabled: 0, paused: 1 },
      ]);
      await store.updateSettings({
        ...settings,
        repositories: [],
        maintainerLogins: [],
        fallbackFamilies: [],
      });
      expect(await store.listRepositories()).toEqual([]);
      expect(await store.getSettings()).toMatchObject({ repositories: [] });
    } finally {
      db.close();
    }
  });

  it('keeps lane settings out of settings_json so an older build still parses it (Req 1.6)', async () => {
    const { db, store } = setup();
    try {
      const lanes = new ReviewLaneSettingsStore(createMockStateStorage(), { warn: jest.fn() });
      const settings = {
        repositories: [],
        maintainerLogins: ['maintainer'],
        pollMinutes: 30,
        globalPublicationPaused: false,
        laneCapPerPr: 6,
        confidenceFloor: 0.8,
        maxNewInline: 10,
        fallbackFamilies: [],
        maxConcurrentPrs: 2,
      };
      await store.updateSettings(settings);
      await lanes.update({
        pool: [{ lane: 'codex', model: 'gpt-5.3-codex' }, { lane: 'claude', model: null }],
        pins: { verifier: { lane: 'gemini', model: null } },
      });
      await store.updateSettings(settings);
      const row = db
        .prepare('SELECT settings_json FROM review_operator_settings WHERE id = 1')
        .get() as { settings_json: string };
      const raw = JSON.parse(row.settings_json) as Record<string, unknown>;
      expect(Object.keys(raw).sort()).toEqual(
        [...Object.keys(OperatorSettingsSchema.omit({ mentionReviewsEnabled: true }).shape), 'liveGate'].sort(),
      );
      // The parse path of a build from before this change: strip liveGate, strict parse.
      const { liveGate: _liveGate, ...legacy } = raw;
      expect(() => OperatorSettingsSchema.omit({ mentionReviewsEnabled: true }).parse(legacy)).not.toThrow();
    } finally {
      db.close();
    }
  });

  it('starts a fresh mention window on global enable, repository add and re-enable', async () => {
    const { db, store } = setup();
    const now = jest.spyOn(Date, 'now').mockReturnValue(10_000);
    const repo = { owner: 'Acme', name: 'One', enabled: true, dryRun: true, publicationPaused: false };
    const added = { ...repo, name: 'Two' };
    const settings = OperatorSettingsSchema.parse({
      repositories: [repo], maintainerLogins: [], pollMinutes: 30, globalPublicationPaused: false,
      laneCapPerPr: 6, confidenceFloor: 0.8, maxNewInline: 10, fallbackFamilies: [],
    });
    const floor = db.prepare('SELECT mention_enabled_at FROM review_repositories WHERE repo_id = ?');
    const cursorIds = () => db.prepare('SELECT repo_id FROM review_mention_cursors ORDER BY repo_id').all();
    const insertCursor = db.prepare('INSERT INTO review_mention_cursors VALUES (?, 1, 15000)');
    const save = (repositories = [repo], mentionReviewsEnabled = true) =>
      store.updateSettings({ ...settings, repositories, mentionReviewsEnabled });
    try {
      await store.updateSettings(settings);
      expect(floor.get('acme/one')).toEqual({ mention_enabled_at: null });
      insertCursor.run('acme/one');
      db.prepare("INSERT INTO review_mention_receipts VALUES ('acme/one', 1, 10, 'denied', NULL)").run();

      await save();
      expect(floor.get('acme/one')).toEqual({ mention_enabled_at: 11_000 });
      expect(cursorIds()).toEqual([]);
      insertCursor.run('acme/one');

      now.mockReturnValue(12_345);
      await save([{ ...repo, owner: 'ACME', publicationPaused: true, dryRun: false }, added]);
      expect(floor.get('acme/one')).toEqual({ mention_enabled_at: 11_000 });
      expect(floor.get('acme/two')).toEqual({ mention_enabled_at: 13_000 });
      expect(cursorIds()).toEqual([{ repo_id: 'acme/one' }]);
      insertCursor.run('acme/two');

      await save([{ ...repo, enabled: false }]);
      expect(floor.get('acme/one')).toEqual({ mention_enabled_at: null });
      expect(floor.get('acme/two')).toEqual({ mention_enabled_at: null });
      expect(cursorIds()).toEqual([]);

      now.mockReturnValue(15_999);
      await save([repo, added]);
      expect(floor.get('acme/one')).toEqual({ mention_enabled_at: 16_000 });
      expect(floor.get('acme/two')).toEqual({ mention_enabled_at: 16_000 });
      insertCursor.run('acme/one');
      await save([repo, added], false);
      expect(floor.get('acme/one')).toEqual({ mention_enabled_at: null });
      expect(floor.get('acme/two')).toEqual({ mention_enabled_at: null });
      expect(cursorIds()).toEqual([]);
      expect(db.prepare('SELECT comment_id FROM review_mention_receipts').all()).toEqual([{ comment_id: 10 }]);
    } finally {
      now.mockRestore();
      db.close();
    }
  });
});
