/**
 * 0093_task_specs_superseded_by (TASK_2026_2412 P4, 0e retirement queue).
 *
 * Adds the `superseded_by` carrier field to the task-spec index so the
 * doctor, board and harvester can read the retirement relation without
 * reparsing the carrier. The value is the folder name of the successor task,
 * or NULL when there is no successor. The `archived` state is NOT stored
 * here: it is derived from the existing `labels` column (contains
 * `archived`).
 *
 * Additive only: every existing row reads NULL until its next index write.
 *
 * Number 0093 (not 0090): 0090 is task_close_out_linked and 0091 is
 * task_specs_excluded on this branch; 0092 is reserved for the close-out
 * task (decisions.md row 47). Re-check migrations/index.ts before
 * renumbering.
 *
 * Static SQL only - no template interpolation (enforced by ESLint
 * `no-template-curly-in-migration` + Semgrep `sql-injection-in-migration`).
 */
export const sql = `
ALTER TABLE task_specs ADD COLUMN superseded_by TEXT;
`;
