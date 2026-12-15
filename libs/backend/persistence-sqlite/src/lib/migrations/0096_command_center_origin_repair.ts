// One-time repair: a session cannot be a Command Center root once it has a
// parent or was started by an agent (TASK_2026_2461). Static text only.
export const sql = `
UPDATE session_organization SET origin = 'chat'
 WHERE origin = 'command-center'
   AND (parent_session_id IS NOT NULL OR started_by = 'agent');
`;
