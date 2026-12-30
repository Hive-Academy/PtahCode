/**
 * ITracer — platform port for performance tracing / spans.
 *
 * Domain libs (memory-curator, etc.) depend on this interface only. The
 * adapter lives in the platform/host layer:
 *   - `NoopTracer` (vscode-core) is a dependency-free passthrough: it runs the
 *     span body and records nothing.
 */
export interface ITracer {
  startSpan<T>(
    name: string,
    attributes: Record<string, string | number | boolean>,
    fn: () => T,
  ): T;

  addBreadcrumb(
    category: string,
    message: string,
    data?: Record<string, unknown>,
  ): void;
}
