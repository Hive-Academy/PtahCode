import { TestBed } from '@angular/core/testing';
import {
  DESKTOP_ONLY_TEXT,
  DesktopOnlyNoticeComponent,
} from './desktop-only-notice.component';

describe('DesktopOnlyNoticeComponent', () => {
  const render = (text?: string): HTMLElement => {
    const fixture = TestBed.createComponent(DesktopOnlyNoticeComponent);
    if (text) fixture.componentRef.setInput('text', text);
    fixture.detectChanges();
    return fixture.nativeElement as HTMLElement;
  };

  it('says the reason as visible text, not in a title', () => {
    const host = render();
    expect(host.textContent?.trim()).toBe(DESKTOP_ONLY_TEXT);
    expect(host.querySelector('[title]')).toBeNull();
  });

  it('shows the text of the section and holds no control', () => {
    const host = render('Sign in from the desktop app.');
    expect(host.textContent?.trim()).toBe('Sign in from the desktop app.');
    expect(host.querySelector('button, a, input')).toBeNull();
  });
});
