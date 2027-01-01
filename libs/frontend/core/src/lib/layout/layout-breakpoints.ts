/**
 * Single source of truth for Ptah layout breakpoint media queries.
 *
 * `apps/ptah-extension-webview/tailwind.config.js` holds the same literal
 * query strings in `addVariant` calls, and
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

/**
 * The phone line: below 480 px. It matches the `max-[479.98px]:` Tailwind
 * variant and the `cq-narrow` container line, and sits inside `compact`.
 */
export const PHONE_WIDTH_QUERY = '(max-width: 479.98px)';

export type LayoutBreakpoint = 'compact' | 'medium' | 'expanded';
