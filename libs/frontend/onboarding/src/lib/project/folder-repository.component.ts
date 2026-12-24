import { ChangeDetectionStrategy, Component, inject } from '@angular/core';
import { DatePipe } from '@angular/common';
import { BrandMarkComponent, PtahBadgeDirective } from '@ptah-extension/ui';
import {
  GitBranch,
  GitCommitHorizontal,
  LucideAngularModule,
} from 'lucide-angular';
import { FolderRepositoryStore } from './folder-repository.store';

/** One line about the repository of the open folder. Empty for a plain folder. */
@Component({
  selector: 'ptah-folder-repository',
  standalone: true,
  imports: [
    BrandMarkComponent,
    DatePipe,
    LucideAngularModule,
    PtahBadgeDirective,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: {
    class: 'block min-w-0 empty:hidden',
    'data-testid': 'folder-repository',
  },
  template: `
    @if (store.repository(); as repository) {
      <span
        class="flex min-w-0 flex-wrap items-center gap-x-4 gap-y-1 text-xs leading-4 text-base-content-muted"
      >
        @if (repository.github; as name) {
          <span
            class="inline-flex min-w-0 items-center gap-1.5 font-medium text-base-content"
            ><ptah-brand-mark
              brandSlug="github"
              label="GitHub"
              size="sm"
            /><span class="sr-only">GitHub repository </span>{{ name }}</span
          >
        } @else {
          <span ptahBadge>Git repository</span>
        }
        @if (repository.branch; as branch) {
          <span class="inline-flex min-w-0 items-center gap-1"
            ><lucide-angular
              [img]="branchIcon"
              class="size-3.5 shrink-0"
              aria-hidden="true"
            /><span class="sr-only">Branch </span>{{ branch }}</span
          >
        }
        @if (repository.lastCommit; as commit) {
          <span class="inline-flex min-w-0 items-center gap-1"
            ><lucide-angular
              [img]="commitIcon"
              class="size-3.5 shrink-0"
              aria-hidden="true"
            /><span class="sr-only">Last commit </span
            ><span class="max-w-80 truncate" [title]="commit.subject">{{
              commit.subject
            }}</span
            ><span class="shrink-0"
              >· {{ commit.time | date: 'mediumDate' }}</span
            ></span
          >
        }
      </span>
    }
  `,
})
export class FolderRepositoryComponent {
  protected readonly store = inject(FolderRepositoryStore);
  protected readonly branchIcon = GitBranch;
  protected readonly commitIcon = GitCommitHorizontal;
}
