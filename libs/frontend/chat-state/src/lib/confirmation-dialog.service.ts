import { Injectable, signal } from '@angular/core';

export interface ConfirmationDialogCheckbox {
  id: string;
  label: string;
  defaultChecked?: boolean;
}

export interface ConfirmationDialogOptions {
  title: string;
  signal?: AbortSignal;
  message: string;
  confirmLabel?: string;
  cancelLabel?: string;
  confirmStyle?: 'primary' | 'error' | 'warning';
  checkboxes?: ConfirmationDialogCheckbox[];
  /** A way out beside Cancel, for example to a settings page. It cancels first. */
  link?: { readonly label: string; readonly open: () => void };
}

export type ConfirmationDialogResult =
  | { confirmed: true; checkboxes: Record<string, boolean> }
  | { confirmed: false };

type BooleanResolver = (value: boolean) => void;
type ResultResolver = (value: ConfirmationDialogResult) => void;

@Injectable({ providedIn: 'root' })
export class ConfirmationDialogService {
  private readonly _isOpen = signal(false);
  private readonly _options = signal<ConfirmationDialogOptions | null>(null);
  readonly isOpen = this._isOpen.asReadonly();
  readonly options = this._options.asReadonly();

  private resolveBoolean: BooleanResolver | null = null;
  private resolveResult: ResultResolver | null = null;
  private abortCleanup: (() => void) | null = null;

  confirm(options: ConfirmationDialogOptions): Promise<boolean> {
    // A caller that a newer dialog replaces must not wait forever.
    if (options.signal?.aborted) return Promise.resolve(false);
    if (this._isOpen()) this.handleCancel();
    return new Promise((resolve) => {
      this.resolveBoolean = resolve;
      this.resolveResult = null;
      this._options.set({
        confirmLabel: 'Confirm',
        cancelLabel: 'Cancel',
        confirmStyle: 'primary',
        ...options,
      });
      this._isOpen.set(true);
      this.watchAbort(options.signal);
    });
  }

  confirmWithCheckboxes(
    options: ConfirmationDialogOptions,
  ): Promise<ConfirmationDialogResult> {
    if (options.signal?.aborted) return Promise.resolve({ confirmed: false });
    if (this._isOpen()) this.handleCancel();
    return new Promise((resolve) => {
      this.resolveResult = resolve;
      this.resolveBoolean = null;
      this._options.set({
        confirmLabel: 'Confirm',
        cancelLabel: 'Cancel',
        confirmStyle: 'primary',
        ...options,
      });
      this._isOpen.set(true);
      this.watchAbort(options.signal);
    });
  }

  private watchAbort(signal?: AbortSignal): void {
    if (!signal) return;
    const current = this.resolveBoolean ?? this.resolveResult;
    const onAbort = () => {
      if (this.resolveBoolean === current || this.resolveResult === current)
        this.handleCancel();
    };
    signal.addEventListener('abort', onAbort, { once: true });
    this.abortCleanup = () => signal.removeEventListener('abort', onAbort);
    if (signal.aborted) onAbort();
  }

  handleConfirm(): void {
    this.abortCleanup?.();
    this.abortCleanup = null;
    this._isOpen.set(false);
    this._options.set(null);
    if (this.resolveBoolean) {
      this.resolveBoolean(true);
      this.resolveBoolean = null;
    }
    if (this.resolveResult) {
      this.resolveResult({ confirmed: true, checkboxes: {} });
      this.resolveResult = null;
    }
  }

  handleConfirmWithState(checkboxes: Record<string, boolean>): void {
    this.abortCleanup?.();
    this.abortCleanup = null;
    this._isOpen.set(false);
    this._options.set(null);
    if (this.resolveResult) {
      this.resolveResult({ confirmed: true, checkboxes: { ...checkboxes } });
      this.resolveResult = null;
    }
    if (this.resolveBoolean) {
      this.resolveBoolean(true);
      this.resolveBoolean = null;
    }
  }

  handleCancel(): void {
    this.abortCleanup?.();
    this.abortCleanup = null;
    this._isOpen.set(false);
    this._options.set(null);
    if (this.resolveBoolean) {
      this.resolveBoolean(false);
      this.resolveBoolean = null;
    }
    if (this.resolveResult) {
      this.resolveResult({ confirmed: false });
      this.resolveResult = null;
    }
  }
}
