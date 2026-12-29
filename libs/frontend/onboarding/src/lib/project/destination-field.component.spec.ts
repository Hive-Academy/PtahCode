import { provideZonelessChangeDetection } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { DestinationFieldComponent } from './destination-field.component';

describe('DestinationFieldComponent', () => {
  beforeEach(() => {
    TestBed.configureTestingModule({
      providers: [provideZonelessChangeDetection()],
    });
  });

  function render() {
    const fixture = TestBed.createComponent(DestinationFieldComponent);
    fixture.detectChanges();
    return { fixture, host: fixture.nativeElement as HTMLElement };
  }

  it('starts with an explicit folder choice and emits once', () => {
    const { fixture, host } = render();
    const choose = jest.fn();
    fixture.componentInstance.chooseFolder.subscribe(choose);
    expect(host.textContent).toContain('Choose folder');
    host.querySelector('button')?.click();
    expect(choose).toHaveBeenCalledTimes(1);
  });

  it.each([
    'C:\\Projects\\' + 'long-name'.repeat(40),
    '/home/example/' + 'long-name/'.repeat(40),
  ])(
    'preserves a long path and provides wrapping and its full title: %s',
    (path) => {
      const { fixture, host } = render();
      fixture.componentRef.setInput('childPath', path);
      fixture.detectChanges();
      const fullPath = host.querySelector('[title]');
      expect(fullPath?.textContent).toContain(path);
      expect(fullPath?.getAttribute('title')).toBe(path);
      expect(fullPath?.classList.contains('[overflow-wrap:anywhere]')).toBe(
        true,
      );
      expect(host.querySelector('button')?.getAttribute('aria-label')).toBe(
        'Change folder',
      );
    },
  );

  it.each(['Choose a folder.', 'Choose a writable folder.'])(
    'links the error and can focus the picker: %s',
    (error) => {
      const { fixture, host } = render();
      fixture.componentRef.setInput('error', error);
      fixture.detectChanges();
      document.body.appendChild(host);
      fixture.componentInstance.focus();
      const button = host.querySelector('button');
      expect(document.activeElement).toBe(button);
      expect(button?.getAttribute('aria-invalid')).toBe('true');
      expect(host.querySelector('[role="alert"]')?.id).toBe(
        button?.getAttribute('aria-describedby'),
      );
      expect(host.querySelector('[role="alert"]')?.textContent).toContain(
        error,
      );
      host.remove();
    },
  );

  it('uses unique IDs', () => {
    expect(render().host.querySelector('button')?.id).not.toBe(
      render().host.querySelector('button')?.id,
    );
  });

  it('refuses a pick while busy and keeps the focus on the button', () => {
    const { fixture, host } = render();
    const choose = jest.fn();
    fixture.componentInstance.chooseFolder.subscribe(choose);
    document.body.appendChild(host);
    fixture.componentInstance.focus();
    fixture.componentRef.setInput('disabled', true);
    fixture.detectChanges();
    const button = host.querySelector('button');
    expect(button?.disabled).toBe(false);
    expect(button?.getAttribute('aria-disabled')).toBe('true');
    expect(document.activeElement).toBe(button);
    button?.click();
    expect(choose).not.toHaveBeenCalled();
    host.remove();
  });

  it.each([
    [null, 'Choose folder for notes'],
    ['/projects/notes', 'Change folder for notes'],
  ])('names the repository in the button with path %s', (path, name) => {
    const { fixture, host } = render();
    fixture.componentRef.setInput('itemName', 'notes');
    fixture.componentRef.setInput('childPath', path);
    fixture.detectChanges();
    expect(host.querySelector('button')?.getAttribute('aria-label')).toBe(name);
  });
});
