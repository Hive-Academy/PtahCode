/**
 * Storage of the policy that the user confirmed in the settings screen.
 *
 * The value must be protected by the OS keyring. A plaintext value could be
 * written by any agent with file access, so it is treated as missing.
 */

import type { ISecretStorage } from '@ptah-extension/platform-core';
import { z } from 'zod';
import {
  BROWSER_PROFILE_ID_PATTERN,
  type BrowserPolicySnapshot,
} from './browser-policy.types';
import {
  BROWSER_AUDIT_RETENTION_MAX_DAYS,
  BROWSER_AUDIT_RETENTION_MIN_DAYS,
} from './browser-policy-settings';

export const BROWSER_CONFIRMED_POLICY_SECRET_KEY = 'browser.confirmedPolicy';

const ProfileIdSchema = z.string().regex(BROWSER_PROFILE_ID_PATTERN);

const AccessSchema = z.strictObject({
  profile: z.union([z.literal(''), ProfileIdSchema]),
  maxCapability: z.enum(['read', 'act', 'act-evaluate']),
});

const ApprovalSchema = z.strictObject({
  clickType: z.enum(['always', 'first-per-origin', 'never']),
  evaluate: z.enum(['always', 'never']),
});

const StoredPolicySchema = z.strictObject({
  version: z.literal(1),
  policy: z.strictObject({
    enabled: z.boolean(),
    profiles: z.array(ProfileIdSchema),
    chromePath: z.string(),
    auditRetentionDays: z
      .int()
      .min(BROWSER_AUDIT_RETENTION_MIN_DAYS)
      .max(BROWSER_AUDIT_RETENTION_MAX_DAYS),
    profile: z.record(
      ProfileIdSchema,
      z.strictObject({
        readOrigins: z.array(z.string()),
        actOrigins: z.array(z.string()),
        evaluateOrigins: z.array(z.string()),
        allowDownloads: z.boolean(),
      }),
    ),
    access: z.strictObject({
      main: AccessSchema,
      child: AccessSchema,
      unattended: AccessSchema,
    }),
    approval: z.strictObject({
      main: ApprovalSchema,
      child: ApprovalSchema,
      unattended: ApprovalSchema,
    }),
  }),
});

export const KEYRING_REQUIRED =
  'The browser policy was not saved. It needs the OS keyring (protected secret storage), which is not available.';

export class BrowserPolicyConfirmationStore {
  constructor(
    private readonly secrets: Pick<
      ISecretStorage,
      'get' | 'getValueProtection' | 'storeProtected'
    >,
  ) {}

  /**
   * The confirmed policy, or undefined when there is none that can be trusted:
   * missing, corrupt, unreadable, or not reported as protected by the store.
   */
  async load(): Promise<BrowserPolicySnapshot | undefined> {
    try {
      const protection = this.secrets.getValueProtection?.(
        BROWSER_CONFIRMED_POLICY_SECRET_KEY,
      );
      if (protection !== 'protected') return undefined;
      const raw = await this.secrets.get(BROWSER_CONFIRMED_POLICY_SECRET_KEY);
      if (raw === undefined) return undefined;
      const stored = StoredPolicySchema.safeParse(JSON.parse(raw));
      return stored.success ? stored.data.policy : undefined;
    } catch {
      // degradation-audit: reported - undefined means "nothing is confirmed",
      // which disables real profiles; the engine shows all rights as pending.
      return undefined;
    }
  }

  async save(policy: BrowserPolicySnapshot): Promise<void> {
    if (!this.secrets.storeProtected) throw new Error(KEYRING_REQUIRED);
    try {
      await this.secrets.storeProtected(
        BROWSER_CONFIRMED_POLICY_SECRET_KEY,
        JSON.stringify({ version: 1, policy }),
      );
    } catch (error: unknown) {
      throw new Error(KEYRING_REQUIRED, { cause: error });
    }
  }
}
