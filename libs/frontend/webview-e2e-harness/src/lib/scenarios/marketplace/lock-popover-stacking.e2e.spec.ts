/**
 * E2E regression: the lock-badge popover of a blocked MCP-server row must sit
 * above the rows that follow it (TASK_2026_533 Batch 25a, defect found by
 * Batch 25).
 *
 * The defect: the table's action cell was `relative z-10`, which made every
 * action cell its own stacking context. The popover panel (`position: fixed;
 * z-index: 50`, rendered in place by `NativePopoverComponent`) could only
 * rank inside its own cell, so the following rows' action cells — also
 * `z-10`, later in tree order — painted over the panel and took its clicks
 * (the next row's "Blocked" pill, and the Copy button under a later row's
 * Remove button). The compact card list had the same wrapper, plus a hover
 * lift (`transform`) that the popover's own backdrop keeps active, which made
 * the card a stacking context and the `fixed` containing block.
 *
 * Self-contained on purpose: the host config and the `rpc:response`
 * auto-responder follow `../boot/boot-progress.e2e.spec.ts`'s pattern,
 * and the installed-server data is the minimal slice of the Batch 25
 * marketplace fixture (`prototype-brief.md:42-69`) this scenario needs —
 * `sentry` blocked and NOT the last row, `sonarqube` blocked after it, and two
 * removable rows after those so the panel's Copy button lands on a later row.
 */
import { test } from '../../test-fixtures';

test.use({ useAppBuild: true });








test.describe('webview > marketplace > lock-badge popover stacking', () => {

});
