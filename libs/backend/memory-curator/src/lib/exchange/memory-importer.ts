/**
 * Reads the memory section of an export file and stores its items for review.
 *
 * Every item is inserted quarantined, in the scope of the receiving workspace.
 * It becomes active only when the user restores it, which needs that same root.
 */
import { setImmediate as yieldToEventLoop } from 'node:timers/promises';
import { blankToNull } from '@ptah-extension/shared';
import type { MemoryStore } from '../memory.store';
import { sha256Hex } from '../memory-writer.adapter';
import {
  MEMORY_KINDS,
  MEMORY_TIERS,
  MemoryExchangeError,
  validateMemoryExportSection,
  type MemoryExportItem,
  type MemoryExportSection,
} from './memory-exchange-format';
import { MemoryExchangeRedactor } from './memory-exchange-redaction';
import { MEMORY_IMPORT_QUARANTINE_REASON } from './memory-import-quarantine';

export { MEMORY_IMPORT_QUARANTINE_REASON };

const ITEMS_PER_TURN = 50;

type DuplicateIdentity = Pick<
  MemoryExportItem,
  'tier' | 'kind' | 'subject' | 'content'
>;

/** Same tier, kind, subject (any case) and content (any whitespace). */
function duplicateKey(item: DuplicateIdentity): string {
  return JSON.stringify([
    item.tier,
    item.kind,
    (item.subject ?? '').trim().toLowerCase(),
    sha256Hex(item.content.replace(/\s+/g, ' ').trim()),
  ]);
}

/** The keys of the memories of one scope, active or not, an item may duplicate. */
function existingKeys(
  store: MemoryStore,
  items: readonly MemoryExportItem[],
  redactor: MemoryExchangeRedactor,
  workspaceRoot: string | null,
): Set<string> {
  const keys = new Set<string>();
  for (const tier of MEMORY_TIERS) {
    for (const kind of MEMORY_KINDS) {
      const subjects = new Set(
        items
          .filter((item) => item.tier === tier && item.kind === kind)
          .map((item) => blankToNull(item.subject)),
      );
      if (subjects.size === 0) continue;
      const rows = store.listForDuplicateCheck({
        workspaceRoot,
        tier,
        kind,
        subjects: [...subjects],
      });
      for (const row of rows) {
        // The file holds redacted text, so the stored text is compared the
        // same way. Otherwise an own export would not match its source.
        keys.add(
          duplicateKey({
            tier,
            kind,
            subject: row.subject,
            content: redactor.text(row.content),
          }),
        );
      }
    }
  }
  return keys;
}

function clampToUnit(value: number): number {
  return Math.max(0, Math.min(1, value));
}

/** The same estimate that the curator stores. */
function estimateTokens(text: string): number {
  return Math.max(1, Math.ceil(text.length / 4));
}

async function insertForReview(
  store: MemoryStore,
  item: MemoryExportItem,
  workspaceRoot: string | null,
): Promise<void> {
  const chunks =
    item.chunks.length > 0 ? item.chunks : [{ ord: 0, text: item.content }];
  await store.insertMemoryWithChunks(
    {
      tier: item.tier,
      kind: item.kind,
      type: item.type,
      subject: item.subject,
      content: item.content,
      salience: clampToUnit(item.salience),
      decayRate: clampToUnit(item.decayRate),
      request: item.request,
      investigated: item.investigated,
      learned: item.learned,
      completed: item.completed,
      nextSteps: item.nextSteps,
      concepts: item.concepts,
      files: item.files,
      pinned: false,
      workspaceRoot,
      sessionId: null,
      quarantine: { reason: MEMORY_IMPORT_QUARANTINE_REASON },
    },
    chunks.map(({ ord, text }) => ({
      ord,
      text,
      tokenCount: estimateTokens(text),
    })),
  );
}

declare const prepared: unique symbol;

/** A section that `parseMemoryExportSection` returned: ready to store as it is. */
export type PreparedMemorySection = MemoryExportSection & {
  readonly [prepared]: true;
};

/**
 * Validates an untrusted section and redacts it as the exporter does. The
 * result is validated again, because a marker can be longer than the text it
 * replaces. After this call only the database can refuse a memory.
 */
export function parseMemoryExportSection(raw: unknown): PreparedMemorySection {
  const { scope, items } = validateMemoryExportSection(raw);
  const redactor = new MemoryExchangeRedactor();
  return validateMemoryExportSection({
    scope,
    items: items.map((item) => redactor.item(item)),
  }) as PreparedMemorySection;
}

/**
 * Refuses workspace memories when no workspace receives them. Unscoped, they
 * would be read in every workspace once the user accepts them.
 */
export function assertMemoriesHaveWorkspace(
  { scope, items }: MemoryExportSection,
  workspaceRoot: string | null,
): void {
  if (!workspaceRoot && scope === 'workspace' && items.length > 0) {
    throw new MemoryExchangeError(
      'invalid',
      'Open a folder to import the memories in this file',
    );
  }
}

/**
 * Inserts each item that is not an exact duplicate, without another change to
 * its text. If a write fails, the rows already written stay quarantined.
 *
 * `workspaceRoot` is the receiving workspace, stored exactly as given: a restore
 * matches the root by equality. Without one, only a section of unscoped memories
 * is accepted, and they stay unscoped.
 * Duplicates are looked for in that scope only.
 */
export async function importMemoryExportSection(
  store: MemoryStore,
  section: PreparedMemorySection,
  options: {
    readonly workspaceRoot?: string | null;
    /** Completed items only, so a caller can report progress after a failure. */
    readonly onProgress?: (
      importedCount: number,
      duplicateCount: number,
    ) => void;
  } = {},
): Promise<{ importedCount: number; duplicateCount: number }> {
  const workspaceRoot = options.workspaceRoot || null;
  assertMemoriesHaveWorkspace(section, workspaceRoot);
  const { items } = section;
  const known = existingKeys(
    store,
    items,
    new MemoryExchangeRedactor(),
    workspaceRoot,
  );
  let importedCount = 0;
  let duplicateCount = 0;
  for (const [index, item] of items.entries()) {
    // The database writes are synchronous; a large file must not block the host.
    if (index > 0 && index % ITEMS_PER_TURN === 0) await yieldToEventLoop();
    const key = duplicateKey(item);
    if (known.has(key)) {
      duplicateCount += 1;
    } else {
      await insertForReview(store, item, workspaceRoot);
      known.add(key);
      importedCount += 1;
    }
    options.onProgress?.(importedCount, duplicateCount);
  }
  return { importedCount, duplicateCount };
}
