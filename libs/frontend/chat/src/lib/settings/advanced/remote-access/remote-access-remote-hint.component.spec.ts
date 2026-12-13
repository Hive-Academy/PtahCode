import { TestBed } from '@angular/core/testing';
import { RemoteAccessRemoteHintComponent } from './remote-access-remote-hint.component';

describe('RemoteAccessRemoteHintComponent (X1)', () => {
  afterEach(() => TestBed.resetTestingModule());

  it('renders only the heading and the exact static text, with no control, link or status', () => {
    TestBed.configureTestingModule({ imports: [RemoteAccessRemoteHintComponent] });
    const fixture = TestBed.createComponent(RemoteAccessRemoteHintComponent);
    fixture.detectChanges();
    const element = fixture.nativeElement as HTMLElement;
    expect(element.querySelector('h3')?.textContent?.trim()).toBe('Remote access');
    expect(
      element.querySelector('[data-testid="remote-access-remote-hint"]')?.textContent?.trim(),
    ).toBe('Manage remote access on the desktop');
    expect(element.querySelectorAll('input, button, a, code, [role="status"], [ptahbadge]')).toHaveLength(0);
  });
});
