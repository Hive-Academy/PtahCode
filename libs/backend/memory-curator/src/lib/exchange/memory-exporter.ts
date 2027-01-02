/**
 * Builds the memory section of an export file from the active, unowned
 * memories of one scope.
 */
import type { MemoryStore } from '../memory.store';
import type { Memory, MemoryTier } from '../memory.types';
import {
  MEMORY_EXCHANGE_LIMITS,
  MEMORY_KINDS,
  MEMORY_TIERS,
  MEMORY_TYPES,
  MemoryExchangeError,
  isWithinTextLimit,
  type MemoryExportItem,
  type MemoryExportSection,
} from './memory-exchange-format';
import { MemoryExchangeRedactor } from './memory-exchange-redaction';

/** The most rows one `MemoryStore.list` call returns. */
const PAGE_SIZE = 500;
/**
 * `list` orders by a rank that depends on the clock, so a row can move between
 * two pages. A pass that missed one is repeated.
 */
const MAX_PASSES = 3;

function tooLarge(reason: string): MemoryExchangeError {
  return new MemoryExchangeError(
    'too-large',
    `The memories cannot be exported: ${reason}.`,
  );
}

function listTier(
  store: MemoryStore,
  workspaceRoot: string | null,
  tier: MemoryTier,
): readonly Memory[] {
  const found = new Map<string, Memory>();
  for (let pass = 0; pass < MAX_PASSES; pass++) {
    let offset = 0;
    let total: number;
    do {
      const page = store.list({
        workspaceRoot,
        tier,
        limit: PAGE_SIZE,
        offset,
      });
      total = page.total;
      if (total > MEMORY_EXCHANGE_LIMITS.items) {
        throw tooLarge('there are more than 5,000 of them');
      }
      for (const memory of page.memories) found.set(memory.id, memory);
      offset += PAGE_SIZE;
    } while (offset < total);
    if (found.size >= total) break;
  }
  return [...found.values()];
}

/** The columns have no database check, so an unknown value gets a default. */
function oneOf<T extends string>(
  allowed: readonly T[],
  value: string,
  fallback: T,
): T {
  return allowed.find((candidate) => candidate === value) ?? fallback;
}

function toItem(
  store: MemoryStore,
  memory: Memory,
  ref: string,
): MemoryExportItem {
  return {
    ref,
    tier: memory.tier,
    kind: oneOf(MEMORY_KINDS, memory.kind, 'fact'),
    type: oneOf(MEMORY_TYPES, memory.type, 'discovery'),
    subject: memory.subject,
    content: memory.content,
    // Numbered again, because the table does not forbid two equal `ord`s.
    chunks: store
      .getChunks(memory.id)
      .map((chunk, ord) => ({ ord, text: chunk.text })),
    salience: memory.salience,
    decayRate: memory.decayRate,
    request: memory.request,
    investigated: memory.investigated,
    learned: memory.learned,
    completed: memory.completed,
    nextSteps: memory.nextSteps,
    concepts: memory.concepts.slice(0, MEMORY_EXCHANGE_LIMITS.conceptsPerItem),
    files: [...memory.files],
  };
}

function assertWithinLimits(item: MemoryExportItem): void {
  if (item.chunks.length > MEMORY_EXCHANGE_LIMITS.chunksPerItem) {
    throw tooLarge('one memory has more than 100 text parts');
  }
  if (item.files.length > MEMORY_EXCHANGE_LIMITS.filesPerItem) {
    throw tooLarge('one memory names more than 1,000 files');
  }
  const texts = [
    item.subject,
    item.content,
    ...item.chunks.map((chunk) => chunk.text),
    item.request,
    item.investigated,
    item.learned,
    item.completed,
    item.nextSteps,
    ...item.concepts,
    ...item.files,
  ];
  if (!texts.every((text) => text === null || isWithinTextLimit(text))) {
    throw tooLarge('one memory has a text larger than 64 KiB');
  }
}

/**
 * `workspaceRoot: null` exports the unscoped memories. Bot-owned and
 * quarantined memories, and those of any other workspace, are never exported.
 */
export function buildMemoryExportSection(
  store: MemoryStore,
  options: {
    workspaceRoot: string | null;
    extraLocalRoots?: readonly string[];
  },
): { section: MemoryExportSection; count: number } {
  // An empty root is no workspace. Any other root is used exactly as given: a
  // folder name can end in a space, and the trimmed name is another folder.
  const workspaceRoot = options.workspaceRoot || null;
  const redactor = new MemoryExchangeRedactor(
    workspaceRoot,
    options.extraLocalRoots,
  );
  const memories = MEMORY_TIERS.flatMap((tier) =>
    listTier(store, workspaceRoot, tier),
  );
  if (memories.length > MEMORY_EXCHANGE_LIMITS.items) {
    throw tooLarge('there are more than 5,000 of them');
  }
  let bytes = 0;
  const items = memories.map((memory, index) => {
    const item = redactor.item(toItem(store, memory, `m${index + 1}`));
    assertWithinLimits(item);
    bytes += Buffer.byteLength(JSON.stringify(item));
    if (bytes > MEMORY_EXCHANGE_LIMITS.sectionBytes) {
      throw tooLarge('together they are larger than 64 MiB');
    }
    return item;
  });
  return {
    section: {
      scope: workspaceRoot === null ? 'unscoped' : 'workspace',
      items,
    },
    count: items.length,
  };
}
