import type {
  ProjectFact,
  ProjectGroup,
  ProjectStateReadResult,
} from '../project-state.types';

/** harness:get-project-state: read `.ptah/project-state.json` of an open workspace folder. */
export interface HarnessGetProjectStateParams {
  workspaceRoot: string;
}
export type HarnessGetProjectStateResult =
  | { success: true; result: ProjectStateReadResult }
  | { success: false; error: string };

/** harness:extract-facts: understand a free-text project description. */
export interface HarnessExtractFactsParams {
  /** At most 4,000 characters. Untrusted text. */
  text: string;
}
export type HarnessExtractFactsResult =
  | { success: true; facts: ProjectFact[]; groups: ProjectGroup[] }
  | { success: false; error: string };
