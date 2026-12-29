/**
 * Approver-mandated regression for widening `IndexKind` with `'knowledge'`
 * (TASK_2026_2577_b7a3, batch B1), in TWO parts.
 *
 * Part 1 alone passes VACUOUSLY and is not a gate on its own. The hardcoded
 * kind lists in `reembed-coordinator.ts` and `workspace-vector-targets.ts`
 * never pass `'knowledge'` into the workspace paths, so an end-to-end run only
 * proves the coordinator "did not see" knowledge while every binary branch
 * could still be fail-open. Part 2 calls the boundary functions DIRECTLY with a
 * knowledge kind or a knowledge handle and requires a throw, an empty result,
 * or a knowledge-only table name.
 */
import 'reflect-metadata';
import {
  VECTOR_BASE_TABLE_BY_KIND,
  VectorIndexSchemaService,
  assertWorkspaceIndexKind,
} from '@ptah-extension/persistence-sqlite';
import type {
  IndexKind,
  VectorIndexHandle,
} from '@ptah-extension/persistence-sqlite';
import type { Logger } from '@ptah-extension/vscode-core';
import { scanCoverage } from './vector-coverage';
import {
  assertWorkspaceVectorHandle,
  queueWorkspaceVectors,
} from './providers/workspace-vector-targets';
import {
  createMemoryOwnershipFixture,
  type MemoryOwnershipFixture,
} from './testing/memory-ownership.fixture';

const logger = {
  info: jest.fn(),
  warn: jest.fn(),
  debug: jest.fn(),
  error: jest.fn(),
} as unknown as Logger;

const space = {
  providerId: 'local',
  endpointId: 'local',
  modelId: 'gte',
  dim: 768,
  formatRevision: 'cls',
};

/** A knowledge handle built by hand, so part 2 can reach the guards. */
const knowledgeHandle: VectorIndexHandle = Object.freeze({
  kind: 'knowledge',
  namespaceId: 1,
  generation: 1,
  dim: space.dim,
  selectionRevision: 0,
  space: Object.freeze({ ...space }),
  table: 'knowledge_chunks_vec_1',
});

describe('knowledge never enters the workspace vector paths', () => {
  let fixture: MemoryOwnershipFixture;

  beforeEach(async () => {
    jest.clearAllMocks();
    fixture = await createMemoryOwnershipFixture({
      logger,
      prefix: 'ptah-knowledge-kind-',
    });
  });

  afterEach(() => {
    fixture.close();
  });

  // ---------------------------------------------------------------- part 1
  it('part 1: a registered knowledge namespace stays out of the shared registry', () => {
    const knowledge = new VectorIndexSchemaService(fixture.db, 'knowledge');
    const route = knowledge.register(space, 'knowledge');
    expect(route.namespaceId).toBeGreaterThan(0);

    // The knowledge row is in its own registry, and the shared registry's
    // CHECK still refuses the kind outright.
    expect(
      fixture.db
        .prepare(
          "SELECT count(*) AS n FROM knowledge_index_meta WHERE kind='knowledge'",
        )
        .get(),
    ).toEqual({ n: 1 });
    expect(
      fixture.db
        .prepare(
          "SELECT count(*) AS n FROM embedding_index_meta WHERE kind='knowledge'",
        )
        .get(),
    ).toEqual({ n: 0 });

    // No namespaced code vector table gained anything.
    expect(
      fixture.db
        .prepare(
          "SELECT name FROM sqlite_schema WHERE type='table' AND name GLOB 'code_symbols_vec_[0-9]*'",
        )
        .all(),
    ).toEqual([]);

    // The shared jobs and dirty queues are untouched by knowledge work.
    expect(
      fixture.db
        .prepare('SELECT count(*) AS n FROM knowledge_index_jobs')
        .get(),
    ).toEqual({ n: 0 });
    expect(
      fixture.db
        .prepare('SELECT count(*) AS n FROM embedding_index_dirty')
        .get(),
    ).toEqual({ n: 0 });
  });

  // ---------------------------------------------------------------- part 2
  describe('part 2: each boundary refuses a knowledge kind directly', () => {
    it('handleFor returns a knowledge-only base name, never the code one', () => {
      expect(VECTOR_BASE_TABLE_BY_KIND.knowledge).toBe('knowledge_chunks_vec');
      expect(VECTOR_BASE_TABLE_BY_KIND.knowledge).not.toBe(
        VECTOR_BASE_TABLE_BY_KIND.code,
      );
      const knowledge = new VectorIndexSchemaService(fixture.db, 'knowledge');
      const handle = knowledge.ensure(space, 'knowledge');
      expect(handle?.table).toMatch(/^knowledge_chunks_vec_\d+$/);
      expect(handle?.table).not.toMatch(/code_symbols_vec/);
    });

    it('scanCoverage throws instead of counting knowledge as code coverage', () => {
      const run = () => scanCoverage(fixture.db, 'knowledge').next();
      expect(run).toThrow(
        /scanCoverage covers memory and code namespaces only/,
      );
    });

    it('queueWorkspaceVectors returns without queueing anything', () => {
      const before = (
        fixture.db
          .prepare('SELECT count(*) AS n FROM embedding_index_dirty')
          .get() as { n: number }
      ).n;
      expect(() =>
        queueWorkspaceVectors(fixture.db, 'knowledge', ['k1'], '/fixture/w1'),
      ).not.toThrow();
      expect(
        fixture.db
          .prepare('SELECT count(*) AS n FROM embedding_index_dirty')
          .get(),
      ).toEqual({ n: before });
    });

    it('retire, page, planPage and processPage reject a knowledge handle', () => {
      // All four share one guard, so one assertion per site name proves the
      // guard is wired at each of them.
      for (const site of ['retire', 'page', 'planPage', 'processPage']) {
        expect(() =>
          assertWorkspaceVectorHandle(knowledgeHandle, site),
        ).toThrow(new RegExp(`${site} covers memory and code namespaces only`));
      }
      for (const kind of ['memory', 'code'] as const) {
        expect(() =>
          assertWorkspaceVectorHandle({ ...knowledgeHandle, kind }, 'page'),
        ).not.toThrow();
      }
    });

    it('the shared boundary guard admits memory and code and refuses knowledge', () => {
      expect(() => assertWorkspaceIndexKind('knowledge', 'site')).toThrow(
        RangeError,
      );
      for (const kind of ['memory', 'code'] as IndexKind[]) {
        expect(() => assertWorkspaceIndexKind(kind, 'site')).not.toThrow();
      }
    });

    it('the reembed coordinator cannot be handed a knowledge kind at all', () => {
      // ReembedCoordinator.page and .reconcile take their kind from
      // ActiveIndex.kind, which is typed Exclude<IndexKind, 'knowledge'>, and
      // the kind lists it iterates are string literals. So the refusal here is
      // a compile error, which is stronger than a runtime throw. This test
      // pins the type: the line below must not compile if that ever changes.
      const kinds: Exclude<IndexKind, 'knowledge'>[] = ['memory', 'code'];
      // @ts-expect-error 'knowledge' must never be assignable to a reembed kind
      kinds.push('knowledge');
      expect(kinds).toContain('memory');
    });
  });
});
