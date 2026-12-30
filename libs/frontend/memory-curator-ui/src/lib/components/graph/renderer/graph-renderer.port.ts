import type { GraphModel } from '../model/graph.types';

export interface GraphRendererEvents {
  nodeClick: { id: string; additive: boolean };
  stageClick: void;
  nodeHover: { id: string | null; x?: number; y?: number };
  layoutState: { running: boolean };
  viewportChange: void;
}

/** Options of a pan to a node. */
export interface GraphFocusOptions {
  /**
   * Width (CSS px) of a panel that covers the right edge of the canvas. The
   * node is centred in the part of the canvas that stays visible.
   */
  readonly rightInset?: number;
  /** Pan only when the node is outside the visible part of the canvas. */
  readonly onlyIfHidden?: boolean;
}

export interface GraphRendererPort {
  mount(container: HTMLElement, options: { reducedMotion: boolean }): void;
  setModel(model: GraphModel): void;
  setSelection(ids: readonly string[]): void;
  setHighlight(ids: ReadonlySet<string> | null): void;
  setFrozen(on: boolean): void;
  setLabelsVisible(on: boolean): void;
  relayout(): void;
  fit(): void;
  zoom(delta: 1 | -1): void;
  focus(id: string, options?: GraphFocusOptions): void;
  positions(): ReadonlyMap<string, { x: number; y: number }>;
  viewport(): { x: number; y: number; width: number; height: number } | null;
  on<K extends keyof GraphRendererEvents>(
    event: K,
    callback: (payload: GraphRendererEvents[K]) => void,
  ): () => void;
  resize(): void;
  destroy(): void;
}
