import { TestBed } from '@angular/core/testing';
import { AgyRunPayerComponent } from './agy-run-payer.component';
import { AGY_SPAWN_CHOICES } from './cli-matrix-rows';

describe('AgyRunPayerComponent', () => {
  it('copies only explicit agy spawn fields and keeps clipboard errors private', async () => {
    const fixture = TestBed.createComponent(AgyRunPayerComponent);
    fixture.detectChanges();
    expect(
      fixture.nativeElement.querySelector('[data-testid="agy-run-payer-help"]')
        ?.textContent,
    ).toMatch(
      /The account that pays for one run:\s+Antigravity \(subscription\) by default, or\s+Antigravity \(API\)\./,
    );
    const previous = Object.getOwnPropertyDescriptor(navigator, 'clipboard');
    const writeText = jest
      .fn()
      .mockResolvedValueOnce(undefined)
      .mockRejectedValueOnce(new Error('sentinel-clipboard-error'));
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText },
    });
    try {
      fixture.detectChanges();
      fixture.nativeElement
        .querySelector('[aria-label^="Copy arguments"]')
        .click();
      fixture.detectChanges();
      await fixture.whenStable();
      for (const choice of AGY_SPAWN_CHOICES) {
        const button = document.querySelector<HTMLButtonElement>(
          `[aria-label="Copy arguments for ${choice.label}"]`,
        );
        expect(button).toBeTruthy();
        button?.click();
        await fixture.whenStable();
        fixture.detectChanges();
        expect(writeText).toHaveBeenLastCalledWith(JSON.stringify(choice.args));
      }
      expect(document.body.textContent).toContain('Clipboard unavailable');
      expect(document.body.textContent).not.toContain(
        'sentinel-clipboard-error',
      );
    } finally {
      fixture.destroy();
      if (previous) Object.defineProperty(navigator, 'clipboard', previous);
      else Reflect.deleteProperty(navigator, 'clipboard');
    }
  });
});
