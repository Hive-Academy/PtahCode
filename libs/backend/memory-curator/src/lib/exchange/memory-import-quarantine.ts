/**
 * The quarantine reason of an imported memory that waits for the user.
 *
 * It has a file of its own because the store and the importer both need it, and
 * the importer already depends on the store.
 */
export const MEMORY_IMPORT_QUARANTINE_REASON = 'import:pending-review';
