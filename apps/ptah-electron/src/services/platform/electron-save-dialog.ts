/**
 * Electron Save Dialog Provider Implementation
 *
 * Implements ISaveDialogProvider using Electron dialog API:
 * - saveFile: dialog.showSaveDialog() + writeFileReplacing()
 * - showSaveAndWrite: the same, with null for a cancelled or failed save
 */

import { injectable, inject } from 'tsyringe';
import { TOKENS } from '@ptah-extension/vscode-core';
import type { Logger } from '@ptah-extension/vscode-core';
import { writeFileReplacing } from '@ptah-extension/platform-core';
import type {
  ISaveDialogProvider,
  SaveFileOptions,
  SaveFileResult,
} from '@ptah-extension/platform-core';

@injectable()
export class ElectronSaveDialog implements ISaveDialogProvider {
  constructor(@inject(TOKENS.LOGGER) private readonly logger: Logger) {}

  async showSaveAndWrite(options: SaveFileOptions): Promise<string | null> {
    const result = await this.saveFile(options);
    return result.status === 'saved' ? result.path : null;
  }

  async saveFile(options: SaveFileOptions): Promise<SaveFileResult> {
    try {
      const { dialog } = await import('electron');
      const electronFilters = Object.entries(options.filters).map(
        ([name, extensions]) => ({
          name,
          extensions,
        }),
      );

      const result = await dialog.showSaveDialog({
        title: options.title,
        defaultPath: options.defaultFilename,
        filters: electronFilters,
      });

      if (result.canceled || !result.filePath) {
        return { status: 'cancelled' };
      }

      await writeFileReplacing(
        result.filePath,
        options.content,
        options.private ? { newFileMode: 0o600 } : undefined,
      );

      this.logger.info('[ElectronSaveDialog] File saved successfully');

      return { status: 'saved', path: result.filePath };
    } catch (error: unknown) {
      // The message of a filesystem error can hold the chosen path.
      const code = (error as NodeJS.ErrnoException | null)?.code;
      this.logger.error('[ElectronSaveDialog] Failed to save file', {
        code: typeof code === 'string' ? code : undefined,
      });
      return { status: 'failed' };
    }
  }
}
