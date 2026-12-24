import { Component, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { getBlueprint } from '@ptah-extension/shared/schemas';
import type { Blueprint } from '@ptah-extension/shared';
import { BlueprintPreviewComponent } from './blueprint-preview.component';
import {
  costlyDecisions,
  emptyDraft,
  optionalFeatures,
  type BlueprintDraft,
} from './blueprint-flow.model';

const blueprint = getBlueprint('paid-community') as Blueprint;

@Component({
  standalone: true,
  imports: [BlueprintPreviewComponent],
  template: `<ptah-blueprint-preview
    [blueprint]="bp"
    [(draft)]="draft"
    (use)="used = used + 1"
    (back)="backed = backed + 1"
  />`,
})
class HostComponent {
  bp = blueprint;
  readonly draft = signal<BlueprintDraft>(emptyDraft(blueprint));
  used = 0;
  backed = 0;
}

describe('BlueprintPreviewComponent', () => {
  function setup() {
    const fixture = TestBed.createComponent(HostComponent);
    fixture.detectChanges();
    return {
      fixture,
      host: fixture.componentInstance,
      el: fixture.nativeElement as HTMLElement,
    };
  }
  afterEach(() => TestBed.resetTestingModule());

  it('marks every costly decision in words and says every cost is a draft estimate', () => {
    const { el } = setup();
    const markers = el.querySelectorAll('[data-testid="costly-marker"]');
    expect(markers).toHaveLength(costlyDecisions(blueprint).length);
    expect(markers[0].textContent).toContain('Costly');
    expect(
      el.querySelector('[data-testid="costly-total"]')?.textContent,
    ).toContain(String(costlyDecisions(blueprint).length));
    const estimates = Array.from(
      el.querySelectorAll('[data-ptah-badge]'),
    ).filter((badge) => badge.textContent?.trim() === 'Draft estimate');
    const optionCount = blueprint.decisions.reduce(
      (sum, decision) => sum + decision.options.length,
      0,
    );
    expect(estimates.length).toBeGreaterThanOrEqual(
      optionCount + blueprint.roadmap.length,
    );
    expect(
      el.querySelector('[data-testid="estimate-note"]')?.textContent,
    ).toContain('estimates');
    expect(
      el.querySelector('[data-testid="draft-badge"]')?.textContent,
    ).toContain('Draft');
  });

  it('shows one From blueprint label for each section', () => {
    const { el } = setup();
    const label = blueprint.provenance.sourceLabel;
    const sections = el.querySelectorAll('ptah-blueprint-section');
    expect(sections.length).toBeGreaterThanOrEqual(7);
    sections.forEach((section) => {
      const matches = (section.textContent ?? '').split(label).length - 1;
      expect(matches).toBe(1);
    });
  });

  it('shows the parts in three zones and counts an optional part only when its feature is on', () => {
    const { fixture, host, el } = setup();
    expect(el.querySelector('[data-testid="zone-build"]')).not.toBeNull();
    expect(
      el.querySelector('[data-testid="zone-adopt"]')?.textContent,
    ).toContain('Ready-made');
    expect(el.querySelector('[data-testid="zone-outside"]')).not.toBeNull();
    const before = Number(
      el.querySelector('[data-testid="part-total"]')?.textContent,
    );
    expect(el.textContent).toContain('Optional: off');

    const feature = optionalFeatures(blueprint)[0];
    const toggle = el.querySelector(
      `[data-testid="feature-${feature.id}"]`,
    ) as HTMLInputElement;
    expect(toggle.checked).toBe(false);
    toggle.checked = true;
    toggle.dispatchEvent(new Event('change'));
    fixture.detectChanges();
    expect(host.draft().features[feature.id]).toBe(true);
    const after = Number(
      el.querySelector('[data-testid="part-total"]')?.textContent,
    );
    expect(after).toBeGreaterThan(before);
  });

  it('starts with every optional feature off', () => {
    const { el } = setup();
    const toggles = el.querySelectorAll<HTMLInputElement>(
      '[data-testid^="feature-"]',
    );
    expect(toggles).toHaveLength(optionalFeatures(blueprint).length);
    toggles.forEach((toggle) => expect(toggle.checked).toBe(false));
  });

  it('collapses and expands a section with a labelled button', () => {
    const { fixture, el } = setup();
    const button = el.querySelector(
      '[data-testid="blueprint-section-map"] h2 button',
    ) as HTMLButtonElement;
    expect(button.getAttribute('aria-expanded')).toBe('true');
    button.click();
    fixture.detectChanges();
    expect(button.getAttribute('aria-expanded')).toBe('false');
    expect(
      el.querySelector('[data-testid="blueprint-section-map"] [hidden]'),
    ).not.toBeNull();
  });

  it('offers "Use this blueprint" and "Back"', () => {
    const { fixture, host, el } = setup();
    (el.querySelector('[data-testid="use-blueprint"]') as HTMLElement).click();
    (el.querySelector('[data-testid="preview-back"]') as HTMLElement).click();
    fixture.detectChanges();
    expect(host.used).toBe(1);
    expect(host.backed).toBe(1);
  });
});
