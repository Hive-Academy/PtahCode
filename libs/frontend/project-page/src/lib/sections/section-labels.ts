import {
  PROJECT_BUILD_PATHS,
  type ProjectBuildPath,
  type ProjectFact,
  type ProjectGroup,
  type ProjectPart,
  type ProjectPathCoverage,
  type ProjectState,
  type ProjectValueSource,
} from '@ptah-extension/shared';
import type { PtahBadgeTone } from '@ptah-extension/ui';
import { optionTitle } from '../decisions/decision-text';
import type { ProjectView } from '../state/apply-outbox';

/** Words for the page sections. Plain text only: no section binds state as HTML. */

export interface SourceLabel {
  label: string;
  tone: PtahBadgeTone;
}

/** "Build", "Adopt: <vendor class>" or "Outside". The text carries the meaning, not the color. */
export function partClassLabel(part: ProjectPart): string {
  if (part.class === 'adopt') {
    return part.vendorClass ? `Adopt: ${part.vendorClass}` : 'Adopt';
  }
  return part.class === 'outside' ? 'Outside' : 'Build';
}

/** Parts that belong to an optional feature: they may sit in the file with `included: false`. */
export function optionalPartIds(
  state: Pick<ProjectState, 'features'>,
): ReadonlySet<string> {
  return new Set((state.features ?? []).flatMap((f) => f.partIds));
}

/**
 * Parts the page treats as gone: removal waiting to reach Ptah, or out of the
 * file (`included: false`) without being an optional feature's part. An
 * optional part that is off stays on the page, marked "off".
 */
export function removedPartIds(view: ProjectView): ReadonlySet<string> {
  const optional = optionalPartIds(view.state);
  const ids = new Set<string>();
  for (const { part, removalEntry } of view.parts) {
    if (removalEntry || (!part.included && !optional.has(part.id))) {
      ids.add(part.id);
    }
  }
  return ids;
}

/** Plain words for how one build path covers one part. */
export const COVERAGE_WORDS: Readonly<Record<ProjectPathCoverage, string>> = {
  covered: 'Covered',
  partly: 'Partly covered',
  custom: 'You build it',
  gap: 'Not covered',
};

export interface PathOption {
  id: ProjectBuildPath;
  simpleLabel: string;
  label: string;
}

/**
 * The build paths with their names. Names come from the options of the
 * `build-path` decision, so a platform name appears only there; without the
 * decision the path id is the name.
 */
export function pathOptions(state: Pick<ProjectState, 'decisions'>): PathOption[] {
  const decision = state.decisions.find((d) => d.kind === 'build-path');
  return PROJECT_BUILD_PATHS.map((id) => {
    const option = decision?.options.find((o) => o.id === id);
    const label = option?.label ?? id.charAt(0).toUpperCase() + id.slice(1);
    return { id, label, simpleLabel: option ? optionTitle(option, true) : label };
  });
}

export function sourceLabel(
  item: Pick<ProjectFact | ProjectGroup, 'source'> & { editedFrom?: string },
): SourceLabel {
  const source: ProjectValueSource = item.source;
  switch (source) {
    case 'text':
      return { label: 'From your text', tone: 'info' };
    case 'blueprint':
      return { label: 'From blueprint', tone: 'neutral' };
    case 'user':
      return item.editedFrom === undefined
        ? { label: 'You added', tone: 'ok' }
        : { label: 'You edited', tone: 'ok' };
    case 'agent':
      return { label: 'Added by Ptah', tone: 'accent' };
    default:
      return { label: 'Unknown', tone: 'warn' };
  }
}

/** A decision title without its closing question mark, for use inside a sentence. */
export function plainTitle(title: string): string {
  return title.trim().replace(/\?+$/, '');
}
