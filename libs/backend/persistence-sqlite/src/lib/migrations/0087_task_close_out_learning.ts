// Migration 0087 adds learning wait and conflict details and requeues learning
// steps that exhausted retries while the task carrier was missing.
export const sql = `
ALTER TABLE task_close_out_runs ADD COLUMN identity_conflict TEXT NULL;
ALTER TABLE task_close_out_steps ADD COLUMN waits INTEGER NOT NULL DEFAULT 0;
ALTER TABLE task_close_out_steps ADD COLUMN detail TEXT NULL;

UPDATE task_close_out_steps
SET state = 'pending',
    reason = 'requeued-no-carrier',
    attempts = 0,
    detail = json_object(
      'requeuedFrom',
      json_object('state', state, 'reason', reason, 'attempts', attempts)
    )
WHERE step = 'learning'
  AND state = 'failed'
  AND reason = 'no-carrier'
  AND attempts >= 5;
`;
