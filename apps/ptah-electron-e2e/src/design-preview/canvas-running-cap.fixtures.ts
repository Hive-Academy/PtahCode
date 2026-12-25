import { ADVANCED_SETTINGS } from '@ptah-extension/shared';
import { dynamicMocks as advancedDynamicMocks, staticMocks, WORKSPACE } from './settings-advanced.fixtures';

export { WORKSPACE };

/** The setting key under review (`canvas.maxRunningSessions`). */
export const CAP_KEY = 'canvas.maxRunningSessions';

const defaults: Record<string, unknown> = Object.fromEntries(
  ADVANCED_SETTINGS.map((setting) => [setting.key, setting.default]),
);

/** RPC mocks for the Settings page and the canvas, with the stored cap set to `limit`. */
export function capMocks(limit: number | null): Record<string, unknown> {
  const values = { ...defaults, 'ptahCliAgents': [], ...(limit === null ? {} : { [CAP_KEY]: limit }) };
  return {
    ...staticMocks,
    ...advancedDynamicMocks,
    // Resolver strings must capture no closures: the values are inlined as JSON.
    'settings:get': `(params) => ({ success: true, value: (${JSON.stringify(values)})[params.key] ?? null })`,
  };
}
