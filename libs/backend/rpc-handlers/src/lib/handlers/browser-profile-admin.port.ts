import type {
  BrowserProfileSaveParams,
  BrowserProfileSaveResult,
  BrowserProfileStateResult,
} from '@ptah-extension/shared';

/** The settings side of the real browser profiles. Bound by Electron only. */
export interface IBrowserProfileAdmin {
  getState(): Promise<BrowserProfileStateResult>;
  save(params: BrowserProfileSaveParams): Promise<BrowserProfileSaveResult>;
  confirmPending(seenFingerprint: string): Promise<BrowserProfileStateResult>;
  discardPending(seenFingerprint: string): Promise<BrowserProfileStateResult>;
  revoke(): Promise<BrowserProfileStateResult>;
  signIn(profileId: string): Promise<BrowserProfileStateResult>;
  erase(profileId: string): Promise<BrowserProfileStateResult>;
}

export const BROWSER_PROFILE_ADMIN_TOKEN = Symbol.for('BrowserProfileAdmin');
