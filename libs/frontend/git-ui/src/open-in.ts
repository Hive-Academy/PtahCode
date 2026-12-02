/**
 * Git UI - "Open in editor" entry point
 *
 * Lightweight barrel that exports only the external-editor launcher and its
 * confirmation UI (no review shell, no spot editor, no CodeMirror):
 *
 *   import { EditorLauncherService } from '@ptah-extension/git-ui/open-in';
 *
 * Issue #1524: the chat display dock's file viewer opens an unsupported or
 * outside-workspace file's "Open in editor" button through this same
 * mechanism the Git panel's spot editor already used, without pulling the
 * review shell into the webview's initial bundle.
 */

export { EditorLauncherService } from './lib/services/editor-launcher.service';
export {
  OPEN_IN_REMEMBERS_TARGET,
  OpenInButtonComponent,
  type OpenInButtonMode,
  type OpenInRequest,
} from './lib/open-in/open-in-button.component';
export {
  GitConfirmDialogComponent,
  type GitConfirmDialogTone,
} from './lib/shared/git-confirm-dialog.component';
