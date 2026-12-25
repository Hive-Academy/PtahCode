/**
 * Single source of truth for Ptah layout breakpoint media queries.
 *
 * `apps/ptah-extension-webview/tailwind.config.js` holds the same literal
 * query strings under `theme.extend.screens`, and
 * `apps/ptah-extension-webview/src/app/layout-breakpoints.parity.spec.ts`
 * pins them together.
 */
export const LAYOUT_BREAKPOINT_QUERIES = {
  compact:
    '(max-width: 639.98px), (max-height: 499.98px) and (max-width: 1023.98px)',
  medium:
    '(min-width: 640px) and (max-width: 1023.98px) and (min-height: 500px)',
  expanded: '(min-width: 1024px)',
} as const;

export type LayoutBreakpoint = 'compact' | 'medium' | 'expanded';
