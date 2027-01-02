import {
  BotCallerLevelSchema,
  type BotCallerCap,
} from '@ptah-extension/shared';

/** Levels from strictest to widest, as declared by the shared schema. */
const LEVELS = BotCallerLevelSchema.options;

/**
 * The stricter union of two caps of the same caller: the lower level, every
 * denied tool of both, and `attended` only when both are attended. The caller
 * identity comes from `stored`.
 */
export function stricterCallerCap(
  stored: BotCallerCap,
  given: BotCallerCap,
): BotCallerCap {
  return {
    ...stored,
    level:
      LEVELS.indexOf(given.level) < LEVELS.indexOf(stored.level)
        ? given.level
        : stored.level,
    deny: [...new Set([...stored.deny, ...given.deny])],
    attended: stored.attended && given.attended,
  };
}
