import type {
  CodexAccountProvider,
  CodexCredentialKind,
  ProviderAccountPreview,
  ProviderAccountResultCode,
  ProviderAccountScope,
  ProviderAccountSelection,
} from '@ptah-extension/shared';
import type { ClaudeAccountReservationRelease } from './provider-account-admission.port';

export type CodexHomeRef =
  | { readonly kind: 'ambient' }
  | { readonly kind: 'named'; readonly provider: CodexAccountProvider; readonly profileId: string };

export interface CodexAccountAdmissionRequest {
  readonly provider: CodexAccountProvider;
  readonly scope: ProviderAccountScope;
  readonly selection: ProviderAccountSelection;
  readonly workspaceRoot: string;
  readonly runId: string;
  readonly resume?: { readonly runId: string };
  readonly expectedAdmission?: { readonly accountRef: CodexHomeRef; readonly expectedRevision: number };
}

export interface CodexAdmittedRoute {
  /** Canonical path for backend launch only. */
  readonly codexHome: string;
  readonly routeFingerprint: string;
  readonly profileId: string | null;
  readonly label: string;
  readonly credentialRevision: number;
  readonly leaseId: string;
  readonly usageRef: string;
}

export type CodexAccountAdmissionOutcome =
  | { readonly ok: true; readonly route: CodexAdmittedRoute }
  | { readonly ok: false; readonly code: ProviderAccountResultCode; readonly label?: string };

export interface CodexAccountAdmissionPort {
  admitCodexRoute(request: CodexAccountAdmissionRequest): Promise<CodexAccountAdmissionOutcome>;
  recordRunEvidence(route: CodexAdmittedRoute, evidence: CodexRunEvidence): Promise<void>;
  previewCodexRoute(request: Omit<CodexAccountAdmissionRequest, 'runId' | 'resume' | 'expectedAdmission'>):
    Promise<{ ok: true; preview: ProviderAccountPreview } | { ok: false; code: ProviderAccountResultCode; label?: string }>;
  recordLeaseChild(leaseId: string, childPid: number): Promise<void>;
  releaseCodexRoute(leaseId: string, reason: ClaudeAccountReservationRelease['reason']): Promise<void>;
}

export interface CodexRunEvidence {
  readonly runId: string;
  readonly kind: CodexCredentialKind;
  readonly identityHash: string | null;
}
