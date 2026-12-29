import {
  GhExecutableResolver,
  type ExecutableResolverOptions,
} from './gh-executable-resolver';
import type { GhResolverPort } from './github-ports';

export function gitExecutable(
  options: ExecutableResolverOptions,
): GhResolverPort {
  return new GhExecutableResolver(options, 'git');
}
