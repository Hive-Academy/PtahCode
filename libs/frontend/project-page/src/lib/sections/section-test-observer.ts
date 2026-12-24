/** A stand-in for ResizeObserver in the section specs. No jest globals: the lib build compiles this file. */

type Callback = (entries: { contentRect: { width: number } }[]) => void;

export class FakeResizeObserver {
  public static instances: FakeResizeObserver[] = [];
  public observed: Element[] = [];
  public disconnected = false;
  public constructor(private readonly callback: Callback) {
    FakeResizeObserver.instances.push(this);
  }
  public observe(element: Element): void {
    this.observed.push(element);
  }
  public unobserve(): void {
    // not used
  }
  public disconnect(): void {
    this.disconnected = true;
  }

  public static install(): void {
    FakeResizeObserver.instances = [];
    (globalThis as { ResizeObserver?: unknown }).ResizeObserver =
      FakeResizeObserver;
  }

  public static uninstall(): void {
    delete (globalThis as { ResizeObserver?: unknown }).ResizeObserver;
  }

  /** Tells every live observer of `element` that it now has `width`. */
  public static fire(element: Element, width: number): void {
    for (const observer of FakeResizeObserver.instances) {
      if (!observer.disconnected && observer.observed.includes(element)) {
        observer.callback([{ contentRect: { width } }]);
      }
    }
  }
}

export function resizeObservers(): FakeResizeObserver[] {
  return FakeResizeObserver.instances;
}
