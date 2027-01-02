import type { SpaceOpenResult } from '@ptah-extension/shared';
import type { SpaceLaunch } from '../bridge/space-host-port';

export type LanguageChoice = 'auto' | 'en' | 'ar';
export type ClosedState = 'offline' | 'unauthorized' | 'invalid';
export type PageState =
  | { readonly kind: 'loading' }
  | { readonly kind: 'ready'; readonly launch: SpaceLaunch }
  | { readonly kind: ClosedState; readonly reason?: string };

export const INVALID_MANIFEST = 'The app menu could not be read.';

export const HOST_TRANSPORT_ERROR_REASONS = new Set([
  'network',
  'timeout',
  'session-expired',
  'http-error',
  'invalid-response',
]);

export function resolveSpaceLocale(
  choice: LanguageChoice,
  browserLanguage?: string,
): string {
  return choice === 'auto' ? browserLanguage || 'en' : choice;
}

export function languageOf(locale: string): string {
  return locale.split('-')[0].toLowerCase();
}

export function localized(
  labels: Readonly<Record<string, string>> | undefined,
  locale: string,
): string | undefined {
  return (
    labels?.[locale] ??
    labels?.[languageOf(locale)] ??
    labels?.['en'] ??
    Object.values(labels ?? {})[0]
  );
}

export function readOrigin(url: string): string {
  try {
    return new URL(url).origin;
  } catch {
    // degradation-audit: optional-capability - the server origin is an optional label.
    return '';
  }
}

export function failedLaunch(
  failure: Extract<SpaceOpenResult, { ok: false }>,
): PageState {
  if (
    failure.httpStatus === 401 ||
    failure.reason === 'unauthorized' ||
    failure.reason === 'missing-key'
  ) {
    return { kind: 'unauthorized' };
  }
  switch (failure.reason) {
    case 'invalid-resource':
      return {
        kind: 'invalid',
        reason:
          'The app document has an unsupported format or exceeds the size limit.',
      };
    case 'invalid-response':
      return {
        kind: 'invalid',
        reason: 'The app server sent an invalid response.',
      };
    case 'not-found':
      return { kind: 'invalid', reason: 'This Space is unavailable.' };
    default:
      return { kind: 'offline' };
  }
}
