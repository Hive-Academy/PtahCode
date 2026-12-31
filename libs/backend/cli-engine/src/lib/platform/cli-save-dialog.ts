/**
 * CLI Save Dialog Provider Implementation
 *
 * Implements ISaveDialogProvider for the CLI/TUI environment:
 * - saveFile: Writes content to the specified default filename in the
 *   current working directory (no interactive dialog in CLI, so a save is
 *   never cancelled).
 * - showSaveAndWrite: the same, with null for a failed save.
 */

import * as path from 'path';
import { writeFileReplacing } from '@ptah-extension/platform-core';
import type {
  ISaveDialogProvider,
  SaveFileOptions,
  SaveFileResult,
} from '@ptah-extension/platform-core';
import type { Logger } from '@ptah-extension/vscode-core';

export class CliSaveDialog implements ISaveDialogProvider {
  constructor(private readonly logger?: Pick<Logger, 'error'>) {}

  async showSaveAndWrite(options: SaveFileOptions): Promise<string | null> {
    const result = await this.saveFile(options);
    return result.status === 'saved' ? result.path : null;
  }

  async saveFile(options: SaveFileOptions): Promise<SaveFileResult> {
    try {
      const safeName = path.basename(options.defaultFilename);
      if (!safeName) return { status: 'failed' };

      const cwd = process.cwd();
      const filePath = path.resolve(cwd, safeName);
      if (!filePath.startsWith(cwd + path.sep) && filePath !== cwd) {
        return { status: 'failed' };
      }

      await writeFileReplacing(
        filePath,
        options.content,
        options.private ? { newFileMode: 0o600 } : undefined,
      );

      return { status: 'saved', path: filePath };
    } catch (error: unknown) {
      // degradation-audit: reported - logged at error when a logger is passed
      // (the CLI container passes one); the caller gets `failed`.
      this.logger?.error('[CliSaveDialog] Could not write the file', {
        code: (error as NodeJS.ErrnoException | null)?.code,
        errorName: error instanceof Error ? error.name : typeof error,
      });
      return { status: 'failed' };
    }
  }
}
