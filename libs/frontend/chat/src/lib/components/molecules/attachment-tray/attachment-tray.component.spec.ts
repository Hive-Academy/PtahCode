import { Component, inject, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { ClaudeRpcService } from '@ptah-extension/core';
import { FilePickerService } from '../../../services/file-picker.service';
import { ComposerAttachmentsService } from '../../../services/composer-attachments.service';
import { AttachmentTrayComponent } from './attachment-tray.component';

@Component({
  standalone: true,
  imports: [AttachmentTrayComponent],
  providers: [ComposerAttachmentsService],
  template: '<ptah-attachment-tray [imagesBlocked]="blocked()" />',
})
class TrayHost {
  readonly attachments = inject(ComposerAttachmentsService);
  readonly blocked = signal(false);
}

describe('AttachmentTrayComponent', () => {
  it('shows labelled pick and remove buttons, chips, and errors', () => {
    TestBed.configureTestingModule({
      imports: [TrayHost],
      providers: [
        { provide: ClaudeRpcService, useValue: { call: jest.fn() } },
        {
          provide: FilePickerService,
          useValue: { isFileSupported: () => true },
        },
      ],
    });
    const fixture = TestBed.createComponent(TrayHost);
    fixture.componentInstance.attachments.addFile({
      path: '/ws/brief.md',
      name: 'brief.md',
      size: 12,
      type: 'text',
      isLarge: false,
      tokenEstimate: 3,
    });
    fixture.componentInstance.attachments.showError('Image too large');
    fixture.detectChanges();
    const element = fixture.nativeElement as HTMLElement;
    expect(
      element.querySelector('button[aria-label="Attach files"]'),
    ).not.toBeNull();
    expect(
      element.querySelector('button[aria-label="Attach images"]'),
    ).not.toBeNull();
    expect(
      element.querySelector(
        '[role="group"][aria-label="Drop image attachments here"]',
      ),
    ).not.toBeNull();
    expect(element.querySelector('[role="alert"]')?.textContent).toContain(
      'Image too large',
    );
    const chipRow = element.querySelector('.ptah-fold-fade');
    expect(chipRow?.classList.contains('compact:flex-nowrap')).toBe(true);
    expect(chipRow?.classList.contains('compact:overflow-x-auto')).toBe(true);
    expect(
      chipRow?.classList.contains('compact:max-h-[min(12rem,40dvh)]'),
    ).toBe(false);
    const remove = element.querySelector(
      'button[aria-label="Remove brief.md"]',
    ) as HTMLButtonElement;
    expect(remove).not.toBeNull();
    remove.click();
    fixture.detectChanges();
    expect(fixture.componentInstance.attachments.files()).toHaveLength(0);
    fixture.destroy();
  });

  it('flags image chips as unsendable only when images are blocked', () => {
    TestBed.configureTestingModule({
      imports: [TrayHost],
      providers: [
        { provide: ClaudeRpcService, useValue: { call: jest.fn() } },
        {
          provide: FilePickerService,
          useValue: { isFileSupported: () => true },
        },
      ],
    });
    const fixture = TestBed.createComponent(TrayHost);
    fixture.componentInstance.attachments.images.set([
      {
        id: 'img-1',
        data: 'aGk=',
        mediaType: 'image/png',
        dataUrl: 'data:image/png;base64,aGk=',
        name: 'shot.png',
      },
    ]);
    fixture.detectChanges();
    const element = fixture.nativeElement as HTMLElement;
    expect(
      element.querySelector('[data-testid="attachment-image-blocked"]'),
    ).toBeNull();
    fixture.componentInstance.blocked.set(true);
    fixture.detectChanges();
    expect(
      element.querySelector('[data-testid="attachment-image-blocked"]')
        ?.textContent,
    ).toBe("Can't send");
    expect(
      element.querySelector('button[aria-label="Remove shot.png"]')?.classList,
    ).toContain('opacity-100');
    fixture.destroy();
  });

  it('shows a placeholder, never an empty data: URL, for an image without bytes', () => {
    TestBed.configureTestingModule({
      imports: [TrayHost],
      providers: [
        { provide: ClaudeRpcService, useValue: { call: jest.fn() } },
        {
          provide: FilePickerService,
          useValue: { isFileSupported: () => true },
        },
      ],
    });
    const fixture = TestBed.createComponent(TrayHost);
    fixture.componentInstance.attachments.images.set([
      {
        id: 'img-1',
        data: 'aGk=',
        mediaType: 'image/png',
        dataUrl: 'data:image/png;base64,aGk=',
        name: 'shot.png',
      },
      // A remote upload keeps no bytes; another device's queued image arrives with `data: ''`.
      {
        id: 'img-2',
        data: '',
        mediaType: 'image/jpeg',
        dataUrl: 'data:image/jpeg;base64,',
        name: 'phone.jpg',
      },
    ]);
    fixture.detectChanges();
    const imageChip = fixture.nativeElement.querySelector(
      '.ptah-fold-fade .group',
    ) as HTMLElement;
    expect(imageChip.classList.contains('compact:flex')).toBe(true);
    expect(imageChip.classList.contains('compact:shrink-0')).toBe(true);
    const chipRemove = (
      imageChip.querySelector(
        'button[aria-label="Remove shot.png"]',
      ) as HTMLElement
    ).parentElement as HTMLElement;
    expect(chipRemove.classList.contains('compact:static')).toBe(true);
    const element = fixture.nativeElement as HTMLElement;
    const shot = element.querySelector(
      '[role="img"][aria-label="shot.png"]',
    ) as HTMLElement;
    expect(shot.style.backgroundImage).toContain('data:image/png;base64,aGk=');
    const placeholders = element.querySelectorAll(
      '[data-testid="attachment-image-placeholder"]',
    );
    expect(placeholders).toHaveLength(1);
    expect(placeholders[0].getAttribute('aria-label')).toBe('phone.jpg');
    expect(placeholders[0].getAttribute('role')).toBe('img');
    expect((placeholders[0] as HTMLElement).style.backgroundImage).toBe('');
    expect(element.innerHTML).not.toContain('base64,)');
    expect(
      element.querySelector('button[aria-label="Remove phone.jpg"]'),
    ).not.toBeNull();
    fixture.destroy();
  });

  it('scrolls a focused chip button into view without smooth scrolling', () => {
    TestBed.configureTestingModule({
      imports: [TrayHost],
      providers: [
        { provide: ClaudeRpcService, useValue: { call: jest.fn() } },
        {
          provide: FilePickerService,
          useValue: { isFileSupported: () => true },
        },
      ],
    });
    const fixture = TestBed.createComponent(TrayHost);
    fixture.componentInstance.attachments.images.set([
      {
        id: 'img-focus',
        data: 'aGk=',
        mediaType: 'image/png',
        dataUrl: 'data:image/png;base64,aGk=',
        name: 'shot.png',
      },
    ]);
    fixture.detectChanges();
    const element = fixture.nativeElement as HTMLElement;
    const row = element.querySelector('.ptah-fold-fade') as HTMLElement;
    const remove = element.querySelector(
      'button[aria-label="Remove shot.png"]',
    ) as HTMLButtonElement;
    expect(remove).not.toBeNull();
    expect(remove.classList.contains('compact:scroll-m-1')).toBe(true);

    const scrollSpy = jest.fn();
    const original = HTMLElement.prototype.scrollIntoView;
    HTMLElement.prototype.scrollIntoView = scrollSpy;
    try {
      remove.dispatchEvent(new FocusEvent('focusin', { bubbles: true }));
      expect(scrollSpy).toHaveBeenCalledTimes(1);
      expect(scrollSpy).toHaveBeenCalledWith({
        block: 'nearest',
        inline: 'nearest',
      });

      scrollSpy.mockClear();
      row.dispatchEvent(new FocusEvent('focusin', { bubbles: true }));
      expect(scrollSpy).not.toHaveBeenCalled();
    } finally {
      HTMLElement.prototype.scrollIntoView = original;
    }
    fixture.destroy();
  });

  it('gives a blocked image chip the full name as its title and accessible name', () => {
    TestBed.configureTestingModule({
      imports: [TrayHost],
      providers: [
        { provide: ClaudeRpcService, useValue: { call: jest.fn() } },
        {
          provide: FilePickerService,
          useValue: { isFileSupported: () => true },
        },
      ],
    });
    const fixture = TestBed.createComponent(TrayHost);
    fixture.componentInstance.blocked.set(true);
    fixture.componentInstance.attachments.images.set([
      {
        id: 'img-long',
        data: 'aGk=',
        mediaType: 'image/png',
        dataUrl: 'data:image/png;base64,aGk=',
        name: 'screenshot-of-the-very-long-mobile-layout-check-final.png',
      },
    ]);
    fixture.detectChanges();
    const element = fixture.nativeElement as HTMLElement;
    const name = 'screenshot-of-the-very-long-mobile-layout-check-final.png';
    const chip = element.querySelector(`[title="${name}"]`);
    expect(chip).not.toBeNull();
    expect(
      element.querySelector(`[role="img"][aria-label="${name}"]`),
    ).not.toBeNull();
    fixture.destroy();
  });
});
