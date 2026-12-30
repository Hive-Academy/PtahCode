/**
 * Phase 1 helper (not product code). Extracts every ```ptah-ui fence from the
 * given Markdown files and runs the real shared pipeline on it: parse, convert,
 * resolve with no host data, validate. Prints one JSON line per file.
 *
 * Run from the worktree root:
 *   npx jiti .ptah/specs/TASK_2026_2646_36a8/style-test/validate-ptah-ui.ts <file.md> [...]
 */
import { readFileSync } from 'node:fs';
import {
  compilePtahUiBlock,
  resolveCompiledPtahUiBlock,
} from '../../../../libs/shared/src/mcp-apps-contracts/ptah-ui-pipeline';

const FENCE = /^```(ptah-ui(?: [^\n]*)?)\n([\s\S]*?)^```[ \t]*$/gm;
const countBytes = (value: unknown): number =>
  Buffer.byteLength(JSON.stringify(value) ?? '', 'utf8');

for (const file of process.argv.slice(2)) {
  const text = readFileSync(file, 'utf8');
  const blocks: { opener: string; ok: boolean; reason?: string }[] = [];
  for (const match of text.matchAll(FENCE)) {
    const opener = match[1].trimEnd();
    const parts = opener.split(' ');
    const isDisplay = parts[1] === 'display';
    const validOpener =
      parts.length === 1 || (isDisplay && parts.length <= 3);
    if (!validOpener) {
      blocks.push({ opener, ok: false, reason: 'opener is not ptah-ui [display [id]]' });
      continue;
    }
    const surfaceId = isDisplay && parts[2] ? parts[2] : 'inline';
    const compiled = compilePtahUiBlock(match[2], surfaceId);
    if (!compiled.ok) {
      blocks.push({ opener, ok: false, reason: compiled.reason });
      continue;
    }
    const resolved = resolveCompiledPtahUiBlock(compiled, {
      snapshot: null,
      agents: null,
      limits: null,
      countBytes,
    });
    blocks.push(
      resolved.ok
        ? { opener, ok: true }
        : { opener, ok: false, reason: resolved.reason },
    );
  }
  const htmlPublish = /ptah_artifact_publish/.test(text);
  console.log(
    JSON.stringify({
      file,
      chars: text.length,
      words: text.split(/\s+/).filter(Boolean).length,
      blocks: blocks.length,
      invalid: blocks.filter((block) => !block.ok).length,
      htmlPublish,
      details: blocks,
    }),
  );
}
