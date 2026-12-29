import {
  ComponentRef,
  DestroyRef,
  Directive,
  Injectable,
  ViewContainerRef,
  inject,
  signal,
} from '@angular/core';

/** An attached view container keeps the Space iframe's browsing context alive. */
@Injectable({ providedIn: 'root' })
export class SpaceSurfaceOutlet {
  private readonly container = signal<ViewContainerRef | null>(null);
  public readonly location = this.container.asReadonly();
  private view?: ComponentRef<{ close(): Promise<void> }>;
  private spaceId?: string;
  private closing?: Promise<void>;
  private switchGeneration = 0;

  public async show(
    spaceId: string,
    create: (
      container: ViewContainerRef,
    ) => ComponentRef<{ close(): Promise<void> }>,
  ): Promise<void> {
    const generation = ++this.switchGeneration;
    const container = this.container();
    if (!container || (this.spaceId === spaceId && !this.closing)) return;

    if (this.view) {
      this.closing ??= this.closeView(this.view);
      await this.closing;
    }

    if (generation !== this.switchGeneration || this.container() !== container)
      return;
    this.view = create(container);
    this.spaceId = spaceId;
  }

  public cancelPendingSwitch(): void {
    this.switchGeneration++;
  }

  private async closeView(
    view: ComponentRef<{ close(): Promise<void> }>,
  ): Promise<void> {
    try {
      await view.instance.close();
    } finally {
      if (this.view === view) {
        view.destroy();
        this.view = undefined;
        this.spaceId = undefined;
        this.closing = undefined;
      }
    }
  }

  public register(container: ViewContainerRef): () => void {
    this.container.set(container);
    return () => {
      if (this.container() !== container) return;
      this.cancelPendingSwitch();
      this.container.set(null);
      this.view = undefined;
      this.spaceId = undefined;
      this.closing = undefined;
    };
  }
}

@Directive({ selector: '[ptahSpaceSurfaceOutlet]' })
export class SpaceSurfaceOutletDirective {
  public constructor() {
    const unregister = inject(SpaceSurfaceOutlet).register(
      inject(ViewContainerRef),
    );
    inject(DestroyRef).onDestroy(unregister);
  }
}
