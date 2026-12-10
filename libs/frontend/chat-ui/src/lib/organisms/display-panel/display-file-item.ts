export type DisplayFileKind =
  | 'markdown-file'
  | 'image-file'
  | 'pdf-file'
  | 'html-file'
  | 'video-file'
  | 'audio-file'
  /**
   * No specific binary preview exists for the extension (code, JSON, plain
   * text, or anything else): the viewer reads it as text through
   * `file:viewContent` and shows it read-only. A read that fails (binary,
   * too large, outside every open workspace, ...) falls back to a fixed
   * "cannot be previewed" notice, with an "Open in editor" button whenever
   * the backend allows it.
   */
  | 'text-file';

/** Address metadata only. File bytes stay in the active viewer. */
export interface DisplayFileItem {
  readonly kind: DisplayFileKind;
  readonly key: string;
  readonly path: string;
  readonly workspaceRoot?: string;
  readonly documentPath?: string;
  readonly requireRegisteredTaskRoot?: true;
  readonly title: string;
  readonly readStatus: 'unread';
  /** 1-based line to scroll to and highlight, for a `text-file` link. */
  readonly line?: number;
}
