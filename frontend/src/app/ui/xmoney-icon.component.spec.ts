import { TestBed } from '@angular/core/testing';
import { provideZonelessChangeDetection } from '@angular/core';
import { By } from '@angular/platform-browser';
import { MatTooltip } from '@angular/material/tooltip';

import { XMoneyIconComponent } from './xmoney-icon.component';

function render(
  inputs: Partial<{
    icon: string | null;
    size: 16 | 20 | 24 | 32 | 48;
    colorMode: 'theme' | 'semantic' | 'custom';
    color: string | null;
    label: string | null;
    decorative: boolean;
    tooltip: string | null;
  }> = {},
): HTMLElement {
  const fixture = TestBed.createComponent(XMoneyIconComponent);
  for (const [key, value] of Object.entries(inputs)) {
    fixture.componentRef.setInput(key as never, value);
  }
  fixture.detectChanges();
  return fixture.nativeElement as HTMLElement;
}

function parts(root: HTMLElement): { icon: HTMLElement; mask: HTMLElement } {
  const icon = root.querySelector('[data-testid="xm-icon"]') as HTMLElement;
  const mask = icon.querySelector('.xm-icon__mask') as HTMLElement;
  return { icon, mask };
}

describe('XMoneyIconComponent', () => {
  beforeEach(() => {
    TestBed.configureTestingModule({
      providers: [provideZonelessChangeDetection()],
    });
  });

  it('renders the catalogue asset by qualified id, themed by default', () => {
    const root = render({ icon: 'account:bank-account' });
    const { icon, mask } = parts(root);
    expect(mask.style.getPropertyValue('--xm-icon-mask')).toBe(
      "url('entity-icons/icons/account/bank-account.svg')",
    );
    // `theme` → currentColor: the icon follows the surrounding text.
    // (happy-dom lowercases colour keywords — compare case-insensitively.)
    expect(mask.style.backgroundColor.toLowerCase()).toBe('currentcolor');
    expect(icon.getAttribute('data-size')).toBe('24');
  });

  it('names the icon for assistive technology by default', () => {
    const root = render({ icon: 'account:bank-account' });
    const { icon } = parts(root);
    expect(icon.getAttribute('role')).toBe('img');
    expect(icon.getAttribute('aria-label')).toBe('Conto corrente');
    expect(icon.getAttribute('aria-hidden')).toBeNull();
  });

  it('tints with the catalogue suggestion in semantic mode', () => {
    const root = render({ icon: 'transaction:dividend', colorMode: 'semantic' });
    const { mask } = parts(root);
    // happy-dom keeps the colour as written (no rgb() normalisation).
    expect(mask.style.backgroundColor).toBe('#34D399');
  });

  it('uses the custom colour in custom mode and degrades sanely without it', () => {
    const withColor = render({ icon: 'status:error', colorMode: 'custom', color: '#123456' });
    expect(parts(withColor).mask.style.backgroundColor).toBe('#123456');

    const withoutColor = render({ icon: 'status:error', colorMode: 'custom' });
    // No custom colour → the suggestion, then the theme colour.
    expect(parts(withoutColor).mask.style.backgroundColor).toBe('#FB7185');

    const unknown = render({ icon: 'nope:nope', colorMode: 'custom', color: '#000000' });
    expect(parts(unknown).mask.style.backgroundColor).toBe('#000000');
  });

  it('falls back to the generic pictogram for unknown ids', () => {
    const root = render({ icon: 'account:spaceship' });
    const { icon, mask } = parts(root);
    expect(mask.style.getPropertyValue('--xm-icon-mask')).toBe(
      "url('entity-icons/icons/navigation/generic.svg')",
    );
    expect(icon.getAttribute('aria-label')).toBe('Generico');
  });

  it('falls back for a null icon too', () => {
    const root = render({});
    const { mask } = parts(root);
    expect(mask.style.getPropertyValue('--xm-icon-mask')).toBe(
      "url('entity-icons/icons/navigation/generic.svg')",
    );
  });

  it('is decorative when a visible label describes it', () => {
    const root = render({ icon: 'payment:cash', decorative: true });
    const { icon } = parts(root);
    expect(icon.getAttribute('aria-hidden')).toBe('true');
    expect(icon.getAttribute('role')).toBeNull();
    expect(icon.getAttribute('aria-label')).toBeNull();
  });

  it('lets an explicit label override the catalogue one', () => {
    const root = render({ icon: 'payment:cash', label: 'Conto di cassa' });
    const { icon } = parts(root);
    expect(icon.getAttribute('aria-label')).toBe('Conto di cassa');
  });

  it('emits the standard size as a data attribute (token-driven)', () => {
    const root = render({ icon: 'navigation:reports', size: 32 });
    const { icon } = parts(root);
    expect(icon.getAttribute('data-size')).toBe('32');
  });

  it('exposes the tooltip', () => {
    const fixture = TestBed.createComponent(XMoneyIconComponent);
    fixture.componentRef.setInput('icon', 'investment:bond');
    fixture.componentRef.setInput('tooltip', 'Obbligazione');
    fixture.detectChanges();
    const tooltip = fixture.debugElement
      .query(By.directive(MatTooltip))!
      .injector.get(MatTooltip);
    expect(tooltip.message).toBe('Obbligazione');
  });
});