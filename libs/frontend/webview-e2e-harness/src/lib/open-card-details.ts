import type { Locator } from '@playwright/test';

/** Clicks the details overlay near its top-left corner, clear of the card's inline controls. */
export function openCardDetails(trigger: Locator): Promise<void> {
  return trigger.click({ position: { x: 8, y: 8 } });
}
