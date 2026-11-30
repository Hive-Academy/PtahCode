export type DisplayFileKind =
  | 'markdown-file'
  | 'image-file'
  | 'pdf-file'
  | 'html-file'
  | 'video-file'
  | 'audio-file'
  /** No preview exists for the extension; the viewer shows a fixed notice. */
  | 'unsupported-file';

/** Address metadata only. File bytes stay in the active viewer. */
export interface DisplayFileItem {
  readonly kind: DisplayFileKind;
  readonly key: string;
  readonly path: string;
  readonly workspaceRoot?: string;
  readonly documentPath?: string;
  readonly title: string;
  readonly readStatus: 'unread';
}
