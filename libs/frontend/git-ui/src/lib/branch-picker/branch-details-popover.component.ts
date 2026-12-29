import { DOCUMENT } from '@angular/common';
import {
  ChangeDetectionStrategy,
  Component,
  ElementRef,
  computed,
  effect,
  inject,
  input,
  output,
} from '@angular/core';
import { GitBranchesService } from '../services/git-branches.service';

@Component({
  selector: 'ptah-branch-details-popover',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: {
    class: 'relative',
    '(keydown.escape)': 'onEscape($event)',
    '(document:keydown.escape)': 'onEscape($event)',
  },
  template: `@if (isOpen()) {
    <div
      role="dialog"
      aria-label="Branch details"
      data-testid="branch-details"
      class="surface-3 absolute top-full left-0 z-50 mt-1 min-w-64 rounded p-3 text-xs"
    >
      <strong>{{ gitBranches.currentBranch() || '(no branch)' }}</strong>
      <p>Stashes: {{ gitBranches.stashCount() }}</p>
      @if (gitBranches.lastCommit(); as commit) {
        <p title="{{ commit.hash }}">
          {{ commit.shortHash }} · {{ commit.subject }}
        </p>
        <p class="opacity-60">{{ commit.author }}</p>
      }
      @if (firstRemote(); as remote) {
        <p class="truncate" title="{{ remote.fetchUrl }}">
          {{ remote.name }} · {{ remote.fetchUrl }}
        </p>
      }
    </div>
  }`,
})
export class BranchDetailsPopoverComponent {
  protected readonly gitBranches = inject(GitBranchesService);
  private readonly element = inject<ElementRef<HTMLElement>>(ElementRef);
  private readonly document = inject(DOCUMENT);
  readonly isOpen = input.required<boolean>();
  readonly closed = output<void>();
  protected readonly firstRemote = computed(
    () => this.gitBranches.remotes()[0] ?? null,
  );
  constructor() {
    effect((onCleanup) => {
      if (!this.isOpen()) return;
      void this.gitBranches.refreshRemotes();
      // Capture Escape before ancestor sheet/drawer handlers when focus leaves the header.
      const onCaptureEscape = (event: KeyboardEvent): void => {
        if (
          event.key !== 'Escape' ||
          !this.isOpen() ||
          event.defaultPrevented
        ) {
          return;
        }
        if (this.shouldYieldEscape(event.target)) {
          return;
        }
        event.preventDefault();
        event.stopPropagation();
        this.close();
      };
      this.document.addEventListener('keydown', onCaptureEscape, {
        capture: true,
      });
      onCleanup(() => {
        this.document.removeEventListener('keydown', onCaptureEscape, {
          capture: true,
        });
      });
    });
  }
  protected onEscape(event: Event): void {
    if (!this.isOpen() || event.defaultPrevented) return;
    if (this.shouldYieldEscape(event.target)) return;
    event.preventDefault();
    event.stopPropagation();
    this.close();
  }

  private shouldYieldEscape(target: EventTarget | null): boolean {
    if (target instanceof Node && this.element.nativeElement.contains(target)) {
      return false;
    }
    if (target instanceof Element) {
      const enclosingOverlay = target.closest(
        '[role="dialog"], [role="menu"], [role="listbox"]',
      );
      if (
        enclosingOverlay !== null &&
        !this.element.nativeElement.contains(enclosingOverlay) &&
        !enclosingOverlay.contains(this.element.nativeElement)
      ) {
        return true;
      }
      const expandedTrigger = target.closest('[aria-expanded="true"]');
      if (
        expandedTrigger !== null &&
        !this.element.nativeElement.contains(expandedTrigger) &&
        !expandedTrigger.contains(this.element.nativeElement)
      ) {
        return true;
      }
    }
    const header = this.element.nativeElement.closest(
      '[data-testid="git-dock-header"], ptah-git-dock-header',
    );
    return (
      header !== null &&
      target instanceof Node &&
      header.contains(target) &&
      Array.from(
        header.querySelectorAll(
          '[role="dialog"], [role="menu"], [role="listbox"]',
        ),
      ).some((overlay) => !this.element.nativeElement.contains(overlay))
    );
  }

  protected close(): void {
    if (this.isOpen()) this.closed.emit();
  }
}
