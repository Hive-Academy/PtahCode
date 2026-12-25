import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { BranchDetailsPopoverComponent } from './branch-details-popover.component';
import { GitBranchesService } from '../services/git-branches.service';
describe('BranchDetailsPopoverComponent', () => {
  it('renders current branch details and lazily refreshes remotes', async () => {
    const refreshRemotes = jest.fn();
    const branches = {
      currentBranch: signal('main'),
      stashCount: signal(2),
      lastCommit: signal(null),
      remotes: signal([]),
      refreshRemotes,
    };
    await TestBed.configureTestingModule({
      imports: [BranchDetailsPopoverComponent],
      providers: [{ provide: GitBranchesService, useValue: branches }],
    }).compileComponents();
    const fixture = TestBed.createComponent(BranchDetailsPopoverComponent);
    fixture.componentRef.setInput('isOpen', true);
    fixture.detectChanges();
    expect(fixture.nativeElement.textContent).toContain('main');
    expect(refreshRemotes).toHaveBeenCalled();
  });

  it('closes via document capture Escape even when focus moved to an outside control', async () => {
    const branches = {
      currentBranch: signal('main'),
      stashCount: signal(0),
      lastCommit: signal(null),
      remotes: signal([]),
      refreshRemotes: jest.fn(),
    };
    await TestBed.configureTestingModule({
      imports: [BranchDetailsPopoverComponent],
      providers: [{ provide: GitBranchesService, useValue: branches }],
    }).compileComponents();

    const fixture = TestBed.createComponent(BranchDetailsPopoverComponent);
    const closedSpy = jest.fn();
    fixture.componentInstance.closed.subscribe(closedSpy);
    fixture.componentRef.setInput('isOpen', true);
    fixture.detectChanges();

    const outsideTab = document.createElement('button');
    outsideTab.setAttribute('role', 'tab');
    document.body.appendChild(outsideTab);
    try {
      outsideTab.focus();
      const sheetEscapeSpy = jest.fn();
      document.body.addEventListener('keydown', sheetEscapeSpy);
      try {
        outsideTab.dispatchEvent(
          new KeyboardEvent('keydown', {
            key: 'Escape',
            bubbles: true,
            cancelable: true,
          }),
        );
      } finally {
        document.body.removeEventListener('keydown', sheetEscapeSpy);
      }

      expect(closedSpy).toHaveBeenCalledTimes(1);
      expect(sheetEscapeSpy).not.toHaveBeenCalled();
    } finally {
      outsideTab.remove();
    }
  });

  it('yields Escape when target is an external expanded popup trigger', async () => {
    const branches = {
      currentBranch: signal('main'),
      stashCount: signal(0),
      lastCommit: signal(null),
      remotes: signal([]),
      refreshRemotes: jest.fn(),
    };
    await TestBed.configureTestingModule({
      imports: [BranchDetailsPopoverComponent],
      providers: [{ provide: GitBranchesService, useValue: branches }],
    }).compileComponents();

    const fixture = TestBed.createComponent(BranchDetailsPopoverComponent);
    const closedSpy = jest.fn();
    fixture.componentInstance.closed.subscribe(closedSpy);
    fixture.componentRef.setInput('isOpen', true);
    fixture.detectChanges();

    const trigger = document.createElement('button');
    trigger.setAttribute('aria-haspopup', 'menu');
    trigger.setAttribute('aria-expanded', 'true');
    document.body.appendChild(trigger);
    try {
      trigger.focus();
      const triggerEscapeSpy = jest.fn((event: Event) => {
        event.preventDefault();
        event.stopPropagation();
      });
      trigger.addEventListener('keydown', triggerEscapeSpy);
      trigger.dispatchEvent(
        new KeyboardEvent('keydown', {
          key: 'Escape',
          bubbles: true,
          cancelable: true,
        }),
      );

      expect(triggerEscapeSpy).toHaveBeenCalledTimes(1);
      expect(closedSpy).not.toHaveBeenCalled();
    } finally {
      trigger.remove();
    }
  });
});
