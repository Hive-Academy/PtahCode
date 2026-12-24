import { By } from '@angular/platform-browser';
import { CircleDollarSign } from 'lucide-angular';
import { TestBed } from '@angular/core/testing';
import type { ProjectRisk } from '@ptah-extension/shared';
import { RisksComponent } from './risks.component';
import { makeDecision, makeState, viewOf } from './section-test-data';

const risks: ProjectRisk[] = [
  { id: 'r-tax', label: 'Tax is not settled', kind: 'money', level: 'high', why: 'Nobody chose the seller.', decisionId: 'auth' },
  { id: 'r-weeks', label: 'The weeks are tight', kind: 'time', level: 'medium', why: 'Twelve weeks is short.' },
  { id: 'r-cost', label: 'Cost grows', kind: 'money', level: 'low', why: 'Fees rise with members.', decisionId: 'gone' },
];

describe('RisksComponent', () => {
  function render(over = { risks }) {
    const fixture = TestBed.createComponent(RisksComponent);
    fixture.componentRef.setInput('view', viewOf(makeState({ ...over, decisions: [makeDecision()] })));
    fixture.detectChanges();
    return fixture;
  }
  const root = (f: { nativeElement: HTMLElement }) => f.nativeElement;

  it('shows a Time and a Money gauge with the highest level as a word and the number of risks', () => {
    const fixture = render();
    const gauges = root(fixture).querySelectorAll('.gauge');
    expect(gauges).toHaveLength(2);
    const money = root(fixture).querySelector('[data-kind="money"]') as HTMLElement;
    expect(money.querySelector('[data-testid="gauge-word"]')?.textContent).toBe('High');
    const icon = fixture.debugElement.query(By.css('[data-kind="money"] lucide-angular'));
    expect(icon.componentInstance.img).toBe(CircleDollarSign);
    expect(icon.nativeElement.getAttribute('aria-hidden')).toBe('true');
    expect(money.textContent).toContain('2 risks (estimate)');
    const time = root(fixture).querySelector('[data-kind="time"]') as HTMLElement;
    expect(time.querySelector('[data-testid="gauge-word"]')?.textContent).toBe('Medium');
    expect(time.textContent).toContain('1 risk (estimate)');
  });

  it('keeps the labels in the caption, outside the dial, so they cannot overlap it', () => {
    const fixture = render();
    const gauge = root(fixture).querySelector('.gauge') as HTMLElement;
    const dial = gauge.querySelector('svg') as SVGElement;
    expect(dial.querySelector('text')).toBeNull();
    expect(dial.getAttribute('aria-hidden')).toBe('true');
    expect(gauge.querySelector('figcaption')?.textContent).toContain('Time');
  });

  it('says "None listed" for a kind without risks', () => {
    const fixture = render({ risks: [risks[0]] });
    const time = root(fixture).querySelector('[data-kind="time"]') as HTMLElement;
    expect(time.querySelector('[data-testid="gauge-word"]')?.textContent).toBe('None listed');
    expect(time.querySelector('.needle')).toBeNull();
  });

  it('lists the risks, worst first, with the reason and the estimate label', () => {
    const fixture = render();
    const items = root(fixture).querySelectorAll('[data-testid="risk-list"] > li');
    expect([...items].map((i) => i.getAttribute('data-level'))).toEqual(['high', 'medium', 'low']);
    expect(items[0].textContent).toContain('Nobody chose the seller.');
    expect(items[0].querySelector('[data-testid="risk-level"]')?.textContent).toContain('High (estimate)');
  });

  it('links a risk to its decision, and only when the file has that decision', () => {
    const fixture = render();
    const seen: string[] = [];
    fixture.componentInstance.decisionRequested.subscribe((id) => seen.push(id));
    const buttons = root(fixture).querySelectorAll<HTMLButtonElement>('[data-decision]');
    expect(buttons).toHaveLength(1);
    expect(buttons[0].textContent).toContain('How do people sign in');
    buttons[0].click();
    expect(seen).toEqual(['auth']);
  });

  it('shows an empty state without risks', () => {
    const fixture = render({ risks: [] });
    expect(root(fixture).querySelector('[data-testid="risks-empty"]')).not.toBeNull();
  });
});
