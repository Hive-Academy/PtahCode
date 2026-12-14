// Existing organization rows and new inserts both default to chat.
export const sql = `
ALTER TABLE session_organization ADD COLUMN origin TEXT NOT NULL DEFAULT 'chat';
`;
