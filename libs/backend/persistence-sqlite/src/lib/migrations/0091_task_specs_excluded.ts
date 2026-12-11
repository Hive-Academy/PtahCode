// 0091_task_specs_excluded — persist the excluded task folders (TASK_2026_2416).
//
// `task_specs_scan_meta` kept only `excluded_count`; the excluded ROWS (folder
// name + typed reason) lived in process, so after a restart that answers from
// the index without a full scan the exclusions drawer was empty. The new column
// holds the rows as a JSON array of `{ folderName, reason }`. Additive only:
// every existing meta row reads `'[]'` until its next scan rewrites it.
//
// Number 0091, not 0090: 0090 is reserved for a peer task (decisions.md row 47).
//
// Static SQL only - no template interpolation (enforced by ESLint
// `no-template-curly-in-migration` + Semgrep `sql-injection-in-migration`).
export const sql = `
ALTER TABLE task_specs_scan_meta ADD COLUMN excluded_json TEXT NOT NULL DEFAULT '[]';
`;
