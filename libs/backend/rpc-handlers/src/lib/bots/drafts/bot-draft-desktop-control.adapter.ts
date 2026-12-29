import { inject, injectable } from 'tsyringe';
import type { BotDraftDesktopControlPort } from '@ptah-extension/bots';
import {
  PLATFORM_TOKENS,
  type IWorkspaceProvider,
} from '@ptah-extension/platform-core';

/**
 * Fail-closed desktop control guard for bot draft acceptance and enabling.
 * Reads `ptah.desktopControl.enabled`; throws and non-boolean values count as active.
 */
@injectable()
export class BotDraftDesktopControlAdapter implements BotDraftDesktopControlPort {
  constructor(
    @inject(PLATFORM_TOKENS.WORKSPACE_PROVIDER)
    private readonly workspaceProvider: Pick<
      IWorkspaceProvider,
      'getConfiguration'
    >,
  ) {}

  async isAgentDesktopControlActive(): Promise<boolean> {
    try {
      const value: unknown = this.workspaceProvider.getConfiguration<boolean>(
        'ptah',
        'desktopControl.enabled',
        false,
      );
      return typeof value !== 'boolean' || value;
    } catch {
      // degradation-audit: reported — a failed read counts as active, so the
      // user gets the DESKTOP_CONTROL_ACTIVE refusal instead of a silent pass.
      return true;
    }
  }
}
