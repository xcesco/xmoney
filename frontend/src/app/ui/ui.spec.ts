import { TestBed } from '@angular/core/testing';
import { provideZonelessChangeDetection } from '@angular/core';
import { MatDialogRef, MAT_DIALOG_DATA } from '@angular/material/dialog';

import { SettingsService } from '../core/settings.service';
import { regroup } from './format';
import { AmountComponent } from './amount.component';
import { BadgeComponent } from './badge.component';
import { ConfirmDialogComponent, ConfirmDialogData } from './confirm-dialog.component';
import { DeltaComponent } from './delta.component';
import { EmptyStateComponent } from './empty-state.component';
import { ErrorStateComponent } from './error-state.component';
import { LoadingComponent } from './loading.component';

function euro(value: number, locale = 'it-IT'): string {
  return regroup(
    new Intl.NumberFormat(locale, {
      style: 'currency',
      currency: 'EUR',
      useGrouping: true,
    }).format(value),
    locale,
  );
}

function signed(value: number, locale = 'it-IT'): string {
  return regroup(
    new Intl.NumberFormat(locale, {
      signDisplay: 'always',
      maximumFractionDigits: 2,
      useGrouping: true,
    }).format(value),
    locale,
  );
}

describe('UI components', () => {
  beforeEach(() => {
    localStorage.clear();
    TestBed.configureTestingModule({
      providers: [provideZonelessChangeDetection()],
    });
  });

  describe('xm-badge', () => {
    it('renders the label with the given tone', () => {
      const fixture = TestBed.createComponent(BadgeComponent);
      fixture.componentRef.setInput('label', 'Verificata');
      fixture.componentRef.setInput('tone', 'positive');
      fixture.detectChanges();
      const badge = fixture.nativeElement.querySelector('[data-testid="xm-badge"]');
      expect(badge.textContent).toContain('Verificata');
      expect(badge.getAttribute('data-tone')).toBe('positive');
    });

    it('defaults to the neutral tone', () => {
      const fixture = TestBed.createComponent(BadgeComponent);
      fixture.componentRef.setInput('label', 'x');
      fixture.detectChanges();
      expect(
        fixture.nativeElement.querySelector('[data-testid="xm-badge"]').getAttribute('data-tone'),
      ).toBe('neutral');
    });
  });

  describe('xm-amount', () => {
    it('formats a positive amount in the application language', () => {
      const fixture = TestBed.createComponent(AmountComponent);
      fixture.componentRef.setInput('value', 1234.5);
      fixture.detectChanges();
      const amount = fixture.nativeElement.querySelector('[data-testid="xm-amount"]');
      expect(amount.textContent?.trim()).toBe(euro(1234.5));
      expect(amount.getAttribute('data-tone')).toBe('positive');
    });

    it('follows the application language', () => {
      TestBed.inject(SettingsService).setLanguage('en');
      const fixture = TestBed.createComponent(AmountComponent);
      fixture.componentRef.setInput('value', 1234.5);
      fixture.detectChanges();
      const amount = fixture.nativeElement.querySelector('[data-testid="xm-amount"]');
      expect(amount.textContent?.trim()).toBe(euro(1234.5, 'en-GB'));
    });

    it('colours negatives and renders null as a dash', () => {
      const fixture = TestBed.createComponent(AmountComponent);
      fixture.componentRef.setInput('value', -42.75);
      fixture.detectChanges();
      const amount = fixture.nativeElement.querySelector('[data-testid="xm-amount"]');
      expect(amount.getAttribute('data-tone')).toBe('negative');

      fixture.componentRef.setInput('value', null);
      fixture.detectChanges();
      expect(amount.textContent?.trim()).toBe('—');
      expect(amount.getAttribute('data-tone')).toBe('neutral');
    });

    it('renders a plain decimal when the currency is null (never an invented symbol)', () => {
      const fixture = TestBed.createComponent(AmountComponent);
      fixture.componentRef.setInput('value', 1439.75);
      fixture.componentRef.setInput('currency', null);
      fixture.detectChanges();
      const amount = fixture.nativeElement.querySelector('[data-testid="xm-amount"]');
      const plain = regroup(
        new Intl.NumberFormat('it-IT', {
          style: 'decimal',
          minimumFractionDigits: 2,
          maximumFractionDigits: 2,
          useGrouping: true,
        }).format(1439.75),
        'it-IT',
      );
      expect(amount.textContent?.trim()).toBe(plain);
      expect(amount.textContent).not.toContain('€');
    });

    it('falls back to a plain decimal for a non-ISO currency code', () => {
      // A Money file can carry custom 4-character codes (the fixture's
      // 'TEST'): Intl.NumberFormat throws a RangeError — the component
      // must not break the computed.
      const fixture = TestBed.createComponent(AmountComponent);
      fixture.componentRef.setInput('value', 1439.75);
      fixture.componentRef.setInput('currency', 'TEST');
      fixture.detectChanges();
      const amount = fixture.nativeElement.querySelector('[data-testid="xm-amount"]');
      // regroup() still swaps the separator for the apostrophe.
      expect(amount.textContent?.trim()).toBe("1'439,75");
    });

    it('groups thousands with an apostrophe, even for 4-digit amounts', () => {
      // it-IT's CLDR pattern leaves 4-digit integers ungrouped
      // ("7392,68"); the component opts into useGrouping: true and
      // regroup() swaps the "." separator for the apostrophe.
      const fixture = TestBed.createComponent(AmountComponent);
      fixture.componentRef.setInput('value', 7392.68);
      fixture.detectChanges();
      const amount = fixture.nativeElement.querySelector('[data-testid="xm-amount"]');
      // it-IT separates the € symbol with a narrow no-break space, so pin
      // the grouped digits only.
      expect(amount.textContent).toContain("7'392,68");
      expect(amount.textContent).not.toContain('7392,68');
      expect(amount.textContent).not.toContain('7.392,68');
    });

    it('swaps the en-GB grouping separator too', () => {
      TestBed.inject(SettingsService).setLanguage('en');
      const fixture = TestBed.createComponent(AmountComponent);
      fixture.componentRef.setInput('value', 7392.68);
      fixture.detectChanges();
      const amount = fixture.nativeElement.querySelector('[data-testid="xm-amount"]');
      expect(amount.textContent).toContain("7'392.68");
    });

    it('honours an explicit tone override', () => {
      const fixture = TestBed.createComponent(AmountComponent);
      fixture.componentRef.setInput('value', 10);
      fixture.componentRef.setInput('tone', 'info');
      fixture.detectChanges();
      expect(
        fixture.nativeElement.querySelector('[data-testid="xm-amount"]').getAttribute('data-tone'),
      ).toBe('info');
    });
  });

  describe('xm-delta', () => {
    it('shows a percent delta with the direction arrow', () => {
      const fixture = TestBed.createComponent(DeltaComponent);
      fixture.componentRef.setInput('value', 3.4);
      fixture.detectChanges();
      const delta = fixture.nativeElement.querySelector('[data-testid="xm-delta"]');
      expect(delta.getAttribute('data-tone')).toBe('positive');
      expect(delta.querySelector('.material-symbols-outlined')?.textContent).toContain(
        'arrow_upward',
      );
      expect(delta.textContent).toContain('3,4');
    });

    it('shows a negative absolute delta', () => {
      const fixture = TestBed.createComponent(DeltaComponent);
      fixture.componentRef.setInput('value', -1.25);
      fixture.componentRef.setInput('unit', 'absolute');
      fixture.detectChanges();
      const delta = fixture.nativeElement.querySelector('[data-testid="xm-delta"]');
      expect(delta.getAttribute('data-tone')).toBe('negative');
      expect(delta.querySelector('.material-symbols-outlined')?.textContent).toContain(
        'arrow_downward',
      );
      expect(delta.textContent).toContain(signed(-1.25));
    });
  });

  describe('state components', () => {
    it('renders the empty state with title and message', () => {
      const fixture = TestBed.createComponent(EmptyStateComponent);
      fixture.componentRef.setInput('title', 'Niente qui');
      fixture.componentRef.setInput('message', 'Ancora nessun dato.');
      fixture.detectChanges();
      const root = fixture.nativeElement.querySelector('[data-testid="xm-empty-state"]');
      expect(root.textContent).toContain('Niente qui');
      expect(root.textContent).toContain('Ancora nessun dato.');
    });

    it('emits retry from the error state', () => {
      const fixture = TestBed.createComponent(ErrorStateComponent);
      fixture.componentRef.setInput('title', 'Errore');
      fixture.componentRef.setInput('message', 'Riprova.');
      let retries = 0;
      fixture.componentInstance.retry.subscribe(() => retries++);
      fixture.detectChanges();
      const button = fixture.nativeElement.querySelector(
        '[data-testid="xm-error-retry"]',
      ) as HTMLButtonElement;
      button.click();
      expect(retries).toBe(1);
    });

    it('labels the loading state', () => {
      const fixture = TestBed.createComponent(LoadingComponent);
      fixture.detectChanges();
      expect(fixture.nativeElement.querySelector('[data-testid="xm-loading"]').textContent).toContain(
        'Caricamento',
      );
    });
  });

  describe('xm-confirm-dialog', () => {
    function setup(data: ConfirmDialogData, closeSpy = vi.fn()) {
      TestBed.configureTestingModule({
        imports: [ConfirmDialogComponent],
        providers: [
          provideZonelessChangeDetection(),
          { provide: MAT_DIALOG_DATA, useValue: data },
          { provide: MatDialogRef, useValue: { close: closeSpy } },
        ],
      });
      const fixture = TestBed.createComponent(ConfirmDialogComponent);
      fixture.detectChanges();
      return { fixture, closeSpy, root: fixture.nativeElement as HTMLElement };
    }

    it('renders title, message and the tone badge with the given icon', () => {
      const { root } = setup({
        title: 'Chiudere il conto?',
        message: '«Conto» verrà chiuso.',
        icon: 'archive',
        tone: 'warning',
      });
      const badge = root.querySelector('[data-testid="confirm-dialog"]');
      expect(badge).toBeTruthy();
      expect(badge!.getAttribute('data-tone')).toBe('warning');
      expect(root.textContent).toContain('Chiudere il conto?');
      expect(root.textContent).toContain('«Conto» verrà chiuso.');
      expect(root.querySelector('.xm-confirm__icon')!.textContent).toBe('archive');
    });

    it('defaults to the help icon, warning tone and localised labels', () => {
      const { root } = setup({ title: 'Domanda', message: 'Spiegazione.' });
      expect(root.querySelector('[data-testid="confirm-dialog"]')!.getAttribute('data-tone')).toBe(
        'warning',
      );
      expect(root.querySelector('.xm-confirm__icon')!.textContent).toBe('help');
      // common.confirm / common.cancel in Italian (the test default).
      expect(root.querySelector('[data-testid="confirm-accept"]')!.textContent?.trim()).toBe(
        'Conferma',
      );
      expect(root.querySelector('[data-testid="confirm-cancel"]')!.textContent?.trim()).toBe(
        'Annulla',
      );
    });

    it('resolves true on accept and false on cancel', () => {
      const { root, closeSpy } = setup({ title: 't', message: 'm' });
      root.querySelector<HTMLButtonElement>('[data-testid="confirm-accept"]')!.click();
      expect(closeSpy).toHaveBeenCalledWith(true);
      root.querySelector<HTMLButtonElement>('[data-testid="confirm-cancel"]')!.click();
      expect(closeSpy).toHaveBeenCalledWith(false);
    });

    it('honours custom action labels', () => {
      const { root } = setup({
        title: 't',
        message: 'm',
        confirmLabel: 'Chiudi conto',
        cancelLabel: 'Lascia stare',
      });
      expect(root.querySelector('[data-testid="confirm-accept"]')!.textContent?.trim()).toBe(
        'Chiudi conto',
      );
      expect(root.querySelector('[data-testid="confirm-cancel"]')!.textContent?.trim()).toBe(
        'Lascia stare',
      );
    });
  });
});