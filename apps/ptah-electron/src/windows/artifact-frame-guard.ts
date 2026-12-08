/**
 * A `blob:` URL that the app's own `file:` document created
 * (`blob:file:///<uuid>`): the display dock's HTML and PDF file previews.
 * Only a script in the renderer document can create one; rendered markdown
 * runs no script, and a blob created inside an artifact frame carries the
 * `ptah-artifact:` origin instead, so it stays refused. The HTML preview frame
 * is sandboxed without scripts and carries its own network-blocking CSP.
 */
export function isAllowedRendererBlobFrameUrl(target: string): boolean {
  try {
    const url = new URL(target);
    if (url.protocol !== 'blob:') return false;
    const inner = new URL(url.pathname);
    return inner.protocol === 'file:' && !inner.host && !url.search && !url.hash;
  } catch {
    // degradation-audit: reported — `false` is the guard's invalid-URL result.
    return false;
  }
}

/** Chromium's built-in PDF viewer extension. The ID is fixed in Chromium. */
const PDF_VIEWER_EXTENSION_ID = 'mhjfbmdgcfjbbpaeojofohoefgiehjai';
const UUID_PATH =
  /^\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/**
 * The stream frame of Chromium's built-in PDF viewer
 * (`chrome-extension://<pdf-viewer-id>/<uuid>`). When the display dock shows a
 * PDF blob, the viewer loads the document into this inner frame. Refusing it
 * leaves the viewer empty (0 pages). Only that extension and a bare UUID path
 * are accepted, so no other extension page or query can load.
 */
export function isAllowedPdfViewerFrameUrl(target: string): boolean {
  try {
    const url = new URL(target);
    return url.protocol === 'chrome-extension:' &&
      url.hostname === PDF_VIEWER_EXTENSION_ID &&
      !url.username && !url.password && !url.port &&
      UUID_PATH.test(url.pathname) && !url.search && !url.hash;
  } catch {
    // degradation-audit: reported — `false` is the guard's invalid-URL result.
    return false;
  }
}

/** The shell permits only artifact documents in child frames. */
export function isAllowedArtifactFrameUrl(target: string): boolean {
  try {
    const url = new URL(target);
    return url.protocol === 'ptah-artifact:' &&
      /^[A-Za-z0-9_-]{16,128}$/.test(url.hostname) &&
      url.pathname === '/index.html' && !url.search && !url.hash;
  } catch {
    // degradation-audit: reported — `false` is the guard's invalid-URL result.
    return false;
  }
}
