import {
  VISUAL_REPORTS_STYLE_NAME,
  type AnswerAudience,
  type VisualReportsSelection,
} from '@ptah-extension/shared';

/** The session half of the gate: what the calling builder knows. */
export interface VisualReportsGateSession {
  /** The builder's own ptah-ui hint condition for this session. */
  readonly ptahUiHint: boolean;
  /** Absent means `agent`. */
  readonly answerAudience?: AnswerAudience;
}

/**
 * The only decision whether the "Visual reports" switch text reaches a
 * session (TASK_2026_2652, design section 12). True only when all hold:
 *
 * 1. the ptah-ui hint is on for this session;
 * 2. the switch is ON;
 * 3. the session answers the user (`answerAudience === 'user'`; absent fails closed);
 * 4. the selected style is not named "Visual Reports" (exact name, never both).
 *
 * Lane option builders never call this, so their prompts never carry the text.
 */
export function visualReportsActive(
  session: VisualReportsGateSession,
  setting: VisualReportsSelection | undefined,
): boolean {
  return (
    session.ptahUiHint &&
    setting?.enabled === true &&
    session.answerAudience === 'user' &&
    setting.selectedStyleName !== VISUAL_REPORTS_STYLE_NAME
  );
}
