/**
 * "40 documents (1 excluded)": the count is every document found, so it says
 * how many of them the commit leaves out. The commit receipt names the
 * stored number, and the two then add up.
 */
export function documentsLabel(entry: {
  readonly documentCount: number;
  readonly excludedDocumentCount?: number;
}): string {
  const noun = entry.documentCount === 1 ? 'document' : 'documents';
  const excluded = entry.excludedDocumentCount ?? 0;
  return excluded > 0
    ? `${entry.documentCount} ${noun} (${excluded} excluded)`
    : `${entry.documentCount} ${noun}`;
}

export function sourcesLabel(entry: { readonly sourceCount: number }): string {
  return `${entry.sourceCount} ${entry.sourceCount === 1 ? 'source' : 'sources'}`;
}

export function memoriesLabel(count: number): string {
  return `${count} ${count === 1 ? 'memory' : 'memories'}`;
}

/** "3 sources, 128 documents and 5 memories"; no memories are not named. */
export function exportedLabel(receipt: {
  readonly sourceCount: number;
  readonly documentCount: number;
  readonly memoryCount: number;
}): string {
  const sources = sourcesLabel(receipt);
  const documents = documentsLabel(receipt);
  return receipt.memoryCount > 0
    ? `${sources}, ${documents} and ${memoriesLabel(receipt.memoryCount)}`
    : `${sources} and ${documents}`;
}
