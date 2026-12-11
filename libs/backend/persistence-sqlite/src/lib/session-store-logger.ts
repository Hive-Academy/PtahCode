import type { Logger } from '@ptah-extension/vscode-core';

/**
 * The logger slice the session store connection and the migration runner use.
 * A worker process passes its own forwarding logger of this shape.
 */
export type SessionStoreLogger = Pick<Logger, 'debug' | 'info' | 'warn' | 'error'>;
