import {
  modelPoolKeyForGroup,
  modelPoolKeyForModel,
  modelPoolKeyForScope,
} from '@ptah-extension/shared';

const PROVIDER = 'antigravity';
const PREFIX = PROVIDER + '/';

/** The short pool names are part of the review gateway API. */
export function antigravityModelPool(model: string | null | undefined): string | undefined {
  return (modelPoolKeyForScope(PROVIDER, model) ?? modelPoolKeyForModel(PROVIDER, model))
    ?.slice(PREFIX.length);
}

export function antigravityGroupPool(group: string | undefined): string | undefined {
  return modelPoolKeyForGroup(PROVIDER, group, true)?.slice(PREFIX.length);
}
