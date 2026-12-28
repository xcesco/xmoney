import { TestBed } from '@angular/core/testing';
import { provideZonelessChangeDetection } from '@angular/core';
import { By } from '@angular/platform-browser';
import { MatTooltip } from '@angular/material/tooltip';

import { FinancialInstitutionIconComponent } from './financial-institution-icon.component';

function render(
  inputs: Partial<{
    institution: string | null;
    mode: 'original' | 'monochrome' | 'compact';
    size: number;
    color: string | null;
    tooltip: string | null;
    decorative: boolean;
  }> = {},
): HTMLElement {
  const fixture = TestBed.createComponent(FinancialInstitutionIconComponent);
  for (const [key, value] of Object.entries(inputs)) {
    fixture.componentRef.setInput(key as never, value);
  }
  fixture.detectChanges();
  return fixture.nativeElement as HTMLElement;
}

describe('FinancialInstitutionIconComponent', () => {
  beforeEach(() => {
    TestBed.configureTestingModule({
      providers: [provideZonelessChangeDetection()],
    });
  });

  it('renders the compact monogram by default (dense-list safe)', () => {
    const root = render({ institution: 'unicredit' });
    const icon = root.querySelector('[data-testid="xm-institution-icon"]')!;
    expect(icon.tagName).toBe('SPAN');
    const mask = icon.querySelector('.inst-mask') as HTMLElement;
    expect(mask.style.getPropertyValue('--inst-mask')).toBe("url('banks/compact/unicredit.svg')");
  });

  it('renders the original logo as an img, never recoloured', () => {
    const root = render({ institution: 'unicredit', mode: 'original' });
    const img = root.querySelector('img[data-testid="xm-institution-icon"]') as HTMLImageElement;
    expect(img.getAttribute('src')).toBe('banks/original/unicredit.svg');
    expect(img.style.height).toBe('20px');
    // The logo keeps its own colours: no background tint on the img.
    expect(img.style.backgroundColor).toBe('');
  });

  it('tints monochrome/compact with the suggested colour by default', () => {
    const root = render({ institution: 'unicredit', mode: 'monochrome' });
    const mask = root.querySelector('.inst-mask') as HTMLElement;
    // happy-dom keeps the colour as written (no rgb() normalisation).
    expect(mask.style.backgroundColor).toBe('#E2001A');
    expect(mask.style.getPropertyValue('--inst-mask')).toBe("url('banks/monochrome/unicredit.svg')");
  });

  it('lets a custom colour override the suggestion', () => {
    const root = render({ institution: 'unicredit', mode: 'monochrome', color: '#123456' });
    const mask = root.querySelector('.inst-mask') as HTMLElement;
    expect(mask.style.backgroundColor).toBe('#123456');
  });

  it('falls back to the generic pictogram for unknown institutions', () => {
    const root = render({ institution: 'IW BANK', mode: 'original' });
    const img = root.querySelector('img[data-testid="xm-institution-icon"]') as HTMLImageElement;
    expect(img.getAttribute('src')).toBe('banks/compact/generic-bank.svg');
    // The raw label stays the accessible name when the name is not
    // rendered elsewhere.
    expect(img.getAttribute('alt')).toBe('IW BANK');
  });

  it('degrades a null institution to the generic pictogram too', () => {
    const root = render({});
    const icon = root.querySelector('[data-testid="xm-institution-icon"]')!;
    const mask = icon.querySelector('.inst-mask') as HTMLElement;
    expect(mask.style.getPropertyValue('--inst-mask')).toBe("url('banks/compact/generic-bank.svg')");
    // No suggestion, no custom colour → the theme text token.
    expect(mask.style.backgroundColor).toBe('var(--xmoney-text)');
  });

  it('is decorative when the name is rendered next to it', () => {
    const root = render({ institution: 'unicredit', mode: 'original', decorative: true });
    const img = root.querySelector('img')!;
    expect(img.getAttribute('alt')).toBe('');

    const maskRoot = render({ institution: 'unicredit', decorative: true });
    const chip = maskRoot.querySelector('[data-testid="xm-institution-icon"]')!;
    expect(chip.getAttribute('aria-hidden')).toBe('true');
    expect(chip.getAttribute('aria-label')).toBeNull();
  });

  it('names the institution for assistive technology otherwise', () => {
    const root = render({ institution: 'banco posta', mode: 'monochrome' });
    const chip = root.querySelector('[data-testid="xm-institution-icon"]')!;
    expect(chip.getAttribute('role')).toBe('img');
    expect(chip.getAttribute('aria-label')).toBe('BancoPosta');
  });

  it('applies the size and exposes the tooltip', () => {
    const fixture = TestBed.createComponent(FinancialInstitutionIconComponent);
    fixture.componentRef.setInput('institution', 'mps');
    fixture.componentRef.setInput('size', 48);
    fixture.componentRef.setInput('tooltip', 'Monte dei Paschi di Siena');
    fixture.detectChanges();
    const root = fixture.nativeElement as HTMLElement;
    const icon = root.querySelector('[data-testid="xm-institution-icon"]') as HTMLElement;
    expect(icon.style.width).toBe('48px');
    expect(icon.style.height).toBe('48px');
    const tooltip = fixture.debugElement
      .query(By.directive(MatTooltip))!
      .injector.get(MatTooltip);
    expect(tooltip.message).toBe('Monte dei Paschi di Siena');
  });
});