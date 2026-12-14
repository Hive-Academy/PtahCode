import { NgTemplateOutlet } from '@angular/common';
import { Component } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { By } from '@angular/platform-browser';
import { ProviderMarkComponent } from '@ptah-extension/ui';
import { ProviderVendorGroupComponent } from './provider-vendor-group.component';

@Component({
  standalone: true,
  imports: [ProviderVendorGroupComponent, NgTemplateOutlet],
  template: `
    <ptah-provider-vendor-group vendorLabel="Claude" markProviderId="anthropic">
      <ng-container *ngTemplateOutlet="card; context: { $implicit: 'API' }" />
      <ng-container *ngTemplateOutlet="card; context: { $implicit: 'Subscription' }" />
    </ptah-provider-vendor-group>
    <ptah-provider-vendor-group vendorLabel="Claude" markProviderId="anthropic" />

    <ng-template #card let-label>
      <button type="button" data-testid="projected-card">{{ label }}</button>
    </ng-template>
  `,
})
class TestHostComponent {}

describe('ProviderVendorGroupComponent', () => {
  let fixture: ComponentFixture<TestHostComponent>;
  let group: HTMLElement;

  beforeEach(async () => {
    await TestBed.configureTestingModule({ imports: [TestHostComponent] }).compileComponents();
    fixture = TestBed.createComponent(TestHostComponent);
    fixture.detectChanges();
    group = fixture.nativeElement.querySelector('[data-testid="provider-vendor-group"]');
  });

  it('shows the vendor label in the header', () => {
    const header = group.querySelector('[data-testid="provider-vendor-group-header"]');
    expect(header?.textContent?.trim()).toBe('Claude');
  });

  it('passes the provider id and medium size to the mark', () => {
    const mark: ProviderMarkComponent = fixture.debugElement.query(
      By.directive(ProviderMarkComponent),
    ).componentInstance;
    expect(mark.providerId()).toBe('anthropic');
    expect(mark.size()).toBe('md');
  });

  it('uses the visible vendor name to label the group', () => {
    const name = group.querySelector('[data-testid="provider-vendor-group-name"]');
    expect(group.getAttribute('role')).toBe('group');
    expect(group.getAttribute('aria-labelledby')).toBeTruthy();
    expect(group.getAttribute('aria-labelledby')).toBe(name?.id);
    expect(name?.textContent?.trim()).toBe('Claude');
  });

  it('leaves the group frame and header out of the tab order', () => {
    const header = group.querySelector('[data-testid="provider-vendor-group-header"]');
    expect(header).toBeTruthy();
    expect(group.hasAttribute('tabindex')).toBe(false);
    expect(group.querySelector('[data-testid="surface-card-activator"]')).toBeNull();
    expect(group.querySelector('[data-testid="surface-card-spine"]')).toBeNull();
    expect(
      header?.querySelector('a, button, input, select, textarea, summary, [tabindex], [contenteditable]'),
    ).toBeNull();
  });

  it('projects both sub-cards in order into the one-column grid', () => {
    const children = group.querySelectorAll('.grid.grid-cols-1 > [data-testid="projected-card"]');
    expect(Array.from(children, (element) => element.textContent?.trim())).toEqual([
      'API',
      'Subscription',
    ]);
  });

  it('gives simultaneous groups distinct accessible-name ids even for the same vendor', () => {
    const root: HTMLElement = fixture.nativeElement;
    const groups = Array.from(root.querySelectorAll('[data-testid="provider-vendor-group"]'));
    const nameIds = groups.map((element) => element.getAttribute('aria-labelledby'));
    expect(nameIds).toHaveLength(2);
    expect(nameIds.every(Boolean)).toBe(true);
    expect(new Set(nameIds).size).toBe(2);
    expect(groups.map((element) => element.querySelector('[data-testid="provider-vendor-group-name"]')?.id))
      .toEqual(nameIds);
  });
});
